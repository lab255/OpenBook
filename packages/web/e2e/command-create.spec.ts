import {expect, test} from './fixtures';
import {newPage, SERVER} from './seed';

test.use({freshWorkspace: true});

// Owner ruling 2026-12-22: with no match, the palette shows New page “…” but does not
// light it, so a typo followed by Enter never leaves a stray page behind.
test('command palette: Enter alone never creates a page', {tag: ['@shell', '@p1']}, async ({page, request}) => {
  await newPage(request, 'Start here');
  await page.goto('/');
  await expect(page.getByRole('button', {name: 'Page actions', exact: true})).toBeVisible();
  const names = async () => ((await (await request.get(`${SERVER}/api/pages`)).json()) as {name: string | null}[]).map((p) => p.name).sort();
  // Compare against this list, not a fixed one: an earlier AI test on the same worker leaves
  // the server-managed “AI usage” page behind, and the workspace reset can't delete it.
  const before = await names();
  expect(before).toContain('Start here');

  let release = () => {};
  let hold = false;
  await page.route('**/api/ai/search', async (route) => {
    if (hold) await new Promise<void>((done) => { release = done; });
    await route.continue();
  });

  await page.keyboard.press('ControlOrMeta+k');
  const input = page.locator('[cmdk-input]');
  const offer = page.locator('[cmdk-item]').filter({hasText: 'New page “'});
  const lit = page.locator('[cmdk-item][aria-selected="true"]');
  const fill = page.locator('[data-fluid-hover="command"]');

  // Hidden keywords count from the start of a word: “unpin” does not answer “np”.
  await input.fill('np');
  await expect(offer).toBeVisible();
  await expect(page.locator('[cmdk-item]')).toHaveCount(1);
  await input.fill('pin');
  await expect(page.locator('[cmdk-item]').filter({hasText: 'favorites'})).toHaveCount(1);

  // Enter and ↓ pressed while the search is out don't carry over to the offer.
  hold = true;
  await input.fill('zzqx');
  await expect(page.getByRole('status').filter({hasText: 'Searching…'})).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  hold = false;
  await expect.poll(async () => { release(); return offer.count(); }).toBe(1);
  await expect(lit).toHaveCount(0);
  await expect(fill).toHaveCSS('opacity', '0');
  await expect(offer).toHaveCSS('opacity', '1');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  await expect(input).toBeVisible();
  expect(await names()).toEqual(before);

  // The pointer lights it, and typing puts it out again.
  await page.mouse.move(5, 5);
  await offer.hover();
  await expect(lit).toHaveCount(1);
  await expect(fill).toHaveCSS('opacity', '1');
  await input.pressSequentially('k');
  await expect(offer).toContainText('zzqxk');
  await expect(lit).toHaveCount(0);

  // So does ↓, and then Enter creates.
  await page.keyboard.press('ArrowDown');
  await expect(lit).toHaveCount(1);
  await expect(input).toHaveAttribute('aria-activedescendant', (await lit.getAttribute('id'))!);
  await page.keyboard.press('Enter');
  await expect(input).toHaveCount(0);
  await expect.poll(names).toEqual([...before, 'zzqxk'].sort());
});
