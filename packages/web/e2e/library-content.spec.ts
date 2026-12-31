import {test, expect} from './fixtures';
import {emptySnapshot, newPage} from './seed';

// What a library may do in the app: its extensions run only if it is the one on this
// computer, and its files and text are shown, never run. In WebKit too (playwright.config.ts).

type Ran = Window & {ran?: string[]};
const NOTE = '(window.opener ?? window).ran = [...((window.opener ?? window).ran ?? []), \'NAME\']';
const extension = {
  manifest: {id: 'acme.probe', name: 'Probe', version: '1.0.0', main: 'index.js'},
  files: {'index.js': `${NOTE.replace('NAME', 'extension')}; exports.default = () => {};`},
  enabled: true,
  installedAt: '2026-01-01T00:00:00.000Z',
};
/** A picture (GIF) that is a page as well: read as one, it leaves a note in local storage. */
const PICTURE = Buffer.concat([
  Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
  Buffer.from('<script>localStorage.setItem(\'ran\', \'file\')</script>'),
]);

test.beforeEach(async ({page}) => {
  await page.route('**/api/plugins', (route) => route.fulfill({json: [extension], headers: {'access-control-allow-origin': '*'}}));
});

test('lists the extensions of another library without running them, after a reload too', {tag: ['@plugins', '@p1']}, async ({page}) => {
  for (let visit = 0; visit < 2; visit += 1) {
    await page.goto('/');
    await expect(page.getByRole('button', {name: 'Page actions'})).toBeVisible();
    await page.keyboard.press('ControlOrMeta+,');
    await page.getByRole('button', {name: 'Extensions', exact: true}).click();
    await expect(page.locator('[data-extension="acme.probe"]')).toHaveAttribute('data-extension-state', 'elsewhere');
    await expect(page.getByText('Extensions run only in the library on this computer.')).toBeVisible();
    expect(await page.evaluate(() => (window as Ran).ran)).toBeUndefined();
  }
});

test('runs no extension on a shared site', {tag: ['@plugins', '@p1']}, async ({page, dataServer}) => {
  await page.setExtraHTTPHeaders({'x-openbook-prefix': 'books'});
  await page.route((url) => url.port !== new URL(dataServer).port && url.pathname.startsWith('/api/') && !url.pathname.endsWith('/plugins'), async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/live') return route.abort();
    const answer = await route.fetch({url: `${dataServer}${url.pathname}${url.search}`}).catch(() => null);
    return answer ? route.fulfill({response: answer}) : route.abort().catch(() => undefined); // the test has ended
  });
  const listed = page.waitForResponse('**/api/plugins');
  await page.goto('/');
  await listed;
  await expect(page.getByRole('button', {name: 'Page actions'})).toBeVisible();
  expect(await page.evaluate(() => (window as Ran).ran)).toBeUndefined();
  await page.unrouteAll({behavior: 'ignoreErrors'});
});

test('shows a file as the picture it is, and never opens it as a page', {tag: ['@editor', '@p1']}, async ({page, request}) => {
  const id = await newPage(request, 'Picture page', {
    ...emptySnapshot, editor: 'blocks', blockdoc: {blocks: [{id: 'img', type: 'image', props: {assetId: 'a'.repeat(64), alt: 'A dot', width: '60%'}}]},
  });
  let mime = 'image/gif';
  await page.route('**/api/assets/**', (route) => route.fulfill({
    json: {id: 'a', mime, size: PICTURE.length, data: PICTURE.toString('base64')}, headers: {'access-control-allow-origin': '*'},
  }));
  const picture = page.locator('img.obe-image-img');
  const menu = async (): Promise<void> => {
    await page.goto(`/?page=${id}`);
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
    await picture.click({button: 'right'});
    await expect(page.getByRole('menuitem', {name: 'Save image as…'})).toBeVisible();
  };
  const open = page.getByRole('menuitem', {name: 'Open original'});

  await menu();
  const opened = page.waitForEvent('popup');
  await open.click();
  await (await opened).waitForLoadState().catch(() => undefined);

  mime = 'text/html';
  await menu();
  await expect(open).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('ran'))).toBeNull();
});

test('reads text of an older page without running what is in it', {tag: ['@editor', '@p1']}, async ({page, request}) => {
  const text = `Older text<img src="x:" onerror="${NOTE.replace('NAME', 'text')}">`;
  const id = await newPage(request, 'Older page', {...emptySnapshot, editorjs: {blocks: [{type: 'paragraph', data: {text}}]}});
  await page.goto(`/?page=${id}`);
  await expect(page.getByText('Older text')).toBeVisible();
  await page.waitForTimeout(300); // a failed picture says so a moment later
  expect(await page.evaluate(() => (window as Ran).ran)).toBeUndefined();
});
