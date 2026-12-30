import {chooseLabel, expect, test} from './fixtures';
import type {APIRequestContext} from '@playwright/test';
import {SERVER, emptySnapshot} from './seed';

test.use({freshWorkspace: true, viewport: {width: 420, height: 800}});

test('narrow shell: persisted sidebar collapses and drawer dismissals work', {tag: ['@shell']}, async ({page, request}) => {
  const destinationResponse = await request.post(`${SERVER}/api/pages`, {
    data: {name: 'Drawer destination', data: emptySnapshot},
  });
  expect(destinationResponse.ok()).toBeTruthy();
  const destinationId = ((await destinationResponse.json()) as {id: string}).id;
  // Reproduce the blocker: an existing desktop session persisted the sidebar
  // as docked + open before the browser was narrowed.
  await page.addInitScript(() => {
    localStorage.setItem('hud', JSON.stringify({sideNav: {open: true, docked: true}}));
  });
  await page.goto(`/?page=${destinationId}`);

  const drawer = page.locator('[data-sidebar-drawer]');
  await expect(drawer).not.toBeInViewport();

  await page.getByRole('button', {name: 'Toggle sidebar'}).click();
  await expect(drawer).toBeInViewport();

  const scrim = page.locator('[data-sidebar-scrim]');
  await expect(scrim).toBeVisible();
  // Click on the uncovered right edge, not the drawer layered over the scrim.
  await scrim.click({position: {x: 400, y: 100}});
  await expect(scrim).toHaveCount(0);
  await expect(drawer).not.toBeInViewport();

  await page.getByRole('button', {name: 'Toggle sidebar'}).click();
  await expect(drawer).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(drawer).not.toBeInViewport();

  await page.getByRole('button', {name: 'Toggle sidebar'}).click();
  await expect(drawer).toBeInViewport();
  await drawer.getByRole('button', {name: 'Home', exact: true}).click();
  await expect(drawer).not.toBeInViewport();
});

test('narrow settings: Appearance color modes remain visible and clickable', {tag: ['@shell']}, async ({page}) => {
  await page.goto('/');
  await page.getByRole('button', {name: 'Toggle sidebar'}).click();
  const drawer = page.locator('[data-sidebar-drawer]');
  await expect(drawer).toBeInViewport();
  await drawer.getByRole('button', {name: 'Settings'}).click();
  await expect(drawer).not.toBeInViewport();
  const settings = page.getByRole('dialog', {name: 'Settings', exact: true});
  await chooseLabel(page, settings.getByRole('combobox', {name: 'Settings', exact: true}), 'Appearance');
  const modes = settings.getByRole('radiogroup', {name: 'Color mode', exact: true});

  for (const [label, value] of [
    ['Light', 'light'],
    ['Dark', 'dark'],
    ['System', 'system'],
  ] as const) {
    // The radio itself is visually hidden: its label is the segment people see and tap.
    const segment = modes.locator('label').filter({has: page.getByRole('radio', {name: label, exact: true})});
    await expect(segment).toBeVisible();
    await expect(segment).toBeInViewport({ratio: 1});
    await segment.click();
    await expect(segment.getByRole('radio')).toBeChecked();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('theme'))).toBe(value);
  }
});

async function seedDatabase(request: APIRequestContext): Promise<string> {
  const pageResponse = await request.post(`${SERVER}/api/pages`, {
    data: {name: 'Narrow database', data: emptySnapshot},
  });
  expect(pageResponse.ok()).toBeTruthy();
  const pageId = ((await pageResponse.json()) as {id: string}).id;
  const schema = {
    properties: [{id: 'p_status', name: 'Status', type: 'select', options: [{id: 's_open', label: 'Open', color: 'blue'}]}],
    views: [
      {id: 'v_table', name: 'Table', type: 'table', filters: [], sorts: []},
      {id: 'v_board', name: 'Board', type: 'board', filters: [], sorts: [], groupByPropertyId: 'p_status'},
      {id: 'v_list', name: 'List', type: 'list', filters: [], sorts: []},
      {id: 'v_gallery', name: 'Gallery', type: 'gallery', filters: [], sorts: []},
    ],
  };
  const databaseResponse = await request.post(`${SERVER}/api/databases`, {
    data: {pageId, name: 'Narrow database', schema},
  });
  expect(databaseResponse.ok()).toBeTruthy();
  const databaseId = ((await databaseResponse.json()) as {id: string}).id;
  const rowResponse = await request.post(`${SERVER}/api/databases/${databaseId}/rows`, {
    data: {name: 'First narrow row', properties: {p_status: 's_open'}},
  });
  expect(rowResponse.ok()).toBeTruthy();
  return pageId;
}

test('narrow database: toolbar stays compact and horizontally scrollable', {tag: ['@database']}, async ({page, request}) => {
  const pageId = await seedDatabase(request);
  await page.goto(`/?page=${pageId}`);

  const toolbar = page.locator('[data-database-toolbar]');
  await expect(toolbar).toBeVisible();
  const box = await toolbar.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeLessThan(44);
  expect(await toolbar.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
});

test('a row opens over a page with little room, and closing it returns to the table', {tag: ['@database']}, async ({page, request}) => {
  await page.setViewportSize({width: 820, height: 560});
  await page.goto(`/?page=${await seedDatabase(request)}`);
  const row = page.locator('tr[data-row-anchor]').first();
  const open = row.getByRole('button', {name: 'Open row'});
  await row.hover();
  // The name ends where the tools begin.
  const name = (await row.locator('[data-row-title]').boundingBox())!;
  const tools = (await row.getByRole('button', {name: 'Add sub-item'}).boundingBox())!;
  expect(name.x + name.width).toBeLessThanOrEqual(tools.x);
  await open.click();
  const pane = page.locator('[data-split-pane]');
  await expect(pane).toHaveAttribute('data-covers', 'true');
  await expect(row).toBeHidden();
  expect((await pane.boundingBox())!.width).toBeGreaterThan(500);

  // Found again as it was after a reload, and beside the page once both fit.
  await page.reload();
  await expect(pane).toHaveAttribute('data-covers', 'true');
  await page.setViewportSize({width: 1280, height: 560});
  await expect(pane).not.toHaveAttribute('data-covers');
  await expect(row).toBeVisible();
  await page.setViewportSize({width: 820, height: 560});
  await expect(pane).toHaveAttribute('data-covers', 'true');
  await page.locator('[data-split-pane]').press('Escape');
  await expect(pane).toHaveCount(0);

  await row.hover();
  await open.click();
  await expect(pane).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(pane).toHaveCount(0);
  await expect(open).toBeFocused();

  // So does the button that names the page.
  await page.keyboard.press('Enter');
  await expect(pane).toBeVisible();
  const beside = page.url();
  await pane.getByRole('button', {name: /^Back to /}).click();
  await expect(pane).toHaveCount(0);
  await expect(open).toBeFocused();

  // Whoever opens the link asked for a split view, and keeps it after a reload.
  expect(beside).toContain('split=');
  await page.evaluate(() => sessionStorage.clear()); // as in another tab
  await page.goto('about:blank');
  await page.goto(beside);
  await expect(pane).toBeVisible();
  await expect(pane).not.toHaveAttribute('data-covers');
  await page.reload();
  await expect(pane).toBeVisible();
  await expect(pane).not.toHaveAttribute('data-covers');
});

test('page header controls collapse by pane width without wrapping or overlap', {tag: ['@editor']}, async ({page, request}) => {
  await page.setViewportSize({width: 1400, height: 800});
  const pageResponse = await request.post(`${SERVER}/api/pages`, {
    data: {name: 'Responsive header controls', data: emptySnapshot},
  });
  expect(pageResponse.ok()).toBeTruthy();
  const pageId = ((await pageResponse.json()) as {id: string}).id;

  await page.goto(`/?page=${pageId}`);
  await expect(page.getByRole('button', {name: 'Page actions'})).toBeVisible();

  const bar = page.locator('[data-page-header-controls]');
  const assertSingleRow = async (): Promise<void> => {
    await page.getByLabel('Page title').hover();
    const barBox = await bar.boundingBox();
    expect(barBox).not.toBeNull();
    expect(barBox!.height).toBeLessThanOrEqual(32);
    expect(await bar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

    const boxes = await bar.locator('[data-page-header-item]:visible').evaluateAll((items) =>
      items.map((item) => {
        const box = item.getBoundingClientRect();
        return {left: box.left, right: box.right, top: box.top, bottom: box.bottom};
      }),
    );
    for (const box of boxes) {
      expect(box.left).toBeGreaterThanOrEqual(barBox!.x - 1);
      expect(box.right).toBeLessThanOrEqual(barBox!.x + barBox!.width + 1);
      expect(box.top).toBeGreaterThanOrEqual(barBox!.y - 1);
      expect(box.bottom).toBeLessThanOrEqual(barBox!.y + barBox!.height + 1);
    }
    const ordered = boxes.sort((a, b) => a.left - b.left);
    for (let index = 1; index < ordered.length; index += 1) {
      expect(ordered[index].left).toBeGreaterThanOrEqual(ordered[index - 1].right - 1);
    }
  };

  // A desktop-wide viewport still narrows the primary editor once a split is
  // opened. Enter through this header's own control, then prove the 40rem
  // collapse follows the editor pane rather than the 1400px viewport.
  await assertSingleRow();
  await expect(bar.locator('[data-page-header-item="add-cover"]')).toBeVisible();
  await bar.getByRole('button', {name: 'Customise page'}).click();
  const splitPane = page.locator('[data-split-pane]');
  await expect(splitPane).toBeVisible();
  await expect(bar.locator('[data-page-header-item="add-cover"]')).toBeHidden();
  // With a mouse too, the main page's own buttons fold into "…" beside a split, except
  // the one that closes it. On a 1280px screen they still fit.
  const header = page.locator('nav.sticky');
  await page.setViewportSize({width: 1280, height: 800});
  await expect(header.getByRole('button', {name: 'Copy link'})).toBeVisible();
  await page.setViewportSize({width: 1100, height: 800});
  await expect(header.getByRole('button', {name: 'Copy link'})).toBeHidden();
  await expect(header.getByRole('button', {name: 'Close split'})).toBeVisible();
  await page.setViewportSize({width: 1400, height: 800});
  await splitPane.getByRole('button', {name: 'Hide split pane'}).click();
  await expect(splitPane).toHaveCount(0);
  // Restore the wide primary-pane setup used by the viewport-only checks below.
  await page.getByRole('button', {name: 'Toggle sidebar'}).click();
  await expect(page.locator('[data-sidebar-drawer]')).not.toBeInViewport();

  await page.setViewportSize({width: 900, height: 800});
  await assertSingleRow();
  await expect(bar.locator('[data-page-header-item="backlinks"]')).toBeVisible();
  await expect(bar.locator('[data-page-header-item="add-cover"]')).toBeVisible();
  await expect(bar.getByRole('button', {name: 'More actions'})).toBeHidden();

  await page.setViewportSize({width: 570, height: 800});
  await assertSingleRow();
  await expect(bar.locator('[data-page-header-item="backlinks"]')).toBeVisible();
  await expect(bar.locator('[data-page-header-item="add-cover"]')).toBeHidden();
  await bar.getByRole('button', {name: 'More actions'}).click();
  await expect(page.getByRole('menuitem', {name: 'Add cover'})).toBeVisible();
  await page.keyboard.press('Escape');

  await page.setViewportSize({width: 360, height: 800});
  await assertSingleRow();
  await expect(bar.locator('[data-page-header-item="backlinks"]')).toBeHidden();
  await bar.getByRole('button', {name: 'More actions'}).click();
  await expect(page.getByRole('menuitem', {name: 'Linked references'})).toBeVisible();
  await expect(page.getByRole('menuitem', {name: 'Add cover'})).toBeVisible();
  await page.keyboard.press('Escape');

  await page.evaluate(() => localStorage.setItem('theme', 'dark'));
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await assertSingleRow();
});

test.describe('on a phone', () => {
  test.use({hasTouch: true, isMobile: true});

  test('the page header keeps the title and "…", and the menu has the rest', {tag: ['@shell']}, async ({page, request}) => {
    const response = await request.post(`${SERVER}/api/pages`, {data: {name: 'Phone header', data: emptySnapshot}});
    const id = ((await response.json()) as {id: string}).id;
    await page.goto(`/?page=${id}`);
    const header = page.locator('nav.sticky');
    const more = header.getByRole('button', {name: 'Page actions'});
    await expect(more).toBeVisible();
    for (const name of ['Go forward', 'Split view', 'Present', 'Share', 'Copy link', 'Add to favorites']) {
      await expect(header.getByRole('button', {name, exact: true})).toBeHidden();
    }
    await more.tap();
    for (const name of ['Present', 'Share', 'Copy link', 'Add to favorites']) {
      await expect(page.getByRole('menuitem', {name, exact: true})).toHaveCount(1);
    }
    await expect(page.getByRole('menuitem', {name: 'Open in split view'})).toHaveCount(0);

    // Every export format fits on the smallest phone.
    await page.keyboard.press('Escape');
    await page.setViewportSize({width: 320, height: 640});
    await more.tap();
    await page.getByRole('menuitem', {name: 'Export', exact: true}).tap();
    await expect(page.getByRole('menuitem', {name: 'Back', exact: true})).toBeFocused();
    const formats = await page.getByRole('group', {name: 'Export', exact: true}).getByRole('menuitem').all();
    expect(formats.length).toBeGreaterThan(5);
    for (const format of formats) await expect(format).toBeInViewport({ratio: 1});

    // A long press on the page keeps its menu on the screen, under the finger. Lifting
    // the finger must not pick the row that ended up there.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{x: 100, y: 500}]});
    const row = page.getByRole('menuitem', {name: 'Export', exact: true});
    await expect(row).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    await row.tap();
    await expect(page.getByRole('menuitem', {name: 'Back', exact: true})).toBeFocused();
    const panel = (await page.getByRole('menu').boundingBox())!;
    expect(panel.x).toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(320);

    // Holding a finger near the left edge opens the page menu, not the sidebar, which a
    // mouse resting there shows.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await touch.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{x: 8, y: 500}]});
    await expect(page.getByRole('menu')).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    await page.waitForTimeout(300);
    await expect(page.locator('[data-sidebar-drawer]')).not.toBeInViewport();
  });

  test('Customise page covers the page, and gives it back', {tag: ['@shell']}, async ({page, request}) => {
    await page.setViewportSize({width: 320, height: 640});
    const response = await request.post(`${SERVER}/api/pages`, {data: {name: 'Phone pane', data: emptySnapshot}});
    await page.goto(`/?page=${((await response.json()) as {id: string}).id}`);
    const open = page.getByRole('button', {name: 'Customise page', exact: true});
    await open.tap();
    const pane = page.locator('[data-split-pane]');
    await expect(pane).toBeInViewport({ratio: 1});
    expect((await pane.boundingBox())!.width).toBeGreaterThan(300);
    await expect(open).toBeHidden();
    await expect(pane).toBeFocused();

    // It does so up to the width where the sidebar docks, then sits beside the page.
    await page.setViewportSize({width: 767, height: 800});
    await expect(pane).toBeInViewport({ratio: 1});
    expect((await pane.boundingBox())!.width).toBeGreaterThan(740);
    await expect(open).toBeHidden();
    await page.setViewportSize({width: 768, height: 800});
    await expect(open).toBeVisible();
    await expect.poll(async () => Math.round((await pane.boundingBox())!.width)).toBe(323);

    await page.setViewportSize({width: 320, height: 640});
    await pane.getByRole('button', {name: 'Hide split pane'}).tap();
    await expect(open).toBeFocused();
  });

  test('the sidebar shows the pages first and scrolls as one', {tag: ['@shell']}, async ({page, request}) => {
    await page.setViewportSize({width: 320, height: 640});
    for (let n = 1; n <= 9; n += 1) {
      await request.post(`${SERVER}/api/pages`, {data: {name: `Page ${n}`, data: emptySnapshot}});
    }
    await page.goto('/');
    await page.getByRole('button', {name: 'Toggle sidebar'}).tap();
    await expect(page.getByRole('treeitem').nth(4)).toBeInViewport({ratio: 1});
    const suggested = page.locator('[data-sidebar-section="suggested"]');
    await expect(suggested).not.toBeInViewport();
    await page.locator('[data-sidebar-scroll]').evaluate((list) => list.scrollTo(0, list.scrollHeight));
    await expect(page.locator('[data-onboarding-nudge]')).toBeInViewport({ratio: 1});
    await expect(suggested).toBeInViewport();
  });

  test('every action for selected rows stays on the screen', {tag: ['@database']}, async ({page, request}) => {
    await page.setViewportSize({width: 320, height: 640});
    await page.goto(`/?page=${await seedDatabase(request)}`);
    await page.locator('tbody input[type="checkbox"]').first().check();
    for (const name of ['Set property', 'Duplicate', 'Delete', 'Clear']) {
      const action = page.getByRole('button', {name, exact: true});
      await expect(action).toBeInViewport({ratio: 1});
      expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(36);
    }
  });

  test('a table row has only "…", beside its name', {tag: ['@database']}, async ({page, request}) => {
    await page.setViewportSize({width: 390, height: 844});
    await page.goto(`/?page=${await seedDatabase(request)}`);
    const row = page.locator('tr[data-row-anchor]').first();
    const more = row.getByRole('button', {name: 'Row actions'});
    await expect(more).toBeVisible();
    await expect(row.getByRole('button', {name: 'Open row'})).toBeHidden();
    await expect(row.getByRole('button', {name: 'Add sub-item'})).toBeHidden();
    const name = (await row.locator('[data-row-title]').boundingBox())!;
    expect(name.x + name.width).toBeLessThanOrEqual((await more.boundingBox())!.x);
    await more.tap();
    await page.getByRole('menuitem', {name: 'Add sub-item'}).tap();
    await expect(page.locator('tr[data-row-anchor]')).toHaveCount(2);
  });
});
