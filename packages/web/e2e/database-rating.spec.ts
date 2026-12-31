import {test, expect} from './fixtures';
import type {APIRequestContext} from '@playwright/test';
import {SERVER} from './seed';

const schema = {
  properties: [{id: 'p_rate', name: 'Rating', type: 'rating'}],
  views: [{id: 'v_tbl', name: 'Table', type: 'table', filters: [], sorts: []}],
};
async function seed(request: APIRequestContext, properties: object[] = schema.properties): Promise<string> {
  const p = await request.post(`${SERVER}/api/pages`, {data: {name: `Rate ${Date.now()}`, data: {editorjs: {blocks: []}, values: [], names: []}}});
  const pageId = ((await p.json()) as {id: string}).id;
  const d = await request.post(`${SERVER}/api/databases`, {data: {pageId, name: 'T', schema: {...schema, properties}}});
  const dbId = ((await d.json()) as {id: string}).id;
  const tag = dbId.slice(0, 8);
  for (const r of [
    {name: 'A', properties: {p_rate: 3}}, {name: 'B', properties: {p_rate: 5}}, {name: 'C', properties: {p_rate: 1}},
  ]) await request.post(`${SERVER}/api/databases/${dbId}/rows`, {data: {...r, name: `${r.name} ${tag}`}});
  return pageId;
}
test('rating cell', {tag: ['@database']}, async ({page, request}) => {
  const pageId = await seed(request);
  await page.goto(`/?page=${pageId}`);
  await page.getByRole('button', {name: 'Add column'}).waitFor();
  // Each rating cell renders 5 star buttons.
  const firstCell = page.getByRole('group', {name: 'Rating'}).first();
  await expect(firstCell.getByRole('button')).toHaveCount(5);
  await page.screenshot({path: 'test-results/rating.png'});
  // Clicking the 4th star sets the rating (the cell stays interactive).
  await firstCell.getByRole('button', {name: '4 stars'}).click();
  await expect(firstCell.getByRole('button', {name: '4 stars'})).toHaveAttribute('aria-pressed', 'true');
});

test('a value that can’t be saved stays in its cell, and moves nothing', {tag: ['@database']}, async ({page, request}) => {
  const pageId = await seed(request, [{id: 'p_note', name: 'Note', type: 'text'}, ...schema.properties]);
  await page.goto(`/?page=${pageId}`);
  const note = page.locator('td[data-label="Note"]').first();
  const field = note.locator('input');
  const size = () => note.evaluate((cell) => { const {x, y, width, height} = cell.getBoundingClientRect(); return [x, y, width, height]; });
  await field.fill('Draft');
  await field.press('Tab');
  await expect.poll(async () => JSON.stringify(await (await request.get(`${SERVER}/api/export`)).json())).toContain('Draft');
  const before = await size();

  let away = true;
  await page.route('**/api/databases/*/rows/*', (route) => away ? route.abort() : route.continue());
  await field.fill('Final');
  await field.press('Tab');
  const again = note.getByRole('button', {name: 'Not saved. Try again'});
  await expect(again).toBeVisible();
  expect(await size()).toEqual(before);

  // Another page, and back.
  await page.getByRole('button', {name: 'New page', exact: true}).first().click();
  await expect(note).toHaveCount(0);
  await page.goBack();
  await expect(field).toHaveValue('Final');
  away = false;
  await again.click();
  await expect(again).toHaveCount(0);
  await expect.poll(async () => JSON.stringify(await (await request.get(`${SERVER}/api/export`)).json())).toContain('Final');
});
