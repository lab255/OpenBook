import {expect, test} from './fixtures';
import {SERVER} from './seed';

test.use({freshWorkspace: true});

// The lit row is what Enter does. While a search is out, results from the search
// before it stay on screen so the list doesn't blink, but Enter must not open one.
test('command palette: Enter leaves results from the previous search alone', {tag: ['@shell', '@p1']}, async ({page, request}) => {
  const add = async (name: string, texts: string[]) => {
    const blocks = texts.map((text, i) => ({id: `${name}${i}`.replace(/\W/g, ''), type: 'paragraph', data: {text}}));
    const res = await request.post(`${SERVER}/api/pages`, {data: {name, data: {editorjs: {blocks}, values: [], names: []}}});
    expect(res.ok()).toBe(true);
    return (await res.json()).id as string;
  };
  const home = await add('Start here', ['Nothing to find.']);
  await add('Venue', ['The harbour hall lantern order is late.']);
  const catering = await add('Catering', ['Bring the harbour hall lantern hooks.']);
  await page.goto(`/?page=${home}`);
  await expect(page.getByRole('button', {name: 'Page actions', exact: true})).toBeVisible();

  let release = () => {};
  let hold = false;
  await page.route('**/api/ai/search', async (route) => {
    if (hold) await new Promise<void>((done) => { release = done; });
    await route.continue();
  });

  await page.keyboard.press('ControlOrMeta+k');
  const input = page.locator('[cmdk-input]');
  const notes = page.locator('[data-search-snippet]');
  const lit = page.locator('[cmdk-item][aria-selected="true"]');
  const fill = page.locator('[data-fluid-hover="command"]');
  const fillIsOn = async (row: typeof lit) =>
    Math.abs((await fill.boundingBox())!.y - (await row.boundingBox())!.y) < 1;
  await input.fill('harbour');
  await expect(notes).toHaveCount(2);
  await expect(lit).toHaveCount(1);
  await expect(fill).toHaveCSS('opacity', '1');

  // The next search is out: both rows still fit it, neither is lit or filled, Enter waits.
  hold = true;
  await input.pressSequentially(' hall');
  await expect(notes).toHaveCount(2);
  await expect(lit).toHaveCount(0);
  await expect(fill).toHaveCSS('opacity', '0');
  await expect(page.getByRole('status').filter({hasText: 'Searching…'})).toBeVisible();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  await expect(input).toBeVisible();
  expect(page.url()).toContain(home);

  // The arrow keys still reach a row by choice, and screen readers follow it.
  await page.keyboard.press('ArrowDown');
  await expect(lit).toHaveCount(1);
  await expect(fill).toHaveCSS('opacity', '1');
  expect(await fillIsOn(lit), 'the fill comes back on the chosen row').toBe(true);
  await expect(page.getByText('Searching…')).toHaveCount(0);
  await expect(input).toHaveAttribute('aria-activedescendant', (await lit.getAttribute('id'))!);

  // Typing again takes the choice back; the answer lights the first row.
  release();
  await input.pressSequentially(' lan');
  await expect(lit).toHaveCount(0);
  hold = false;
  await expect.poll(async () => { release(); return lit.count(); }).toBe(1);
  await expect(notes.first()).toHaveAttribute('aria-selected', 'true');
  await expect(fill).toHaveCSS('opacity', '1');

  await notes.filter({hasText: 'Catering'}).click();
  await expect(page).toHaveURL(new RegExp(catering));
});
