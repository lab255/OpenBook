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
