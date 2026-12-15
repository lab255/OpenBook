import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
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
  const results: Record<string, unknown> = {};
  function probe(name: string, selector: string, edge?: 'border' | 'rail' | 'placeholder' | 'fill') {
    const node = document.querySelector(selector);
    if (!node) throw new Error(selector);
    const style = getComputedStyle(node);
    const layers: string[] = [];
    for (let el = edge === 'fill' ? node.parentElement : node; el; el = el.parentElement) {
      layers.unshift(getComputedStyle(el).backgroundColor);
    }
    const foreground = edge === 'rail' ? getComputedStyle(node, '::before').backgroundColor
      : edge === 'border' ? style.borderBottomColor
        : edge === 'placeholder' ? getComputedStyle(node, '::placeholder').color
          : edge === 'fill' ? style.backgroundColor : style.color;
    const bg = paint(layers);
    const fg = paint([...layers, foreground]);
    const ratio = (Math.max(bg.y, fg.y) + 0.05) / (Math.min(bg.y, fg.y) + 0.05);
    results[name] = {fg: fg.rgb, bg: bg.rgb, ratio: Number(ratio.toFixed(3))};
  }
  switch (surface) {
  case 'settings':
    probe('language', '#ob-language');
    probe('selectEdge', '#ob-language', 'border');
    probe('switch', '[role=switch]', 'fill');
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
    probe('destructive', '[role=menu] .text-destructive');
    break;
  case 'palette':
    probe('hint', '[cmdk-input]', 'placeholder');
    probe('searchEdge', '[cmdk-input-wrapper]', 'border');
    probe('heading', '[cmdk-group-heading]');
    break;
  default:
    probe('body', '.obe-text');
    probe('selected', '[role=treeitem].text-sidebar-selection');
    probe('rail', '[role=treeitem].text-sidebar-selection', 'rail');
    probe('uncheckedEdge', '.obe-todo-box:not(:checked)', 'border');
    probe('checkedEdge', '.obe-todo-box:checked', 'fill');
  }
  return results;
}

test.use({freshWorkspace: true, viewport: {width: 1280, height: 860}});

test('Able comparison', async ({ownerPage: page, request}) => {
  const dir = process.env.ADS1_DIR;
  test.skip(!dir, 'Set ADS1_DIR to an external capture directory.');
  test.setTimeout(240_000);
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

  await page.goto('/?page=' + id + '&shell=desktop');
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({colorScheme: scheme, reducedMotion: 'reduce'});
    // Apply the kit before opening each overlay. FluidHover measures its row's
    // radius on entry, so switching an already open panel would leave stale geometry.
    for (const kit of baseline ? ['before'] : ['today', 'openbook', 'house']) {
      const open = async (accent = false) => {
        await page.evaluate(({scheme, accent}) => {
          localStorage.setItem('theme', scheme);
          localStorage.setItem('openbook.appearance', JSON.stringify(accent ? {themeId: 'violet', sidebar: 'accent'} : {}));
        }, {scheme, accent});
        await page.reload();
        await expect(page.locator('.obe-text').filter({hasText: 'What we heard'})).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('data-sidebar', accent ? 'accent' : 'tinted');
        await expect(page.locator('html')).toHaveClass(new RegExp(scheme));
        if (kit === 'openbook' || kit === 'house') {
          await page.evaluate(kit => { document.documentElement.dataset.ads = kit; }, kit);
          await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--radius-md')))
            .toBe(kit === 'openbook' ? '0.375rem' : '0.625rem');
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
        if (kit === 'openbook' || kit === 'house') {
          const radii = await page.evaluate(() => {
            const roles = ['#ws-name', '[role=menu]', '[role=dialog]'];
            return roles.map(sel => {
              const el = document.querySelector(sel);
              return el && getComputedStyle(el).borderTopLeftRadius;
            });
          });
          const [input, menu, dialog] = kit === 'openbook' ? ['6px', '8px', '12px'] : ['10px', '20px', '30px'];
          if (surface === 'form') expect(radii).toEqual([input, menu, dialog]);
          if (surface === 'menu') expect(radii[1]).toBe(menu);
        }
        writeFileSync(name + '.json', JSON.stringify({values, ratios}, null, 2));
      }
      await open();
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
      await open(true);
      await capture('violet');
    }
  }
});
