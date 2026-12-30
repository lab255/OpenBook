import type {APIRequestContext, Page} from '@playwright/test';
import {test, expect} from './fixtures';
import {newPage, SERVER} from './seed';

// Unit tests can't see where a real browser leaves the cursor, or which key comes first.

async function openPage(page: Page, request: APIRequestContext, name: string) {
  const blocks = [{id: 'a', type: 'paragraph', text: [{t: 'Line one'}]}];
  const id = await newPage(request, name, {editorjs: {blocks: []}, values: [], names: [], editor: 'blocks', blockdoc: {blocks}});
  await page.goto(`/?page=${id}`);
  const text = page.locator('[data-block-text="a"]');
  await expect(text).toHaveText('Line one');
  return text;
}

test('what is typed right after ⌘N or + is the title of the one new page', {tag: ['@shell']}, async ({page, request}) => {
  const text = await openPage(page, request, 'Before');
  const title = page.getByLabel('Page title');
  const count = async () => ((await (await request.get(`${SERVER}/api/pages`)).json()) as unknown[]).length;
  const before = await count();
  await text.click();
  await page.keyboard.press('ControlOrMeta+n');
  await page.keyboard.type('Quick');
  await expect(title).toHaveValue('Quick');
  await expect(title).toBeFocused();
  await page.getByRole('button', {name: 'New page'}).first().click();
  await page.keyboard.type('Second one');
  await expect(title).toHaveValue('Second one');
  await expect(title).toBeFocused();
  await expect(page.locator('[data-new-page]')).toHaveCount(0); // the library has it
  expect(await count() - before).toBe(2);
  await expect(text).toBeHidden();
});

test('a new page takes title and text before the library has it, and nothing moves when it does', {tag: ['@shell']}, async ({page, request}) => {
  const old = await openPage(page, request, 'Before');
  const title = page.getByLabel('Page title');
  const add = page.getByRole('button', {name: 'New page', exact: true}).first();
  const standIn = page.locator('[data-new-page]');
  const places = (root: string) => page.evaluate((at) => ['.ob-page-title', '.obe-text'].map((part) => {
    const {x, y, width, height} = document.querySelector(`${at} ${part}`)!.getBoundingClientRect();
    return [x, y, width, height].map(Math.round);
  }), root);
  await page.route('**/api/pages**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue().catch(() => undefined); // the page may be closed by now
  });

  await add.click();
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
  await add.click();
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
  await page.route('**/api/pages', async (route) => {
    if (route.request().method() === 'POST') await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue().catch(() => undefined); // the page may be closed by now
  });
  await page.getByRole('button', {name: 'New page', exact: true}).first().click();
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

test('closing an overlay gives the selected text back', {tag: ['@shell']}, async ({page, request}) => {
  const text = await openPage(page, request, 'Overlays');
  const overlays: Record<string, () => Promise<void>> = {
    palette: () => page.keyboard.press('ControlOrMeta+k'),
    settings: () => page.keyboard.press('ControlOrMeta+,'),
    share: () => page.getByRole('button', {name: 'Share', exact: true}).click(),
    trash: () => page.getByRole('button', {name: 'Trash', exact: true}).click(),
  };
  for (const [name, open] of Object.entries(overlays)) {
    await text.evaluate((el: HTMLElement) => {
      el.focus();
      getSelection()!.setBaseAndExtent(el.firstChild!, 4, el.firstChild!, 0);
    });
    await open();
    const dialog = page.getByRole('dialog').filter({visible: true}).first();
    await expect(dialog, name).toBeVisible();
    // On the dialog itself: Space would change its first control.
    if (name === 'share') await expect(dialog).toBeFocused();
    await expect(text, name).not.toBeFocused();
    await page.keyboard.press('Escape');
    await expect(text, name).toBeFocused();
    expect(await page.evaluate(() => [String(getSelection()), getSelection()!.anchorOffset]), name).toEqual(['Line', 4]);
  }
});
