import {test, expect, type Frame, type Page} from '@playwright/test';
import {EMBEDDED_FIRST_SCREEN_MS, EMBEDDED_TEST_MS} from './first-screen';

test.describe.configure({timeout: EMBEDDED_TEST_MS});
// The usual trace comes from a retry, and the test with real tabs never retries.
test.use({trace: 'retain-on-failure'});

/**
 * The in-webview data layer (item 2): with NO server configured, the web app
 * runs an embedded PGlite store on IndexedDB. This spec deliberately uses the
 * raw Playwright `test` (not `./fixtures`, which injects an `openbook.serverUrl`
 * override and a per-worker data server) so the app boots on the local store.
 * Each test gets a fresh, storage-isolated context, so PGlite starts empty.
 *
 * It proves two things that only a real browser can: PGlite actually opens and
 * answers queries (the shell renders), and writes survive a reload (IndexedDB
 * durability) — the whole point of running the store in the webview.
 */
test('web runs on in-webview PGlite: a page created with no server survives a reload', {tag: ['@datalayer', '@p1']}, async ({page}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.stack ?? e.message));

  await page.goto('/');

  // The shell only paints once the embedded store answers `listPages()` — so a
  // visible New-page control already proves PGlite opened in the browser.
  const newPage = page.getByRole('button', {name: 'New page'}).first();
  await expect(newPage).toBeVisible({timeout: EMBEDDED_FIRST_SCREEN_MS});

  await newPage.click();
  // An empty workspace lands on Home, which itself writes `?page=home` — wait
  // for the param to become the REAL page id the click created.
  await expect
    .poll(() => {
      const param = new URL(page.url()).searchParams.get('page');
      return param && param !== 'home' ? param : null;
    })
    .toBeTruthy();
  const id = new URL(page.url()).searchParams.get('page');
  await expect(page.getByRole('button', {name: 'Page actions'})).toBeVisible();

  // Reload straight to the page: it must come back from IndexedDB, not 404.
  await page.goto(`/?page=${id}`);
  await expect(page.getByRole('button', {name: 'Page actions'})).toBeVisible();

  expect(errors).toEqual([]);
});

/**
 * Several "tabs" as frames of one page. For the library a frame is a tab: it has
 * its own locks, channels and database connection, and removing it ends them all
 * at once. Unlike real tabs, frames also run in the single-process browser.
 */
async function openTabs(page: Page) {
  await page.route('**/tabs', (route) => route.fulfill({contentType: 'text/html', body: '<body style="margin:0;display:flex"></body>'}));
  await page.setViewportSize({width: 1800, height: 900});
  await page.goto('/tabs');
  return {
    async open(name: string): Promise<Frame> {
      await page.evaluate((id) => {
        const frame = document.createElement('iframe');
        frame.id = frame.name = id;
        frame.style.cssText = 'border:0;width:50%;height:100vh';
        document.body.append(frame);
      }, name);
      const tab = page.frame({name})!;
      await tab.goto('/');
      return tab;
    },
    close: (name: string) => page.evaluate((id) => document.getElementById(id)!.remove(), name),
  };
}

const newPageIn = (tab: Frame) => tab.getByRole('button', {name: 'New page'}).first();

async function type(tab: Frame, text: string) {
  // "Saved" can still be there from the change before, so see this one start.
  const started = tab.getByText('Saving…').waitFor();
  await tab.page().keyboard.type(text);
  await started;
  // Right after the owning tab closed, this includes opening the library here.
  await expect(tab.getByText('Saved')).toBeVisible({timeout: EMBEDDED_FIRST_SCREEN_MS});
}

// Two tabs on one browser library: both used to open the IndexedDB database and
// overwrite each other's files, so one tab's pages vanished on the next load.
test('two tabs share the in-browser library, and closing one loses nothing', {tag: ['@datalayer', '@p1']}, async ({page}) => {
  // Three first screens: each tab's, and the one after the reload.
  test.setTimeout(3 * EMBEDDED_FIRST_SCREEN_MS + 30_000);
  const write = async (tab: Frame, text: string) => {
    await newPageIn(tab).click();
    await tab.locator('.obe-text').first().click();
    await type(tab, text);
  };
  const tabs = await openTabs(page);
  const first = await tabs.open('first');
  await expect(newPageIn(first)).toBeVisible({timeout: EMBEDDED_FIRST_SCREEN_MS});
  const second = await tabs.open('second');
  await expect(newPageIn(second)).toBeVisible({timeout: EMBEDDED_FIRST_SCREEN_MS});

  await write(first, 'Written in the first tab');
  const fromFirst = first.url();
  await write(second, 'Written in the second tab');
  // Each tab's sidebar lists the other tab's page without a reload.
  await expect(first.getByRole('treeitem')).toHaveCount(2);
  await expect(second.getByRole('treeitem')).toHaveCount(2);

  // The first tab owns the database. Close it, and the second takes over.
  await tabs.close('first');
  await type(second, ', then alone');
  await expect(second.getByText('Written in the second tab, then alone')).toBeVisible();

  await second.goto(fromFirst);
  await expect(second.getByText('Written in the first tab')).toBeVisible({timeout: EMBEDDED_FIRST_SCREEN_MS});
  await expect(second.getByRole('treeitem')).toHaveCount(2);
});

// The same with two real tabs, which run in separate processes and close the way a
// person closes them. The single-process browser can only hold one page.
test.describe('real tabs', () => {
  test.describe.configure({retries: 0}); // a second try could hide a lost change
  test.skip(process.env.SINGLE_PROCESS === '1', 'needs two pages at once');

  test('reloading and closing the tab that owns the library loses nothing', {tag: ['@datalayer', '@p1']}, async ({page: first, context}) => {
    // Five first screens: two tabs, one reload of the owner, and two pages read back.
    test.setTimeout(5 * EMBEDDED_FIRST_SCREEN_MS + 30_000);
    const firstScreen = {timeout: EMBEDDED_FIRST_SCREEN_MS};
    await first.goto('/');
    await expect(newPageIn(first.mainFrame())).toBeVisible(firstScreen);
    const second = await context.newPage();
    await second.goto('/');
    await expect(newPageIn(second.mainFrame())).toBeVisible(firstScreen);

    // The first tab owns the library and stays in the background meanwhile.
    await second.bringToFront();
    await newPageIn(second.mainFrame()).click();
    await second.locator('.obe-text').first().click();
    await type(second.mainFrame(), 'Written through the first tab');
    const one = second.url();

    // Reload the owner at once: the second tab takes over, and the first joins it.
    await first.reload();
    await expect(first.getByRole('treeitem')).toHaveCount(1, firstScreen);
    await type(second.mainFrame(), ', then as the owner');
    await first.bringToFront();
    await newPageIn(first.mainFrame()).click();
    await first.locator('.obe-text').first().click();
    await type(first.mainFrame(), 'Written through the second tab');
    const two = first.url();
    await expect(second.getByRole('treeitem')).toHaveCount(2);

    // Close the owner straight after "Saved", and go on in the tab that is left.
    await second.close();
    await type(first.mainFrame(), ', then alone');

    await first.goto(one);
    await expect(first.getByText('Written through the first tab, then as the owner')).toBeVisible(firstScreen);
    await expect(first.getByRole('treeitem')).toHaveCount(2);
    await first.goto(two);
    await expect(first.getByText('Written through the second tab, then alone')).toBeVisible(firstScreen);
  });
});

// Two ways to lose changes that were already answered as saved: the tab goes away
// before they reach IndexedDB, or a tab still on a release without the library
// lock opens the same database next to it.
test('a change is stored once it is answered, and an older release has to wait its turn', {tag: ['@datalayer', '@p1']}, async ({page}) => {
  test.setTimeout(2 * EMBEDDED_FIRST_SCREEN_MS + 30_000);
  const tabs = await openTabs(page);
  await expect(newPageIn(await tabs.open('first'))).toBeVisible({timeout: EMBEDDED_FIRST_SCREEN_MS});

  // This page takes the part of a further tab, to act in the very moment of the answer.
  const older = await page.evaluate(async () => {
    const name = 'openbook:idb://openbook';
    const line = new BroadcastChannel(`${name}:test`);
    void navigator.locks.request(`${name}:test`, () => new Promise(() => {}));
    const everyone = new BroadcastChannel(name);
    let serial = 0;
    const call = (method: string, ...args: unknown[]) => new Promise<{id: string; name: string}>((resolve, reject) => {
      const id = ++serial;
      line.addEventListener('message', ({data}) => {
        if (data.id !== id) return;
        if (data.type === 'result') resolve(data.value);
        else reject(new Error(data.error.message));
      });
      line.postMessage({type: 'call', id, method, args});
    });
    const answered = new Promise((resolve) => line.addEventListener('message', resolve, {once: true}));
    everyone.postMessage({type: 'hello', tab: 'test'});
    await answered;
    const host = await call('savePage', {name: 'Host', data: {}});
    const database = await call('createDatabase', {pageId: host.id, name: 'Before', schema: {properties: []}});

    // What PGlite does in an older release: open the database and ask nobody.
    const request = indexedDB.open('/pglite/openbook', 21);
    const opened = new Promise<IDBDatabase>((resolve) => { request.onsuccess = () => resolve(request.result); });
    const early = await Promise.race([opened.then(() => true), new Promise((resolve) => setTimeout(resolve, 1_000, false))]);

    await call('updateDatabase', database.id, {name: 'Renamed'});
    document.getElementById('first')!.remove();
    const connection = await opened;
    const {version} = connection;
    connection.close();
    Object.assign(window, {call, everyone, line, databaseId: database.id});
    return {early, version};
  });
  // The version is what keeps older tabs waiting. It must never really go up.
  expect(older).toEqual({early: false, version: 21});

  await expect(newPageIn(await tabs.open('second'))).toBeVisible({timeout: EMBEDDED_FIRST_SCREEN_MS});
  expect(await page.evaluate(async () => {
    const {call, everyone, line, databaseId} = window as unknown as {
      call(method: string, id: string): Promise<{name: string}>; everyone: BroadcastChannel; line: BroadcastChannel; databaseId: string;
    };
    const answered = new Promise((resolve) => line.addEventListener('message', resolve, {once: true}));
    everyone.postMessage({type: 'hello', tab: 'test'});
    await answered;
    return (await call('getDatabase', databaseId)).name;
  })).toBe('Renamed');
});

// Plain http addresses have neither Web Locks nor `crypto.randomUUID`.
test('without Web Locks one tab works as usual and the next one waits for it', {tag: ['@datalayer', '@p1']}, async ({page}) => {
  test.setTimeout(2 * EMBEDDED_FIRST_SCREEN_MS + 30_000);
  await page.addInitScript(() => {
    Reflect.deleteProperty(Navigator.prototype, 'locks');
    Reflect.deleteProperty(Crypto.prototype, 'randomUUID');
  });
  const tabs = await openTabs(page);
  const first = await tabs.open('first');
  await expect(newPageIn(first)).toBeVisible({timeout: EMBEDDED_FIRST_SCREEN_MS});
  await newPageIn(first).click();
  await expect(first.getByRole('treeitem')).toHaveCount(1);
  await expect(first.locator('[data-library-notice]')).toHaveCount(0);

  const second = await tabs.open('second');
  await expect(second.locator('[data-library-notice]')).toContainText('open in another tab', {timeout: EMBEDDED_FIRST_SCREEN_MS});
  await tabs.close('first');
  await expect(second.getByRole('treeitem')).toHaveCount(1, {timeout: EMBEDDED_FIRST_SCREEN_MS});
});

// Epic 3.5 (OB search): content search must work on the in-webview PGlite build,
// not just the hosted server. Before Epic 3.1, LocalDataClient.aiSearch was a
// stub returning [] — so ⌘K surfaced page titles and database rows but never a
// body-text ("Notes") hit on the pure-web build. This proves the unstub end to
// end through the real palette: a body-only word finds its page and navigates.
test('web (in-webview PGlite): ⌘K content search finds a page by its body text', {tag: ['@datalayer', '@search', '@p1']}, async ({page}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.stack ?? e.message));

  await page.goto('/');
  const newPage = page.getByRole('button', {name: 'New page'}).first();
  await expect(newPage).toBeVisible({timeout: EMBEDDED_FIRST_SCREEN_MS});
  await newPage.click();
  await expect
    .poll(() => {
      const param = new URL(page.url()).searchParams.get('page');
      return param && param !== 'home' ? param : null;
    })
    .toBeTruthy();
  const id = new URL(page.url()).searchParams.get('page')!;
  await expect(page.getByRole('button', {name: 'Page actions'})).toBeVisible();

  // 'marmalade' lives ONLY in the body, never the title — so a hit proves body
  // content search, not the title match that already worked locally.
  await page.locator('.obe-text').first().click();
  await page.keyboard.type('Marmalade orbits the lighthouse every Tuesday.');
  // Wait for the save to flush: it persists the page AND invalidates the
  // in-webview search index (LocalDataClient.broadcastList → searchIndex).
  await expect(page.getByText('Saved')).toBeVisible();

  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder(/Search pages or run a command/).fill('marmalade');
  const snippet = page.locator('[data-search-snippet]').first();
  await expect(snippet).toBeVisible();
  await expect(snippet).toContainText(/marmalade/i);

  // The hit deep-links back to the page its text came from.
  await snippet.click();
  await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe(id);

  expect(errors).toEqual([]);
});

// P0-4 (sharing audit 2026-07-03): on the in-browser store nothing outside this
// browser can reach the workspace, so the sharing surfaces must say so instead
// of presenting a fully-wired-looking UI that is 100% inert. Only this spec
// exercises that path — every fixtures-based spec points the app at a real
// (reachable) server, where these disclosures must NOT appear (pinned by the
// browserLocalSharing unit tests).
test('web sharing surfaces disclose the in-browser workspace honestly', {tag: ['@sharing', '@p1']}, async ({page}) => {
  await page.goto('/');
  await page.getByRole('button', {name: 'New page'}).first().click();
  await expect
    .poll(() => {
      const param = new URL(page.url()).searchParams.get('page');
      return param && param !== 'home' ? param : null;
    })
    .toBeTruthy();

  // Share dialog: the browser-local disclosure replaces the unclaimed-instance
  // one, and the copy-link hint admits the link opens the recipient's OWN
  // library. The controls stay functional (who can open it + adding people).
  await page.getByRole('button', {name: 'Share', exact: true}).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/Only this browser can reach this library/)).toBeVisible();
  await expect(dialog.getByText(/for anyone else it opens their own library/)).toBeVisible();
  await expect(dialog.getByText(/These settings take effect once this library has an owner/)).toHaveCount(0);
  await expect(dialog.getByRole('radiogroup', {name: 'Who can open this page?'})).toBeVisible();
  await page.keyboard.press('Escape');

  // Sharing & publishing settings: no "publish it to the web" promise — a
  // desktop-app pointer instead, with the (real) guest gate still present.
  // Opened through the UI: a `?settings=…` goto races the first-run `?page=`
  // rewrite on a fresh local store, which drops the param and closes the panel.
  await page.getByRole('button', {name: 'Settings'}).first().click();
  await page.getByRole('button', {name: 'Sharing & publishing'}).click();
  await expect(page.getByText('Publish to the web')).toBeVisible();
  await expect(page.getByText(/isn’t hosted anywhere/)).toBeVisible();
  await expect(page.getByText('Guests & access')).toBeVisible();

  // Members: the roster (now a section of the same Sharing tab, SHR-5) stays
  // usable but says invitees can't reach it yet.
  await expect(page.getByRole('heading', {name: 'Members', exact: true})).toBeVisible();
  await expect(page.getByText(/people you add here can’t open it yet/)).toBeVisible();
  await expect(page.getByLabel('Invite a member')).toBeVisible();
});
