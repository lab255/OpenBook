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
  await page.close({runBeforeUnload: true});
  await expectStored('Then closed.');
});

test('closing the tab asks once a save has failed, gets no answer or has no connection', {tag: ['@datalayer', '@p1']}, async ({page, request}) => {
  const id = await newPage(request, 'Not saved');
  let asked = 0;
  page.on('dialog', (dialog) => { asked++; void dialog.dismiss(); });
  let answer: 'none' | 'error' | 'yes' = 'yes';
  await page.route('**/api/pages/**', async (route) => {
    if (route.request().method() === 'GET' || answer === 'yes') return route.fallback();
    if (answer === 'error') return route.fulfill({status: 503, body: '{}'});
  });
  await page.goto(`/?page=${id}`);
  const line = page.locator('[contenteditable="true"]').last();
  const isSave = (sent: {method(): string; url(): string}) => sent.method() === 'PUT' && sent.url().endsWith(id);
  const typeAndAsk = async (text: string, happens: () => Promise<unknown>) => {
    const before = asked;
    await line.click();
    await page.keyboard.press('End');
    const happened = happens();
    await page.keyboard.type(text);
    await happened;
    await page.close({runBeforeUnload: true});
    await expect.poll(() => asked).toBe(before + 1);
  };
  answer = 'error';
  await typeAndAsk('Failed. ', () => page.waitForResponse((response) => isSave(response.request())));
  answer = 'yes';
  const stored = () => expect.poll(async () => JSON.stringify((await (await request.get(`${SERVER}/api/pages/${id}`)).json()).data)).toContain(asked === 1 ? 'Failed. ' : 'Offline. ');
  await stored();

  await page.context().setOffline(true);
  await typeAndAsk('Offline. ', async () => undefined);
  await page.context().setOffline(false);
  await stored();

  answer = 'none';
  await typeAndAsk('Unanswered. ', async () => {
    await page.waitForRequest(isSave);
    await page.waitForTimeout(2100);
  });
});
