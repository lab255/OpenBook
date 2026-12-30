import {test, expect, takeSnapshot, showReadOnly} from './fixtures';
import {SERVER} from './seed';

// Whole-document read-only / viewer rendering (OB-205). A caller who can't write
// reads the page locked: no edit chrome (gutter, block menu, slash, drag, title
// typing), but interactive widgets stay live — the present-mode treatment lifted
// to a normal page.
//
// We make THIS browser read-only by changing what the server answers to it: the library, the
// page and its database all say that it can't write (`showReadOnly`). The real server is never
// mutated (the per-worker data server is shared across spec files; closing the
// gate for real would 403 every other spec's guest writes), and the page content
// still loads from the untouched server.
test('a read-only viewer sees no edit chrome, cannot type, but widgets stay live', {tag: ['@sharing', '@visual', '@p1']}, async ({page, request}, testInfo) => {
  const blockdoc = {
    blocks: [
      {id: 'h1', type: 'heading', props: {level: 1}, text: [{t: 'Read Only Report'}]},
      {id: 'p1', type: 'paragraph', text: [{t: 'You are viewing this page.'}]},
      {id: 'sl', type: 'slider', props: {name: 'x', value: 4, min: 0, max: 10}},
    ],
  };
  const res = await request.post(`${SERVER}/api/pages`, {
    data: {
      name: `Viewer ${Date.now()}`,
      data: {editor: 'blocks', blockdoc, editorjs: {blocks: []}, values: [], names: []},
    },
  });
  const {id} = (await res.json()) as {id: string};

  // Present the library and its pages as read-only to this context only.
  const writeAgain = await showReadOnly(page);

  await page.goto(`/?page=${id}`);

  // The editor renders, and settles into its locked state (the marker class the
  // read-only CSS keys off — also our "canWrite resolved to false" signal).
  const root = page.locator('.obe-root');
  await expect(root).toHaveClass(/obe-readonly/);
  await expect(root.getByText('You are viewing this page.')).toBeVisible();

  // No edit chrome: no gutter add-block / drag handle, no inline block menu.
  await expect(page.getByLabel('Add a block below')).toHaveCount(0);
  await expect(page.getByLabel('Drag to move, click for actions')).toHaveCount(0);
  await expect(root.locator('.obe-gutter')).toHaveCount(0);

  // The paragraph is not editable, and typing into it changes nothing.
  const para = page.locator('.obe-text-paragraph');
  await expect(para).toHaveAttribute('contenteditable', 'false');
  await para.click();
  await page.keyboard.type('SHOULD NOT APPEAR');
  await expect(root).not.toContainText('SHOULD NOT APPEAR');

  // Typing "/" never opens the slash menu on a locked page.
  await page.keyboard.type('/');
  await expect(page.locator('.obe-slash')).toHaveCount(0);

  // The title is locked too (it's a real <textarea>, an obvious typing leak).
  await expect(page.locator('.ob-page-title')).toHaveAttribute('readonly', /.*/);

  // …but the interactive widget stays live for the reader.
  await expect(root.locator('.obe-kit-slider input[type=range]')).toBeEnabled();

  await takeSnapshot(page, testInfo); // visual: the locked, read-only document

  // Drop the override → the same caller is a writer again (owner/writer unchanged).
  await writeAgain();
  await page.reload();
  await expect(page.locator('.obe-root')).not.toHaveClass(/obe-readonly/);
  await expect(page.locator('.obe-text-paragraph')).toHaveAttribute('contenteditable', 'true');
});

// A server from before pages said who can change them: the library says it, and that has to do.
test('a page of an older server is read-only as well', {tag: ['@sharing', '@p1']}, async ({page, request}) => {
  const res = await request.post(`${SERVER}/api/pages`, {
    data: {
      name: `Older viewer ${Date.now()}`,
      data: {editor: 'blocks', blockdoc: {blocks: [{id: 'p1', type: 'paragraph', text: [{t: 'You are viewing this page.'}]}]}, editorjs: {blocks: []}, values: [], names: []},
    },
  });
  const {id} = (await res.json()) as {id: string};
  await showReadOnly(page, {older: true});
  await page.goto(`/?page=${id}`);
  await expect(page.locator('.obe-root')).toHaveClass(/obe-readonly/);
  await expect(page.locator('.obe-text-paragraph')).toHaveAttribute('contenteditable', 'false');
  await expect(page.locator('.ob-page-title')).toHaveAttribute('readonly', /.*/);
});
