import {test, expect, takeSnapshot, openInfoTip} from './fixtures';
import {newPage, SERVER} from './seed';

// The per-page Share dialog (OB-203): open it from the page-actions cluster, set
// the page's audience-scope visibility, and grant a person view access by email
// — all driving the OB-191 per-page API (`setPageVisibility` / `sharePage`).
//
// The worker's data server is a fresh, unclaimed instance with the default
// `guestAccess: 'write'`, so the (anonymous) browser counts as a manager and the
// Share control is shown — exactly the local-first / self-host default.

async function openShare(page: import('@playwright/test').Page, pageId: string): Promise<void> {
  await page.goto(`/?page=${pageId}`);
  const shareBtn = page.getByRole('button', {name: 'Share', exact: true});
  await expect(shareBtn).toBeVisible();
  await shareBtn.click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

test('share: set the page scope and grant a person view access', {tag: ['@sharing', '@visual']}, async ({page, request}, testInfo) => {
  const id = await newPage(request, `Share E2E ${testInfo.workerIndex}`);

  await openShare(page, id);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', {name: /^Share “/})).toBeVisible();

  // The worker instance is unclaimed, so the dialog honestly discloses that these
  // saved but unenforced until the library is claimed (OB-203 pre-claim notice).
  await expect(dialog.getByText(/These settings take effect once this library has an owner\. Until then, what people can do depends on the library’s default\./)).toBeVisible();
  await expect(dialog.getByText('Library default now: anyone who can reach it can edit.')).toBeVisible();
  await takeSnapshot(page, testInfo); // visual: the open Share dialog

  // 1. Set the page's visibility scope → persisted via setPageVisibility.
  await dialog.getByRole('radio', {name: /^Only people I add/}).click();
  await expect(dialog.getByRole('radio', {name: /^Only people I add/})).toBeChecked();
  await expect
    .poll(async () => (await (await request.get(`${SERVER}/api/pages/${id}/visibility`)).json()).visibility)
    .toBe('restricted');

  // 2. Add a person as can-view → persisted via sharePage, then listed.
  await dialog.getByLabel('Add people').fill('alice@example.com');
  await dialog.getByRole('button', {name: 'Add', exact: true}).click();

  const grant = dialog.getByRole('listitem').filter({hasText: 'alice@example.com'});
  await expect(grant).toBeVisible();
  await expect(grant.getByRole('combobox', {name: 'What alice@example.com can do'})).toHaveText('Can view');
  await expect(dialog.getByText('OpenBook doesn’t send email.')).toBeVisible();
  await expect
    .poll(async () => (await (await request.get(`${SERVER}/api/pages/${id}/acl`)).json()).length)
    .toBe(1);

  // 3. Remove the grant → it disappears and the ACL empties.
  await grant.getByRole('button', {name: 'Remove alice@example.com'}).click();
  await expect(dialog.getByText('alice@example.com')).toHaveCount(0);
  await expect
    .poll(async () => (await (await request.get(`${SERVER}/api/pages/${id}/acl`)).json()).length)
    .toBe(0);
});

// Every choice takes effect at once, so the arrow keys only move between them. A page that
// is open to anybody signed in keeps that, and it is offered nowhere else.
test('share: the choices work with the keyboard, and an older one stays until another is chosen', {tag: ['@sharing']}, async ({page, request}, testInfo) => {
  const id = await newPage(request, `Share Scope E2E ${testInfo.workerIndex}`);
  const stored = async () => (await (await request.get(`${SERVER}/api/pages/${id}/visibility`)).json()).visibility;
  await openShare(page, id);
  const dialog = page.getByRole('dialog');
  const choice = (name: RegExp) => dialog.getByRole('radio', {name});

  await expect(choice(/^Anyone signed in/)).toHaveCount(0);
  await choice(/^Members of this library/).focus();
  await page.keyboard.press('ArrowDown');
  await expect(choice(/^Anyone with the link/)).toBeFocused();
  await expect(choice(/^Members of this library/)).toBeChecked();
  await page.keyboard.press('Space');
  await expect(choice(/^Anyone with the link/)).toBeChecked();
  await expect.poll(stored).toBe('public');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await request.put(`${SERVER}/api/pages/${id}/visibility`, {data: {visibility: 'authenticated'}});
  await page.getByRole('button', {name: 'Share', exact: true}).click();
  await expect(choice(/^Anyone signed in/)).toBeChecked();
  await choice(/^Only people I add/).click();
  await expect(choice(/^Only people I add/)).toBeChecked();
  await expect(choice(/^Anyone signed in/)).toHaveCount(0);
  await expect.poll(stored).toBe('restricted');
});

test('share: stop sharing says what ends, and ends it all', {tag: ['@sharing', '@visual']}, async ({ownerPage: page, ownerRequest}, testInfo) => {
  const id = await newPage(ownerRequest, `Stop sharing E2E ${testInfo.workerIndex}`);
  await openShare(page, id);
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', {name: /^Anyone with the link/}).click();
  await dialog.getByLabel('Add people').fill('alice@example.com');
  await dialog.getByRole('button', {name: 'Add', exact: true}).click();
  await expect(dialog.getByText('alice@example.com', {exact: true})).toBeVisible();

  await dialog.getByRole('button', {name: 'Stop sharing'}).click();
  await expect(dialog.getByRole('button', {name: 'Cancel'})).toBeFocused();
  await expect(dialog.getByRole('list', {name: 'This ends:'}).getByRole('listitem')).toHaveCount(2);
  await takeSnapshot(page, testInfo);
  await dialog.getByRole('button', {name: 'Stop sharing'}).click();
  await expect(dialog.getByRole('radio', {name: /^Members of this library/})).toBeChecked();
  await expect(dialog.getByRole('button', {name: 'Stop sharing'})).toHaveCount(0);
  expect((await (await ownerRequest.get(`${SERVER}/api/pages/${id}/visibility`)).json()).visibility).toBe('inherit');
  expect(await (await ownerRequest.get(`${SERVER}/api/pages/${id}/acl`)).json()).toEqual([]);
});

// UP-3 manager-verified visual: do not run locally with Chromium for this task;
// the manager gate exercises both light/dark snapshots in its browser matrix.
test('share: hide a reachable page and retain its owner sidebar badge', {tag: ['@sharing', '@visual', '@manager-verified']}, async ({ownerPage: page, ownerRequest, request}, testInfo) => {
  const name = `Hidden page E2E ${testInfo.workerIndex}`;
  const id = await newPage(ownerRequest, name);
  await openShare(page, id);

  const dialog = page.getByRole('dialog');
  const hidden = dialog.getByRole('switch', {name: 'Hide from navigation and search'});
  await expect(hidden).toBeEnabled();
  await hidden.click();
  await expect(hidden).toBeChecked();
  await openInfoTip(page, hidden.locator('..').getByRole('button', {name: 'More info'}), /access still follows the library default/);
  await expect
    .poll(async () => (await (await ownerRequest.get(`${SERVER}/api/pages/${id}/visibility`)).json()).listed)
    .toBe(false);
  // UP-2 deliberately removes the page from this fixture's blanket-readable
  // guest enumeration, while the owner enumeration retains both the row and the
  // `listed:false` metadata that drives the sidebar badge.
  await expect
    .poll(async () => ((await (await request.get(`${SERVER}/api/pages`)).json()) as Array<{id: string}>).some((p) => p.id === id))
    .toBe(false);
  await expect
    .poll(async () => {
      const pages = (await (await ownerRequest.get(`${SERVER}/api/pages`)).json()) as Array<{id: string; listed?: boolean}>;
      return pages.find((p) => p.id === id)?.listed;
    })
    .toBe(false);
  await takeSnapshot(page, testInfo);

  // The portaled tooltip is the top DismissableLayer, so hide it before Escape closes the dialog.
  await page.mouse.move(0, 0, {steps: 5});
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.keyboard.press('Escape');
  const row = page.getByRole('treeitem').filter({hasText: name});
  const badge = row.locator('[data-hidden-page-badge]');
  await expect(badge).toBeVisible();
  await expect(badge).toHaveAttribute('aria-label', 'Hidden from navigation and search');
  await takeSnapshot(page, testInfo);
});
