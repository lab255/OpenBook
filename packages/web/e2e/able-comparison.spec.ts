import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Locator, Page} from '@playwright/test';
import {expect, test} from './fixtures';
import {newPage, SERVER} from './seed';

// Measure the colours actually used by the app. Compose translucent ancestors
// in paint order on a 1px canvas. These targets all have solid backplates.
function contrast(surface: string) {
  const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently: true})!;
  function paint(colors: string[]) {
    ctx.clearRect(0, 0, 1, 1);
    for (const color of colors) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
    }
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    if (a !== 255) throw new Error('Missing opaque background');
    const linear = (byte: number) => {
      const c = byte / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return {rgb: [r, g, b], y: 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)};
  }
  const results: Record<string, {fg: number[]; bg: number[]; ratio: number}> = {};
  function probe(name: string, selector: string, edge?: 'border' | 'rail' | 'placeholder' | 'fill' | 'track') {
    const node = document.querySelector(selector);
    if (!node) throw new Error(selector);
    const style = getComputedStyle(node);
    const layers: string[] = [];
    for (let el = edge === 'fill' || edge === 'track' ? node.parentElement : node; el; el = el.parentElement) {
      layers.unshift(getComputedStyle(el).backgroundColor);
      // FluidHover paints a sibling behind a hovered menu or sidebar row.
      if (el === node && node.matches(':hover')) {
        const glide = node.parentElement?.querySelector(':scope > [data-fluid-hover-ready]');
        if (glide) {
          const row = node.getBoundingClientRect();
          const box = glide.getBoundingClientRect();
          if (box.top <= row.top + row.height / 2 && box.bottom >= row.top + row.height / 2) {
            layers.unshift(getComputedStyle(glide).backgroundColor);
          }
        }
      }
    }
    const foreground = edge === 'rail' ? getComputedStyle(node, '::before').backgroundColor
      : edge === 'border' ? style.borderBottomColor
        : edge === 'placeholder' ? getComputedStyle(node, '::placeholder').color
          : edge === 'track' && style.outlineStyle === 'solid' ? style.outlineColor
            : edge === 'fill' || edge === 'track' ? style.backgroundColor : style.color;
    const bg = paint(layers);
    const fg = paint([...layers, foreground]);
    const ratio = (Math.max(bg.y, fg.y) + 0.05) / (Math.min(bg.y, fg.y) + 0.05);
    results[name] = {fg: fg.rgb, bg: bg.rgb, ratio: Number(ratio.toFixed(3))};
  }
  switch (surface) {
  case 'fields':
    for (const el of document.querySelectorAll('#field-probes [id]')) {
      if (el.id !== 'checkbox') probe(el.id, '#field-probes #' + el.id, 'border');
    }
    break;
  case 'controls':
    probe('upload', '#settings-profile button.border-input:not(#ob-profile-avatar)');
    probe('outline', '#settings-profile button.border-input:not(#ob-profile-avatar)', 'border');
    probe('picker', '#ob-profile-avatar', 'border');
    probe('profileField', '#ob-profile-name', 'border');
    break;
  case 'settings':
    probe('language', '#ob-language');
    probe('selectEdge', '#ob-language', 'border');
    probe('switch', '#settings-general [role=switch][aria-checked=true]', 'fill');
    probe('off', '#settings-general [role=switch][aria-checked=false]', 'track');
    probe('reset', '#settings-general button.bg-destructive');
    probe('resetFill', '#settings-general button.bg-destructive', 'fill');
    break;
  case 'form':
    probe('name', '#ws-name');
    probe('inputEdge', '#ws-name', 'border');
    probe('connect', '[role=dialog] button.bg-primary');
    probe('buttonEdge', '[role=dialog] button.bg-primary', 'fill');
    break;
  case 'menu':
    probe('label', '[role=menu] [role=menuitem]');
    probe('menuEdge', '[role=menu]', 'border');
    probe('divider', '[role=menu] [role=separator]', 'fill');
    probe('destructive', '[role=menu] .text-destructive');
    break;
  case 'palette':
    probe('hint', '[cmdk-input]', 'placeholder');
    probe('searchEdge', '[cmdk-input-wrapper]', 'border');
    probe('heading', '[cmdk-group-heading]');
    break;
  default:
    probe('selected', '[role=treeitem].text-sidebar-selection');
    probe('rail', '[role=treeitem].text-sidebar-selection', 'rail');
    probe('wash', '[role=treeitem].text-sidebar-selection', 'fill');
    if (surface === 'teal') {
      probe('editorOff', '.obe-kit-switch', 'track');
      probe('numberEdge', '.obe-kit-stepper', 'border');
      probe('action', '.obe-kit-action');
      probe('actionFill', '.obe-kit-action', 'fill');
      break;
    }
    probe('body', '.obe-text');
    probe('uncheckedEdge', '.obe-todo-box:not(:checked)', 'border');
    probe('checkedEdge', '.obe-todo-box:checked', 'fill');
  }
  return results;
}

// Tab back onto an actual off switch. A mouse click alone cannot prove
// :focus-visible, and the two implementations draw their rings differently.
async function checkSwitch(control: Locator, editor: boolean, preview: boolean) {
  await expect(control).toHaveAttribute('aria-checked', 'false');
  if (preview) {
    const knob = control.locator('span');
    await expect(knob).toHaveCSS('box-shadow', 'none');
    await expect(knob).toHaveCSS('background-clip', 'padding-box');
    await expect(knob).toHaveCSS('border-width', '1px');
    const gaps = await control.evaluate(el => {
      const track = el.getBoundingClientRect();
      const thumb = el.querySelector('span')!.getBoundingClientRect();
      return [thumb.left - track.left, thumb.top - track.top, track.bottom - thumb.bottom];
    });
    expect(gaps).toEqual([2, 2, 2]);
  }
  await control.focus();
  await control.press('Shift+Tab');
  await expect(control).not.toBeFocused();
  await control.page().keyboard.press('Tab');
  await expect(control).toBeFocused();
  expect(await control.evaluate(el => el.matches(':focus-visible'))).toBe(true);
  if (editor) {
    await expect(control).toHaveCSS('outline-style', 'solid');
    await expect(control).toHaveCSS('outline-width', '2px');
    await expect(control).toHaveCSS('outline-offset', '2px');
  } else {
    await expect(control).toHaveCSS('box-shadow', /0px 0px 0px 4px/);
  }
}

// Exercise the app stylesheet in Chromium. These isolated state probes never
// appear in a capture and use the editor's actual form and plugin selectors.
async function checkFields(page: Page, kit: string, today: Map<string, string>) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    const host = document.createElement('div');
    host.id = 'field-probes';
    host.style.cssText = 'position:fixed;inset:20px;z-index:500;background:hsl(var(--background));display:grid;grid-template-columns:repeat(4,1fr);align-items:center';
    host.innerHTML = `<style>#field-probes * { transition: none !important }</style>
      <input id="plain-input" class="border border-input">
      <select id="plain-select" class="border border-input"></select>
      <textarea id="plain-textarea" class="border border-input"></textarea>
      <button id="combo" role="combobox" class="border border-input"></button>
      <input id="kit-name" class="obe-kit-name"><input id="kit-num" class="obe-kit-num">
      <textarea id="kit-options" class="obe-kit-options"></textarea>
      <select id="kit-select" class="obe-kit-select"></select>
      <button type="button" class="obe-kit-searchtrigger" aria-haspopup="listbox">Search</button>
      <input id="kit-textinput" class="obe-kit-textinput">
      <div id="kit-stepper" class="obe-kit-stepper"><input></div>
      <div id="kit-tags" class="obe-kit-tags"><input></div>
      <div class="obe-form-live"><div class="obe-form-field">
        <input id="live-input"><select id="live-select"></select><textarea id="live-textarea"></textarea>
      </div></div>
      <input class="obe-ui-field" id="plugin">
      <input type="checkbox" id="checkbox">
      <input type="checkbox" class="obe-todo-box" id="todo">`;
    document.body.append(host);
  });
  const host = page.locator('#field-probes');
  const field = host.locator('#plugin');
  const role = (name: string) => page.evaluate(name => {
    const swatch = document.createElement('div');
    swatch.style.color = 'hsl(var(--' + name + '))';
    document.body.append(swatch);
    const value = getComputedStyle(swatch).color;
    swatch.remove();
    return value;
  }, name);
  const checkbox = host.locator('#checkbox');
  const compareWithToday = kit === 'today' || kit === 'mix';
  function checkEdge(state: string, value: string) {
    if (kit === 'today') today.set(state, value);
    else expect(value, state).toBe(today.get(state));
  }
  if (compareWithToday) await expect(checkbox).toHaveCSS('outline-style', 'none');
  const ids = await host.locator('[id]').evaluateAll(els => els.map(el => el.id));
  const edge = (el: Element) => getComputedStyle(el).borderColor;
  const rest = await page.evaluate(contrast, 'fields');
  const hovered: Record<string, number> = {};
  for (const id of ids) {
    const probe = host.locator('#' + id);
    const normal = await probe.evaluate(edge);
    await probe.hover();
    const hover = await probe.evaluate(edge);
    if (id !== 'checkbox') hovered[id] = (await page.evaluate(contrast, 'fields'))[id].ratio;
    else if (compareWithToday) await expect(probe).toHaveCSS('outline-style', 'none');
    if (compareWithToday) {
      checkEdge(id, normal);
      checkEdge(id + ':hover', hover);
    } else if (id !== 'checkbox') {
      expect(rest[id].ratio, id).toBeGreaterThanOrEqual(3);
      expect(hovered[id], id + ' hover').toBeGreaterThanOrEqual(rest[id].ratio);
    }
    await page.mouse.move(0, 0);
  }
  if (compareWithToday) {
    // The search trigger uses the panel border, outside the kit field rules.
    const search = host.locator('.obe-kit-searchtrigger');
    checkEdge('search', await search.evaluate(edge));
    await search.hover();
    checkEdge('search:hover', await search.evaluate(edge));
    await page.mouse.move(0, 0);

    const todo = host.locator('#todo');
    await checkbox.press('Tab');
    await expect(todo).toBeFocused();
    expect(await todo.evaluate(el => el.matches(':focus-visible'))).toBe(true);
    checkEdge('todo:focus-visible', await todo.evaluate(edge));
    await todo.evaluate(el => el.setAttribute('disabled', ''));
    checkEdge('todo:disabled', await todo.evaluate(edge));
    await todo.hover();
    checkEdge('todo:disabled:hover', await todo.evaluate(edge));
    await todo.evaluate(el => el.removeAttribute('disabled'));

    const select = host.locator('#kit-select');
    await select.focus();
    await select.hover();
    await expect(select).toBeFocused();
    checkEdge('kit-select:focus:hover', await select.evaluate(edge));
    await select.evaluate(el => { el.blur(); el.setAttribute('aria-invalid', 'true'); });
    checkEdge('kit-select[aria-invalid=true]:hover', await select.evaluate(edge));
    await select.evaluate(el => el.removeAttribute('aria-invalid'));
    await page.mouse.move(0, 0);
  }
  if (kit === 'today') {
    await host.evaluate(el => el.remove());
    return;
  }

  await page.keyboard.press('Tab');
  await field.focus();
  await expect(field).toHaveCSS('border-top-color', await role('ring'));
  await field.evaluate(el => { el.blur(); el.setAttribute('aria-invalid', 'true'); });
  await expect(field).toHaveCSS('border-top-color', await role('destructive'));
  await field.evaluate(el => el.setAttribute('disabled', ''));
  await expect(field).toHaveCSS('border-top-style', 'dashed');
  await expect(field).toHaveCSS('border-top-color', await role('destructive'));
  await field.evaluate(el => el.removeAttribute('aria-invalid'));
  await expect(field).not.toHaveCSS('border-top-color', await role('input'));
  await field.evaluate(el => el.removeAttribute('disabled'));
  // Exercise the live media query. The native box gets an inset outline.
  // Today's currentColor todo already exceeds the kit's edge contrast.
  const standard = await role('input');
  await page.emulateMedia({contrast: 'more'});
  await expect.poll(() => role('input')).not.toBe(standard);
  const strong = await role('input');
  await expect(checkbox).toHaveCSS('outline-style', 'solid');
  await expect(checkbox).toHaveCSS('outline-color', strong);
  const increased = await page.evaluate(contrast, 'fields');
  for (const [id, {ratio}] of Object.entries(increased)) {
    const probe = host.locator('#' + id);
    await expect(probe).toHaveCSS('border-color', strong);
    expect(ratio, id).toBeGreaterThanOrEqual(3);
    if (id !== 'todo') expect(ratio, id).toBeGreaterThan(rest[id].ratio);
    await probe.hover();
    // The todo also changes its background. Compare like states across preferences.
    const hover = (await page.evaluate(contrast, 'fields'))[id].ratio;
    expect(hover, id + ' hover').toBeGreaterThanOrEqual(3);
    if (id !== 'todo') expect(hover, id + ' hover').toBeGreaterThan(hovered[id]);
    await page.mouse.move(0, 0);
  }
  await page.emulateMedia({contrast: 'no-preference'});
  await expect.poll(() => role('input')).toBe(standard);
  await host.evaluate(el => el.remove());
}

const dir = process.env.ADS1_DIR;
test.skip(!dir, 'Set ADS1_DIR to an external capture directory.');
test.use({freshWorkspace: true, viewport: {width: 1280, height: 860}});

test('Able comparison', async ({ownerPage: page, request}) => {
  test.setTimeout(420_000);
  page.setDefaultTimeout(12_000);
  const baseline = process.env.ADS1_BASELINE === '1';
  mkdirSync(dir!, {recursive: true});
  for (const name of ['Field notes', 'Interview guide', 'Research archive']) await newPage(request, name);
  const id = await newPage(request, 'Reading room', {
    names: [], values: [],
    editorjs: {blocks: [
      {type: 'paragraph', data: {text: 'Our first Saturday at the library brought twelve readers to the long table by the windows. Most stayed for the full hour.'}},
      {type: 'header', data: {level: 2, text: 'What we heard'}},
      {type: 'paragraph', data: {text: 'Readers liked choosing a book together, then reading quietly. The map at the entrance helped newcomers find us.'}},
      {type: 'paragraph', data: {text: '<b>One small change</b> for next time — leave a few seats open near the door for late arrivals.'}},
      {type: 'header', data: {level: 2, text: 'Before the next session'}},
      {type: 'checklist', data: {items: [
        {text: 'Reserve the window table', checked: true},
        {text: 'Print another set of maps', checked: false},
        {text: 'Ask the librarian for short stories', checked: false},
      ]}},
    ]},
  });
  await page.addInitScript((serverUrl) => {
    localStorage.setItem('openbook.onboarding.publishNudge', '1');
    localStorage.setItem('openbook.libraries', JSON.stringify([
      {id: 'remote', icon: '📚', name: 'Fieldwork', serverUrl},
    ]));
  }, SERVER);

  await compare(id, false);
  // Create this page last so the original sidebar fixture remains unchanged.
  const teal = await newPage(request, 'Library visits', {
    editor: 'blocks', blockdoc: {blocks: [
      {id: 'count', type: 'number', props: {label: 'Readers at the long table', name: 'readers', value: 12}},
      {id: 'increment', type: 'actionbutton', props: {btnlabel: 'Add a reader', action: 'increment', target: 'readers', amount: 1}},
      {id: 'remind', type: 'toggle', props: {name: 'reminder', label: 'Remind me next Saturday', value: false}},
    ]}, editorjs: {blocks: []}, names: [], values: [],
  });
  await compare(teal, true);

  async function compare(pageId: string, isTeal: boolean) {
    await page.goto('/?page=' + pageId + '&shell=desktop');
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({colorScheme: scheme, reducedMotion: 'reduce'});
      const todayFields = new Map<string, string>();
      const todayEdges = new Map<string, number>();
      // Apply the kit before opening each overlay. FluidHover measures its row's
      // radius on entry, so switching an already open panel would leave stale geometry.
      for (const kit of baseline ? ['before'] : ['today', 'openbook', 'mix', 'house']) {
        const preview = kit !== 'before' && kit !== 'today';
        const open = async (accent = isTeal ? 'teal' : 'default') => {
          await page.evaluate(({scheme, accent}) => {
            localStorage.setItem('theme', scheme);
            localStorage.setItem('openbook.appearance', JSON.stringify({themeId: accent, sidebar: accent === 'violet' ? 'accent' : 'tinted'}));
          }, {scheme, accent});
          await page.goto('/?page=' + pageId + '&shell=desktop');
          await expect(page.locator('[role=dialog]')).toHaveCount(0);
          if (isTeal) await expect(page.locator('.obe-kit-action')).toBeVisible();
          else await expect(page.locator('.obe-text').filter({hasText: 'What we heard'})).toBeVisible();
          await expect(page.locator('html')).toHaveAttribute('data-sidebar', accent === 'violet' ? 'accent' : 'tinted');
          await expect(page.locator('html')).toHaveClass(new RegExp(scheme));
          if (preview) {
            await page.evaluate(kit => { document.documentElement.dataset.ads = kit; }, kit);
            await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--radius-md')))
              .toBe(kit !== 'house' ? '0.375rem' : '0.625rem');
          }
        };
        async function capture(surface: string) {
          await page.mouse.move(0, 0);
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(450);
          if (isTeal) {
            // A previous editor session can briefly remain in the awareness
            // list after reload. Wait for the real single-user state.
            await expect(page.locator('[aria-label$="other person here"], [aria-label$="other people here"]'))
              .toHaveCount(0, {timeout: 40_000});
          }
          if (surface === 'form') {
            // Radix may auto-select the URL after fill. Capture one focus state.
            const url = page.locator('#ws-url');
            await url.focus();
            await url.evaluate((el: HTMLInputElement) => el.setSelectionRange(el.value.length, el.value.length));
            await expect(url).toBeFocused();
            expect(await url.evaluate((el: HTMLInputElement) => el.selectionStart === el.selectionEnd)).toBe(true);
          }
          const name = join(dir!, [surface, scheme, kit].join('-'));
          await page.screenshot({path: name + '.png', animations: 'disabled', caret: 'hide'});
          const values = await page.evaluate(() => {
            const root = getComputedStyle(document.documentElement);
            const vars = ['background', 'foreground', 'primary', 'input', 'popover', 'border', 'radius-md'];
            return Object.fromEntries(vars.map(k => [k, root.getPropertyValue('--' + k)]));
          });
          const ratios = await page.evaluate(contrast, surface);
          // Sample additional interaction states after saving the resting
          // frame. Release outside Connect so no connection is attempted.
          if (surface === 'document' || surface === 'menu' || surface === 'form') {
            const [selector, key] = surface === 'document' ? ['[role=treeitem].text-sidebar-selection', 'selected']
              : surface === 'menu' ? ['[role=menu] .text-destructive', 'destructive']
                : ['[role=dialog] button.bg-primary', 'connect'];
            const target = page.locator(selector);
            // A single synthetic mousemove can be lost during hydration.
            // Require a changed backplate after the colour transition.
            const hover = key + 'Hover';
            await expect(async () => {
              await page.mouse.move(0, 0);
              await target.hover();
              await page.waitForTimeout(240);
              expect(await target.evaluate(el => el.matches(':hover'))).toBe(true);
              ratios[hover] = (await page.evaluate(contrast, surface))[key];
              expect(ratios[hover].bg).not.toEqual(ratios[key].bg);
            }).toPass({timeout: 5000});
            if (surface === 'form') {
              await page.mouse.down();
              // Under load :active can precede the first paint of the pressed fill.
              await expect(async () => {
                await page.waitForTimeout(200);
                expect(await target.evaluate(el => el.matches(':active'))).toBe(true);
                ratios.connectPressed = (await page.evaluate(contrast, surface)).connect;
                expect(ratios.connectPressed.bg).not.toEqual(ratios.connectHover.bg);
              }).toPass({timeout: 5000});
              await page.locator('#ws-name').hover();
              await page.mouse.up();
            }
            await page.mouse.move(0, 0);
          }
          const edge = ratios.profileField ?? ratios.selectEdge ?? ratios.inputEdge ?? ratios.numberEdge ?? ratios.uncheckedEdge;
          if (edge) {
            if (kit === 'today') todayEdges.set(surface, edge.ratio);
            else if (kit === 'mix') expect(edge.ratio, surface).toBe(todayEdges.get(surface));
            else if (preview) expect(edge.ratio, surface).toBeGreaterThanOrEqual(3);
          }
          if (preview) {
            if (surface === 'document' && kit === 'mix' && scheme === 'dark') {
              expect(ratios.wash.ratio).toBeGreaterThanOrEqual(1.28);
              expect(ratios.selected.ratio).toBeGreaterThanOrEqual(4.5);
            }
            if (surface === 'controls') {
              expect(ratios.outline.ratio).toBeLessThan(2);
              expect(ratios.picker.ratio).toBeLessThan(2);
            }
            if (surface === 'settings') {
              expect(ratios.off.ratio).toBeGreaterThanOrEqual(3);
              if (scheme === 'dark') expect(ratios.reset.fg).toEqual([255, 255, 255]);
            }
            if (surface === 'menu') expect(ratios.divider.fg).toEqual(ratios.menuEdge.fg);
            if (surface === 'teal') {
              expect(ratios.editorOff.ratio).toBeGreaterThanOrEqual(3);
            }
            const radii = await page.evaluate(() => {
              const roles = ['#ws-name', '[role=menu]', '[role=dialog]'];
              return roles.map(sel => {
                const el = document.querySelector(sel);
                return el && getComputedStyle(el).borderTopLeftRadius;
              });
            });
            const [input, menu, dialog] = kit !== 'house' ? ['6px', '8px', '12px'] : ['10px', '20px', '30px'];
            if (surface === 'form') expect(radii).toEqual([input, menu, dialog]);
            if (surface === 'menu') expect(radii[1]).toBe(menu);
          }
          writeFileSync(name + '.json', JSON.stringify({values, ratios}, null, 2));
        }
        await open();
        if (isTeal) {
          await capture('teal');
          await checkSwitch(page.locator('.obe-kit-switch'), true, preview);
          continue;
        }
        await capture('document');
        await page.getByRole('button', {name: 'Page actions'}).click();
        await expect(page.getByRole('menu')).toBeVisible();
        await capture('menu');
        await page.keyboard.press('Escape');
        await page.keyboard.press('ControlOrMeta+k');
        await expect(page.locator('[cmdk-item]').first()).toBeVisible();
        await capture('palette');
        await page.keyboard.press('Escape');
        await page.getByRole('button', {name: 'Settings', exact: true}).first().click();
        await page.getByRole('button', {name: 'General', exact: true}).click();
        await expect(page.locator('#ob-language')).toBeVisible();
        const spellcheck = page.locator('#settings-general [role=switch]').last();
        await spellcheck.click();
        await spellcheck.blur();
        await capture('settings');
        await checkSwitch(spellcheck, false, preview);
        await spellcheck.click();
        await expect(spellcheck).toHaveAttribute('aria-checked', 'true');
        await page.keyboard.press('Escape');
        await page.getByRole('button', {name: /Fieldwork|127\.0\.0\.1/}).first().click({timeout: 5000});
        await page.getByRole('menuitem', {name: /Connect to a library/}).click();
        await page.locator('#ws-name').fill('City Library');
        await page.locator('#ws-url').fill('https://library.example.org');
        await capture('form');
        await open();
        await page.getByRole('button', {name: 'Settings', exact: true}).first().click();
        await page.getByRole('button', {name: 'Profile', exact: true}).first().click();
        await expect(page.locator('#ob-profile-name')).toBeVisible();
        await capture('controls');
        await page.keyboard.press('Escape');
        await expect(page.locator('#settings-profile')).toBeHidden();
        await open('violet');
        await capture('violet');
        if (!baseline) await checkFields(page, kit, todayFields);
      }
    }
  }
});
