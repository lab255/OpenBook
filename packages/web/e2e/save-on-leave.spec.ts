import {test, expect} from './fixtures';
import {newPage} from './seed';

// Longer than a browser delivers while a page is being left, so only the change itself can make it.
const longPage = {
  editorjs: {blocks: Array.from({length: 900}, (_, i) => ({type: 'paragraph', data: {text: `Line ${i} of a page that is longer than one last request may be.`}}))},
  values: [], names: [],
};

test('what you just typed is there again after reloading or closing the tab at once', {tag: ['@datalayer', '@p1']}, async ({page, request}) => {
  const id = await newPage(request, 'Left at once', longPage);
  // The server also remembers live typing, but only until it stops. Show what is really stored.
  await page.context().route('**/api/pages/*/sync', (route) => route.abort());
  await page.goto(`/?page=${id}`);
  const lastLine = page.locator('[contenteditable="true"]').last();
  await lastLine.click();
  await page.keyboard.type('Saved. ');
  await expect(page.getByText('Saved', {exact: true})).toBeVisible();

  await page.keyboard.type('Then reloaded. ');
  await page.reload();
  await expect(page.getByText('Then reloaded.')).toBeVisible();

  await lastLine.click();
  await page.keyboard.press('End');
  await page.keyboard.type('Then closed.');
  const again = await page.context().newPage();
  await page.close({runBeforeUnload: true});
  await again.goto(`/?page=${id}`);
  await expect(again.getByText('Then closed.')).toBeVisible();
});
