import {test, expect} from '@playwright/test';
import {pageToBookHtml} from '../../sdk/src/bookfile';

test('KNOWN VIOLATION M5 script double-escape state extends island in Chromium', async ({page}) => {
  const record = {id: 'p', name: 'Hostile', icon: null, updatedAt: '2026', data: {editorjs: {blocks: [{id: 'b', type: 'paragraph', data: {text: '<!--<script>'}}]}, names: [], values: []}};
  const html = pageToBookHtml(record).replace('</body>', '<p id="sentinel">after</p></body>');
  await page.setContent(html);
  const raw = await page.locator('script[type="application/openbook+json"]').textContent();
  expect(raw, 'M5 fixed? Remove registry entry and invert the boundary check.').toContain('id="sentinel"');
  await expect(page.locator('#sentinel')).toHaveCount(0);
  // Fault-removal probe: escaping less-than restores the HTML tokenizer boundary.
  await page.setContent(html.replace('<!--<script>', '\\u003c!--\\u003cscript>'));
  await expect(page.locator('#sentinel')).toHaveText('after');
  expect(JSON.parse((await page.locator('script[type="application/openbook+json"]').textContent())!)).toEqual({version: 1, ...record});
});
