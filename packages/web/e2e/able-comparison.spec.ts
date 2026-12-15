import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Page} from '@playwright/test';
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
    for (const id of ['live', 'plugin', 'kit']) probe(id, '#probe-' + id, 'border');
    break;
  case 'controls':
    probe('upload', '#settings-profile button.border-input:not(#ob-profile-avatar)');
    probe('outline', '#settings-profile button.border-input:not(#ob-profile-avatar)', 'border');
    probe('picker', '#ob-profile-avatar', 'border');
    probe('profileField', '#ob-profile-name', 'border');
    probe('off', '#settings-profile [role=switch][aria-checked=false]', 'track');
    break;
  case 'settings':
    probe('language', '#ob-language');
    probe('selectEdge', '#ob-language', 'border');
    probe('switch', '[role=switch]', 'fill');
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

// Exercise the app stylesheet in Chromium. These isolated state probes never
// appear in a capture and use the editor's actual form and plugin selectors.
async function checkFields(page: Page) {
  await page.evaluate(() => {
    const host = document.createElement('div');
    host.id = 'field-probes';
    host.style.cssText = 'position:fixed;inset:0;z-index:500;background:hsl(var(--background))';
    host.innerHTML = `<div class="obe-form-live"><label class="obe-form-field"><input id="probe-live"></label></div>
      <input class="obe-ui-field" id="probe-plugin"><select class="obe-kit-select" id="probe-kit"></select>`;
    document.body.append(host);
  });
  await page.mouse.move(700, 700);
  const rest = await page.evaluate(contrast, 'fields');
  for (const [id, {ratio}] of Object.entries(rest)) {
    expect(ratio, id).toBeGreaterThanOrEqual(3);
    await page.locator('#probe-' + id).hover();
    await page.waitForTimeout(180);
    expect((await page.evaluate(contrast, 'fields'))[id].ratio, id + ' hover').toBeGreaterThanOrEqual(ratio);
  }
  const field = page.locator('#probe-plugin');
  const role = (name: string) => page.evaluate(name => {
    const swatch = document.createElement('div');
    swatch.style.color = 'hsl(var(--' + name + '))';
    document.body.append(swatch);
    const value = getComputedStyle(swatch).color;
    swatch.remove();
    return value;
  }, name);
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
  await page.locator('#field-probes').evaluate(el => el.remove());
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
    ]}, editorjs: {blocks: []}, names: [], values: [],
  });
  await compare(teal, true);

  async function compare(pageId: string, isTeal: boolean) {
    await page.goto('/?page=' + pageId + '&shell=desktop');
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({colorScheme: scheme, reducedMotion: 'reduce'});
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
          if (preview) {
            if (surface === 'document' && kit === 'mix' && scheme === 'dark') {
              expect(ratios.wash.ratio).toBeGreaterThanOrEqual(1.28);
              expect(ratios.selected.ratio).toBeGreaterThanOrEqual(4.5);
            }
            if (surface === 'controls') {
              expect(ratios.profileField.ratio).toBeGreaterThanOrEqual(3);
              expect(ratios.off.ratio).toBeGreaterThanOrEqual(3);
              expect(ratios.outline.ratio).toBeLessThan(2);
              expect(ratios.picker.ratio).toBeLessThan(2);
            }
            if (surface === 'settings') {
              expect(ratios.selectEdge.ratio).toBeGreaterThanOrEqual(3);
              if (scheme === 'dark') expect(ratios.reset.fg).toEqual([255, 255, 255]);
            }
            if (surface === 'menu') expect(ratios.divider.fg).toEqual(ratios.menuEdge.fg);
            if (surface === 'teal') expect(ratios.numberEdge.ratio).toBeGreaterThanOrEqual(3);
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
        await capture('settings');
        await page.keyboard.press('Escape');
        await page.getByRole('button', {name: /Fieldwork|127\.0\.0\.1/}).first().click({timeout: 5000});
        await page.getByRole('menuitem', {name: /Connect to a library/}).click();
        await page.locator('#ws-name').fill('City Library');
        await page.locator('#ws-url').fill('https://library.example.org');
        await capture('form');
        await open();
        await page.getByRole('button', {name: 'Settings', exact: true}).first().click();
        await page.getByRole('button', {name: 'General', exact: true}).click();
        await page.locator('#settings-general [role=switch]').last().click();
        await page.getByRole('button', {name: 'Profile', exact: true}).first().click();
        await expect(page.locator('#settings-profile [role=switch][aria-checked=false]')).toBeVisible();
        await capture('controls');
        await page.locator('#settings-profile [role=switch]').click();
        await page.keyboard.press('Escape');
        await expect(page.locator('#settings-profile')).toBeHidden();
        await open('violet');
        await capture('violet');
        if (preview) await checkFields(page);
      }
    }
  }
});
