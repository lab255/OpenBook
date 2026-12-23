import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {expect, test} from '@playwright/test';
import {guardArtifactScript} from '../../ui/src/export/guardArtifactScript';

const marker = `"use strict";
function getComputedStyle() {}
document.body.dataset.ran = typeof getComputedStyle;
try { void parent.document; document.body.dataset.parent = 'readable'; }
catch { document.body.dataset.parent = 'blocked'; }
// no trailing newline`;

test('a guarded artifact only runs inside an isolated srcdoc', async ({page}) => {
  const script = guardArtifactScript(marker);
  expect(script).toBeTruthy();
  const hash = createHash('sha256').update(script!).digest('base64');
  const doc = (text: string) => `<meta data-ob-artifact="Unavailable" http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'"><body><script>${text}</script>`;
  const result = await page.evaluate(async ({allowed, changed, extra}) => {
    const original = window.getComputedStyle;
    const run = async (html: string, sandbox: boolean, framed = false) => {
      const frame = document.createElement('iframe');
      if (sandbox) frame.sandbox.add('allow-scripts');
      if (framed) frame.src = URL.createObjectURL(new Blob([html], {type: 'text/html'}));
      else frame.srcdoc = html;
      const loaded = new Promise<void>(resolve => { frame.onload = () => resolve(); });
      document.body.append(frame);
      await loaded;
      if (framed) URL.revokeObjectURL(frame.src);
    };
    await run(allowed, false);
    await run(allowed, true, true);
    await run(allowed, true);
    await run(changed, true);
    await run(extra, true);
    await run(allowed.replace('<meta ', '<meta data-ob-export '), true);
    return window.getComputedStyle === original;
  }, {allowed: doc(script!), changed: doc(script!.replace('typeof getComputedStyle', '"changed"')), extra: doc(marker)});
  expect(result).toBe(true);
  for (const i of [0, 1, 3, 4, 5]) {
    const body = page.frameLocator('iframe').nth(i).locator('body');
    await expect(body).toBeAttached();
    expect(await body.getAttribute('data-ran')).toBeNull();
    expect(await body.evaluate(() => getComputedStyle.toString())).toContain('[native code]');
  }
  const body = page.frameLocator('iframe').nth(2).locator('body');
  await expect(body).toHaveAttribute('data-ran', 'function');
  await expect(body).toHaveAttribute('data-parent', 'blocked');
  await page.setContent(doc(script!));
  expect(await page.locator('body').getAttribute('data-ran')).toBeNull();
  expect(await page.evaluate(() => getComputedStyle.toString())).toContain('[native code]');
});

test('offline and hosted exports keep the counter sandboxed and reject edited assets', async ({page}) => {
  const dir = resolve('e2e-viewer/generated');
  const folder = resolve(dir, 'folder/parity-fixture--fx-root/parity-fixture--fx-root.html');
  const single = resolve(dir, 'export-page.html');
  const contents = readFileSync(single, 'utf8');
  const changed = contents.replace('var n=0;', 'var n=8;');
  expect(changed !== contents).toBe(true);
  await page.route('https://export.test/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/changed') return route.fulfill({contentType: 'text/html', body: changed});
    const file = new Map([
      ['/page', single], ['/folder/page', folder],
      ['/_openbook/viewer.js', resolve(dir, 'folder/_openbook/viewer.js')],
    ]).get(path);
    return file ? route.fulfill({path: file}) : route.abort();
  });
  const widget = page.frameLocator('iframe[data-testid="sandboxed-html-frame"]');
  for (const url of [pathToFileURL(folder).href, 'https://export.test/folder/page', 'https://export.test/page']) {
    await page.goto(url);
    await expect(widget.locator('#leak'), url).toHaveText('host: blocked');
    await widget.getByRole('button').click();
    await expect(widget.locator('#n')).toHaveText('1');
  }
  await page.goto('https://export.test/changed');
  await expect(widget.getByRole('status')).toContainText('HTML artifact unavailable');
  await expect(widget.getByRole('button')).toHaveCount(0);
});
