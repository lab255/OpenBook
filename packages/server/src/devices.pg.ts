import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {emptyPageSnapshot} from '@book.dev/sdk';
import type {Db} from './dbCore';
import {externalPgUrl, provisionPostgres, type ProvisionedPostgresDb} from './ledgerFixtureSeed';
import {PageStore} from './store';
import {DOOR, keyOf} from './testUtils/deviceFixture';

const ISSUER = 'https://account.book.pub';
const [OWNER, BEN] = [`${ISSUER}#owner`, `${ISSUER}#ben`];
const url = externalPgUrl();

describe.skipIf(url === null)('devices on PostgreSQL', () => {
  let fixture: ProvisionedPostgresDb;
  let store: PageStore;
  let page: string;
  let others: Db[];
  beforeEach(async () => {
    fixture = await provisionPostgres(url!, 'ob_cwd11_');
    others = await fixture.participants(2);
    store = new PageStore(fixture.db);
    await store.updateInstanceConfig({ownerSubject: OWNER, trustedIssuers: [{issuer: ISSUER, jwks: {keys: []}}]});
    await store.devices.setOwnerHere(OWNER);
    page = (await store.upsertPage({data: emptyPageSnapshot()})).id;
    await store.setPageAcl(page, {subject: BEN, level: 'read'});
  });
  afterEach(async () => { await fixture?.destroy(); });
  const ben = {key: keyOf(1), door: DOOR, name: 'x', for: {person: BEN}};
  const standing = async () => (await store.devices.byKey(ben.key, DOOR))?.refused;
  const unshare = 'DELETE FROM page_acl WHERE subject = $1';

  test('end for good when the last two things that gave access go at the same time', async () => {
    await store.addMember({subject: BEN, role: 'viewer', status: 'active'});
    await store.devices.add(ben);
    // Each has taken its part away before the other is done.
    let arrived = 0;
    let both!: () => void;
    const met = new Promise<void>((resolve) => { both = resolve; });
    await Promise.all(['DELETE FROM members WHERE subject = $1', unshare].map((sql, n) => others[n].begin(async (tx) => {
      await tx.query(sql, [BEN]);
      if (++arrived === 2) both();
      await met;
    })));
    expect(await standing()).toBe('device-person-gone');
    await store.setPageAcl(page, {subject: BEN, level: 'read'});
    expect(await standing()).toBe('device-person-gone');
  });

  test('aren\'t let in for somebody whose access is going at that moment', async () => {
    let gone!: () => void;
    const removed = new Promise<void>((resolve) => { gone = resolve; });
    const adding = removed.then(() => new PageStore(others[1]).devices.add(ben)).then(() => 'let in', () => 'refused');
    await others[0].begin(async (tx) => {
      await tx.query(unshare, [BEN]);
      gone();
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(await adding).toBe('refused');
  });

  const soon = () => new Promise((resolve) => setTimeout(resolve, 200));
  const nameNow = async () => (await store.getPage(page))?.name;

  test('store nothing once removed, also when the change was already waiting for its page', async () => {
    const {id} = await store.devices.add(ben);
    const {principal} = (await store.devices.byKey(ben.key, DOOR))!;
    const before = await nameNow();
    let saving!: Promise<string>;
    await others[0].begin(async (tx) => {
      await tx.query('SELECT 1 FROM pages WHERE id = $1 FOR UPDATE', [page]);
      saving = new PageStore(others[1]).as(principal).upsertPage({id: page, name: 'late', data: emptyPageSnapshot()}).then(() => 'stored', (error: {status?: number}) => `refused ${error.status}`);
      await soon();
      // Removing waits for no change that has yet to get its page.
      expect(await store.devices.remove(id, DOOR)).toBe(true);
    });
    expect(await saving).toBe('refused 401');
    expect(await nameNow()).toBe(before);
  });

  test.each([
    ['signed out', () => store.devices.setOwnerHere(null)],
    ['changed', () => store.repairOwnership(`${ISSUER}#next`)],
  ])('store nothing once the owner %s, also when the change was already waiting for its page', async (_what, end) => {
    await store.devices.add(ben);
    const {principal} = (await store.devices.byKey(ben.key, DOOR))!;
    const before = await nameNow();
    let saving!: Promise<string>;
    await others[0].begin(async (tx) => {
      await tx.query('SELECT 1 FROM pages WHERE id = $1 FOR UPDATE', [page]);
      saving = new PageStore(others[1]).as(principal).upsertPage({id: page, name: 'late', data: emptyPageSnapshot()}).then(() => 'stored', (error: {status?: number}) => `refused ${error.status}`);
      await soon();
      await end();
    });
    expect(await saving).toBe('refused 401');
    expect(await nameNow()).toBe(before);
  });

  test('let the owner sign out only after a change that was about to be stored', async () => {
    await store.devices.add(ben);
    const {principal} = (await store.devices.byKey(ben.key, DOOR))!;
    let out = false;
    let leaving!: Promise<void>;
    await others[0].begin(async (tx) => {
      await new PageStore(tx).devices.hold(tx, principal);
      leaving = store.devices.setOwnerHere(null).then(() => { out = true; });
      await soon();
      expect(out).toBe(false);
    });
    await leaving;
    expect(await standing()).toBe('device-owner-signed-out');
  });

  test('wait for who is signed in before they hold what letting a computer in needs next', async () => {
    await store.devices.add({...ben, for: {me: true}});
    const {principal} = (await store.devices.byKey(ben.key, DOOR))!;
    let adding!: Promise<unknown>;
    await others[0].begin(async (tx) => {
      await tx.query('SELECT 1 FROM settings WHERE key = \'devicesOwner\' FOR UPDATE');
      // A page with its own access looks at who may add one, and holds that, before it is made.
      adding = new PageStore(others[1]).as(principal).upsertPage({parentId: page, ownAccess: true, data: emptyPageSnapshot()}, principal);
      adding.catch(() => undefined);
      await soon();
      for (const [table, where] of [['settings', 'key = \'instance\''], ['devices', 'true']]) await tx.query(`SELECT 1 FROM ${table} WHERE ${where} FOR UPDATE NOWAIT`);
    });
    expect(await adding).toMatchObject({parentId: page});
  });

  test('are removed only after a change that was about to be stored', async () => {
    const {id} = await store.devices.add(ben);
    const {principal} = (await store.devices.byKey(ben.key, DOOR))!;
    let removed = false;
    let removing!: Promise<void>;
    await others[0].begin(async (tx) => {
      await new PageStore(tx).devices.hold(tx, principal);
      removing = store.devices.remove(id, DOOR).then(() => { removed = true; });
      await soon();
      expect(removed).toBe(false);
    });
    await removing;
    expect(await standing()).toBe('device-removed');
  });

  /** Another change that has `first`, and wants `then` once the one at hand has it. This one
   *  finds the circle, so PostgreSQL stops it and not the other. */
  const inACircle = async <T>(first: string, then: string, args: string[], run: () => Promise<T>): Promise<T> => {
    let running!: Promise<T>;
    await others[0].begin(async (tx) => {
      await tx.query('SET LOCAL deadlock_timeout = \'20s\'');
      await tx.query(first, [args[0]]);
      running = run();
      running.catch(() => undefined);
      await soon();
      await tx.query(then, args.slice(1));
    });
    return running;
  };

  test('are removed also when another change stands in the way', async () => {
    const {id} = await store.devices.add({...ben, for: {new: 'Ann'}});
    await store.setPageAcl(page, {subject: `device:${id}`, level: 'read'});
    expect(await inACircle('SELECT 1 FROM page_acl WHERE subject = $1 FOR UPDATE', 'SELECT 1 FROM devices WHERE id::text = $1 FOR UPDATE', [`device:${id}`, id], () => store.devices.remove(id, DOOR))).toBe(true);
    expect(await standing()).toBe('device-removed');
  });

  test('are let in also when another change stands in the way', async () => {
    await inACircle('SELECT 1 FROM page_acl WHERE subject = $1 FOR UPDATE', 'SELECT 1 FROM settings WHERE key = \'instance\' FOR UPDATE', [BEN], () => store.devices.add(ben));
    expect(await standing()).toBeNull();
  });
});
