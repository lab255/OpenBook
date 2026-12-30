import {test, expect, takeSnapshot, chooseValue} from './fixtures';
import {SERVER} from './seed';

// The library's members, under "People" in Settings → Access: add someone by
// email, and change their role — all driving the OB-191 roster API
// (`listMembers` / `inviteMember` / `updateMember`).
//
// Roster mutations fail closed on an unclaimed instance, so this spec drives the
// browser and its API assertions through the desktop host's local-owner transport.
// The worker remains fresh/unclaimed; no fake account claim is needed.

async function openPeople(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', {name: 'Settings'}).first().click();
  await page.getByRole('button', {name: 'Access', exact: true}).click();
  await expect(page.getByRole('region', {name: 'People', exact: true})).toBeVisible();
}

test('members: list, invite by email, and change a role', {tag: ['@sharing', '@visual']}, async ({ownerPage: page, ownerRequest}, testInfo) => {
  await openPeople(page);

  // A fresh instance has no members, only a way to add one.
  await expect(page.getByRole('button', {name: 'Add a member'})).toBeVisible();
  await takeSnapshot(page, testInfo); // visual: Settings → Access

  // 1. Add a person by email → persisted via inviteMember, then listed as an
  //    invited viewer (email personas default to `invited`).
  const email = `rae-${testInfo.workerIndex}@example.com`;
  await page.getByRole('button', {name: 'Add a member'}).click();
  await page.getByRole('textbox', {name: 'Add a member'}).fill(email);
  await page.getByRole('button', {name: 'Add', exact: true}).click();
  await expect(page.getByText('OpenBook doesn’t send email.')).toBeVisible();

  const row = page.getByRole('listitem').filter({hasText: email});
  await expect(row).toBeVisible();
  await expect(row.getByText(/Invited, hasn’t opened it yet/)).toBeVisible();
  await expect
    .poll(async () => (await (await ownerRequest.get(`${SERVER}/api/members`)).json()).length)
    .toBe(1);

  // 2. Change the member's role viewer → admin via the row's role picker →
  //    persisted via updateMember.
  await chooseValue(page, row.getByRole('combobox'), 'admin');
  await expect
    .poll(async () => (await (await ownerRequest.get(`${SERVER}/api/members`)).json())[0].role)
    .toBe('admin');
});
