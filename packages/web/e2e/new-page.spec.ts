import type {APIRequestContext, Page} from '@playwright/test';
import {test, expect} from './fixtures';
import {newPage, SERVER} from './seed';

// A new page is there before the library has it. These need the order of keys, focus and history of
// a real browser, and run in WebKit too (playwright.config.ts): the Mac app is one.

async function openPage(page: Page, request: APIRequestContext, name: string) {
  const blocks = [{id: 'a', type: 'paragraph', text: [{t: 'Line one'}]}];
  const id = await newPage(request, name, {editorjs: {blocks: []}, values: [], names: [], editor: 'blocks', blockdoc: {blocks}});
  await page.goto(`/?page=${id}`);
  const text = page.locator('[data-block-text="a"]');
  await expect(text).toHaveText('Line one');
  return text;
}
const add = (page: Page) => page.getByRole('button', {name: 'New page', exact: true}).first();
/** Answers of the library take `ms` longer, those that `lose` names never come. A page isn't read before `held` ends. */
const slow = async (page: Page, ms: number, lose: (method: string) => 'request' | 'answer' | null = () => null, held: () => Promise<void> | undefined = () => undefined) => {
  await page.route('**/api/pages**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    if (route.request().method() === 'GET' && /\/api\/pages\/[0-9a-f-]{36}$/.test(new URL(route.request().url()).pathname)) await held();
    // Not what the live page sends all the time.
    const lost = /\/api\/pages(\/[0-9a-f-]{36})?$/.test(new URL(route.request().url()).pathname) ? lose(route.request().method()) : null;
    if (lost === 'answer') await route.fetch();
    await (lost ? route.abort() : route.continue()).catch(() => undefined); // the page may be closed by now
  });
};

test('a new page takes title and text before the library has it, and nothing moves when it does', {tag: ['@shell']}, async ({page, request}) => {
  const old = await openPage(page, request, 'Before');
  const title = page.getByLabel('Page title');
  const standIn = page.locator('[data-new-page]');
  const places = (root: string) => page.evaluate((at) => ['.ob-page-title', '.obe-text'].map((part) => {
    const {x, y, width, height} = document.querySelector(`${at} ${part}`)!.getBoundingClientRect();
    return [x, y, width, height].map(Math.round);
  }), root);
  await slow(page, 300);

  await add(page).click();
  await expect(title).toBeFocused();
  await expect(standIn).toBeVisible();
  const before = await places('[data-new-page]');
  await page.keyboard.type('Shopping\nmilk\neggs', {delay: 60}); // the library's page takes over meanwhile
  await expect(standIn).toHaveCount(0);
  await page.keyboard.type(' and tea');
  await expect(title).toHaveValue('Shopping');
  await expect(page.locator('.obe-text')).toHaveText(['milk', 'eggs and tea']);
  expect((await places('body')).map(([x, y, width]) => [x, y, width])).toEqual(before.map(([x, y, width]) => [x, y, width]));

  // Left before the library has it: the old page gets its own keys, the new one what it had.
  await add(page).click();
  await page.keyboard.type('Left\nearly');
  await expect(standIn).toBeVisible();
  await page.getByRole('treeitem', {name: 'Before'}).first().click();
  await expect(old).toHaveText('Line one');
  await old.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' more');
  await expect(old).toHaveText('Line one more');
  await page.getByRole('treeitem', {name: 'Left'}).first().click();
  await expect(title).toHaveValue('Left');
  await expect(page.locator('.obe-text')).toHaveText(['early']);
});

test('the browser goes back from a new page, and on through the pages before it', {tag: ['@shell']}, async ({page, request}) => {
  const other = await newPage(request, 'Other');
  await openPage(page, request, 'Before');
  const title = page.getByLabel('Page title');
  await page.getByRole('treeitem', {name: 'Other'}).first().click();
  await expect(page).toHaveURL(new RegExp(other));
  await slow(page, 800);
  await add(page).click();
  await page.keyboard.type('Plan');
  await expect(page.locator('[data-new-page]')).toBeVisible();
  await page.evaluate(() => history.back());
  await expect(title).toHaveValue('Other');
  await expect(page).toHaveURL(new RegExp(other));
  await page.evaluate(() => history.back());
  await expect(title).toHaveValue('Before');
  await page.evaluate(() => history.forward());
  await expect(title).toHaveValue('Other');
  await expect(page.getByRole('treeitem', {name: 'Plan'}).first()).toBeVisible();
  await expect(title).toHaveValue('Other');
});

test('Back leads out of the first new page of a browser tab, not out of OpenBook', {tag: ['@shell']}, async ({page, request}) => {
  await openPage(page, request, 'First');
  await slow(page, 800);
  await add(page).click();
  await page.keyboard.type('Plan');
  await page.getByRole('button', {name: 'Go back', exact: true}).click();
  await expect(page.getByLabel('Page title')).toHaveValue('First');
  await expect(page.getByRole('treeitem', {name: 'Plan'}).first()).toBeVisible();
});

test('a new page that can’t be stored stays within reach, and has its text once', {tag: ['@shell']}, async ({page, request}) => {
  await openPage(page, request, 'Before');
  const down = {POST: 'request', PUT: 'answer'} as Record<string, 'request' | 'answer'>;
  let held: Promise<void> | undefined;
  await slow(page, 200, (method) => down[method] ?? null, () => held);
  await add(page).click();
  await page.keyboard.type('Plan\nmilk\neggs');
  await expect(page.getByRole('alert').getByRole('button', {name: 'Try again'})).toBeVisible();
  const message = page.locator('[data-toast-id]');
  const show = async () => {
    await expect(message.getByRole('button')).toHaveText(['Show']);
    await message.getByRole('button').click();
    await expect(page.locator('[data-new-page] .obe-text')).toHaveText(['milk', 'eggs']);
    await expect(message).toHaveCount(0);
  };
  await page.getByRole('treeitem', {name: 'Before'}).first().click();
  await show();

  // Made now, and left before it can be shown: the library stores the text, but its answer is lost.
  delete down.POST;
  let left = () => {};
  held = new Promise((resolve) => { left = resolve; });
  await page.getByRole('button', {name: 'Try again'}).click();
  await page.getByRole('treeitem', {name: 'Before'}).first().click();
  left();
  await show();
  delete down.PUT;
  await page.getByRole('button', {name: 'Try again'}).click();
  await expect(page.locator('[data-new-page]')).toHaveCount(0);
  await expect(page.getByLabel('Page title')).toHaveValue('Plan');
  await expect(page.locator('.obe-text')).toHaveText(['milk', 'eggs']);
  const pages = (await (await request.get(`${SERVER}/api/pages`)).json()) as {name: string | null}[];
  expect(pages.filter(({name}) => name === 'Plan')).toHaveLength(1);
});

test('a new page you discard goes to the Trash, unless there is a page in it', {tag: ['@shell']}, async ({page, request}) => {
  await openPage(page, request, 'Before');
  let lost: 'answer' | 'request' = 'answer';
  let held: Promise<void> | undefined;
  await slow(page, 300, (method) => method === 'PUT' ? lost : null, () => held);
  const all = async (path: string) => (await (await request.get(`${SERVER}/api/${path}`)).json()) as {name: string | null; parentId: string | null; id: string}[];
  /** `takenOver`: left when its page in the library is there, but couldn't be saved. Otherwise before that. */
  const discard = async (keys: string, {child, takenOver}: {child?: string; takenOver?: boolean} = {}) => {
    let left = () => {};
    held = takenOver ? undefined : new Promise((resolve) => { left = resolve; });
    lost = takenOver ? 'request' : 'answer'; // a live page hears from the library what arrived
    await add(page).click();
    await page.keyboard.type(keys);
    await expect(page.locator('[data-new-page]')).toHaveCount(takenOver ? 0 : 1);
    await page.getByRole('treeitem', {name: 'Before'}).first().click();
    left();
    await page.locator('[data-toast-id]').getByRole('button', {name: 'Show'}).click();
    if (child) await request.post(`${SERVER}/api/pages`, {data: {name: child, parentId: (await all('pages')).find(({name}) => name === keys)!.id, data: {editorjs: {blocks: []}, values: [], names: []}}});
    await page.getByRole('alert').getByRole('button', {name: 'Discard'}).click();
    await page.getByRole('dialog').getByRole('button', {name: 'Discard'}).click();
    await expect(page.locator('[data-new-page]')).toHaveCount(0);
  };
  await discard('Errands\nmilk');
  await expect(page.getByRole('treeitem', {name: 'Errands'})).toHaveCount(0);
  await expect.poll(async () => (await all('trash')).map(({name}) => name)).toContain('Errands');

  await discard('Later\ntea', {takenOver: true});
  await expect.poll(async () => (await all('trash')).map(({name}) => name)).toContain('Later');

  await discard('Trip', {child: 'Packing'});
  await page.waitForTimeout(1500); // time enough to be put away
  expect((await all('pages')).map(({name}) => name)).toEqual(expect.arrayContaining(['Trip', 'Packing']));
});

test('a picture chosen, and a page made with [[, while the library gets the page', {tag: ['@shell', '@editor']}, async ({page, request}) => {
  await openPage(page, request, 'Before');
  await slow(page, 400);
  await add(page).click();
  await page.keyboard.type('Album\n/image');
  await expect(page.locator('.obe-slash-label').first()).toHaveText('Image');
  await page.keyboard.press('Enter');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', {name: 'Upload an image'}).click()]);
  await page.waitForTimeout(1500); // the library has the page long since
  await chooser.setFiles({name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')});
  await expect(page.locator('[data-block-image] img')).toBeVisible();
  await expect(page.locator('[data-new-page]')).toHaveCount(0);
  await expect(page.locator('[data-block-image] img')).toBeVisible();

  await add(page).click();
  await page.keyboard.type('Parent\n[[Its child');
  await expect(page.locator('.obe-slash')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('.obe-text a')).toHaveText(/Its child/);
  await expect(page.locator('[data-new-page]')).toHaveCount(0);
  await expect(page.locator('.obe-text a')).toHaveText(/Its child/);
  const pages = (await (await request.get(`${SERVER}/api/pages`)).json()) as {id: string; name: string | null; parentId: string | null}[];
  const parent = pages.find(({name}) => name === 'Its child')?.parentId;
  await expect(page).toHaveURL(new RegExp(parent!));
});

// Not a new page, but the same browsers: leaving is what they do differently.
test('what you typed before leaving a page is kept until it is saved, and closing asks until then', {tag: ['@shell']}, async ({page, request}) => {
  await newPage(request, 'Other');
  const text = await openPage(page, request, 'Before');
  const id = new URL(page.url()).searchParams.get('page') ?? page.url().match(/[0-9a-f-]{36}/)![0];
  const asked: string[] = [];
  page.on('dialog', (dialog) => { asked.push(dialog.type()); void dialog.dismiss(); });
  let down = true;
  await page.route('**/api/pages/**', (route) => down && route.request().method() !== 'GET' ? route.abort() : route.fallback());
  await text.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' more');
  await page.getByRole('treeitem', {name: 'Other'}).first().click();
  await expect(page.getByLabel('Page title')).toHaveValue('Other');
  const message = page.locator('[data-toast-id]');
  await expect(message).toContainText('“Before” isn’t saved yet');
  await page.close({runBeforeUnload: true});
  await expect.poll(() => asked).toEqual(['beforeunload']);

  await message.getByRole('button', {name: 'Show'}).click();
  await expect(text).toHaveText('Line one more');
  await expect(message).toHaveCount(0);
  await page.getByRole('treeitem', {name: 'Other'}).first().click();
  await expect(page.getByLabel('Page title')).toHaveValue('Other');
  await expect(message).toContainText('“Before” isn’t saved yet'); // so that it can go once it is saved
  down = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(async () => JSON.stringify((await (await request.get(`${SERVER}/api/pages/${id}`)).json()).data.blockdoc.blocks)).toContain('Line one more');
  await expect(message).toHaveCount(0);
  const closed = page.waitForEvent('close');
  await page.close({runBeforeUnload: true});
  await closed;
  expect(asked).toHaveLength(1);
});
