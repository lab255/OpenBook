import {test, expect, takeSnapshot, chooseValue} from './fixtures';

const primary = (page: import('@playwright/test').Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim());

test('color theme: switching the palette updates the accent and persists', {tag: ['@shell', '@visual']}, async ({page}, testInfo) => {
  await page.goto('/');
  await page.getByRole('button', {name: 'Settings'}).first().click();
  await page.getByRole('button', {name: 'Appearance'}).click();

  const before = await primary(page);
  await page.getByRole('button', {name: 'Forest'}).click();
  await expect.poll(() => primary(page)).not.toBe(before);
  const forest = await primary(page);
  await takeSnapshot(page, testInfo); // visual: Appearance tab with theme swatches

  await page.reload();
  await expect(page.getByRole('button', {name: 'Settings'}).first()).toBeVisible(); // settle
  await expect.poll(() => primary(page)).toBe(forest); // persisted
});

test('language: switching translates the chrome and persists', {tag: ['@shell', '@visual']}, async ({page}, testInfo) => {
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe('en');

  await page.getByRole('button', {name: 'Settings'}).first().click();
  await page.getByRole('button', {name: 'General'}).click();
  await chooseValue(page, '#ob-language', 'de');

  // The settings tab rail re-labels in German ("Darstellung" = Appearance).
  await expect(page.getByRole('button', {name: 'Darstellung'})).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe('de');
  await takeSnapshot(page, testInfo); // visual: German settings (also primes the chromatic snapshot helper)

  // Reload with no Settings deep link: the old test relied on the defect that
  // closed a param-present dialog on reload and exposed the sidebar.
  await page.keyboard.press('Escape');
  await expect(page).not.toHaveURL(/settings=/);
  await page.reload();
  // Settle on a locale-stable landmark: the chrome (incl. the Settings button)
  // now translates, so wait for the sidebar tree instead of an English label.
  await expect(page.getByRole('treeitem').first()).toBeVisible(); // settle
  await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe('de'); // persisted
});

test('page and 404 paint the chosen theme before hydration', {tag: ['@shell']}, async ({page}) => {
  await page.route('**/_next/static/chunks/**', route =>
    route.request().resourceType() === 'script' ? route.abort() : route.continue());
  await page.addInitScript(() => {
    if (location.pathname === '/') localStorage.setItem('theme', 'dark');
    else localStorage.removeItem('theme');
  });
  await page.emulateMedia({colorScheme: 'light'});
  await page.goto('/');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(33, 33, 33)');

  await page.emulateMedia({colorScheme: 'dark'});
  const missing = await page.goto('/missing-theme-test');
  expect(missing?.status()).toBe(404);
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(33, 33, 33)');
});
