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
  expect(await count() - before).toBe(2);
  await expect(text).toBeHidden();
});
