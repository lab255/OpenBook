import {afterAll, beforeAll, expect, test} from 'vitest';
import {generateSubmissionKey} from '@book.dev/sdk';
import {accessFixture, type AccessFixture} from './testUtils/accessFixture';
import {PageStore} from './store';
let f: AccessFixture;
beforeAll(async () => {f = await accessFixture();});
afterAll(async () => {await f.close();});
test('R5 page form uploads and submissions refuse trash with a valid capability and recover after restore', async () => {
  const page = await f.page();
  const database = await f.store.createDatabase({pageId: page.id, schema: {properties: [{id: 'files', name: 'Files', type: 'files'}], views: []}});
  const key = generateSubmissionKey();
  const props = {formId: 'form', submissionKey: key, enabled: true, databaseId: database.id,
    schema: {formId: 'form', submissionKey: key, enabled: true, databaseId: database.id,
      fields: [{id: 'files', kind: 'files', label: 'Files', required: false, columnId: 'files'}], confirmation: {message: 'Received'}}};
  await f.store.upsertPage({id: page.id, data: {editor: 'blocks', editorjs: {blocks: []}, values: [], names: [],
    blockdoc: {v: 1, update: '', blocks: [{id: 'block-form', type: 'form', props}]}}});
  await f.store.deletePage(page.id);
  const app = f.app();
  const upload = () => app.request(`/api/pages/${page.id}/forms/form/uploads`, {
    method: 'POST', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...f.headers.owner},
    body: JSON.stringify({key, fieldId: 'files', name: 'test.png', mime: 'image/png', data: 'AQID'}),
  });
  const denied = await upload();
  expect([denied.status, await denied.json()]).toEqual([404, {error: 'form not found'}]);
  const submission = await app.request(`/api/pages/${page.id}/forms/form/submissions`, {
    method: 'POST', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...f.headers.owner},
    body: JSON.stringify({key, values: {}, idempotencyKey: 'trash-form'}),
  });
  expect([submission.status, await submission.json()]).toEqual([404, {error: 'form not found'}]);
  expect(await f.db.query('SELECT token FROM form_uploads WHERE page_id = $1', [page.id])).toEqual([]);
  expect(await new PageStore(f.db).listRows(database.id)).toEqual([]);
  await f.store.restorePage(page.id);
  const restored = await upload();
  expect(restored.status, await restored.text()).toBe(201);
  expect(await f.db.query('SELECT token FROM form_uploads WHERE page_id = $1', [page.id])).toHaveLength(1);
});
