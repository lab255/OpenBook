import {test, expect} from './fixtures';
import {newPage, SERVER} from './seed';

// Longer than a browser delivers while a page is being left, so only the change itself can make it.
const longPage = {
  editorjs: {blocks: Array.from({length: 20}, () => ({type: 'paragraph', data: {text: 'A page longer than one last request may be. '.repeat(100)}}))},
  values: [], names: [],
};

test('what you just typed is stored after reloading or closing the tab at once', {tag: ['@datalayer', '@p1']}, async ({page, request}) => {
  const id = await newPage(request, 'Left at once', longPage);
  // The server also remembers live typing, but only until it stops. So read what is stored,
  // with no page open that could bring that back and save it.
  const expectStored = (text: string) => expect.poll(async () => {
    const {data} = await (await request.get(`${SERVER}/api/pages/${id}`)).json() as {data: {blockdoc?: {update?: string}}};
    return Buffer.from(data.blockdoc?.update ?? '', 'base64').includes(text);
  }, `“${text}” is stored`).toBe(true);
  await page.goto(`/?page=${id}`);
  const lastLine = page.locator('[contenteditable="true"]').last();
  await lastLine.click();
  await page.keyboard.type('Saved. ');
  await expectStored('Saved. ');

  await page.keyboard.type('Then reloaded. ');
  await page.reload({waitUntil: 'commit'});
  await page.goto('about:blank');
  await expectStored('Then reloaded. ');

  await page.goto(`/?page=${id}`);
  await lastLine.click();
  await page.keyboard.press('End');
  await page.keyboard.type('Then closed.');
  await page.context().newPage();
  page.once('dialog', (dialog) => void dialog.accept()); // the browser asks, as it isn't saved yet
  await page.close({runBeforeUnload: true});
  await expectStored('Then closed.');
});
