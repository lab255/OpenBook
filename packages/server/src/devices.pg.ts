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
});
