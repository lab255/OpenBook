import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {emptyPageSnapshot, type Principal, type RowLinksInput} from '@book.dev/sdk';
import {lockAccessTree} from './accessTree';
import type {Db} from './db';
import {externalPgUrl, provisionPostgres, type ProvisionedPostgresDb} from './ledgerFixtureSeed';
import {PageStore} from './store';
import {waitsForTurn} from './testUtils/moveCycle';

const url = externalPgUrl();
const owner: Principal = {kind: 'user', name: 'owner', subject: 'https://account.book.pub#owner', issuer: 'https://account.book.pub', verifiedVia: 'jws'};
const agent: Principal = {...owner, name: 'agent', verifiedVia: 'pat'};
const guest: Principal = {...owner, name: 'person', subject: 'https://account.book.pub#person'};

async function until(done: () => Promise<boolean>, what: string) {
  const deadline = Date.now() + 5_000;
  while (!await done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

it('two links at once need PostgreSQL in CI', () => {
  if (process.env.OPENBOOK_REQUIRE_CONCURRENCY_PG === '1') expect(url).not.toBeNull();
});

describe.skipIf(!url)('two links at once', () => {
  let f: ProvisionedPostgresDb;
  let store: PageStore;
  let table: string;
  let a: string;
  let b: string;
  let peers: Array<{db: Db; pid: number; begins: () => number}>;
  beforeEach(async () => {
    f = await provisionPostgres(url!);
    store = new PageStore(f.db);
    await store.updateInstanceConfig({ownerSubject: owner.subject, trustedIssuers: [{issuer: owner.issuer!, jwks: {keys: []}}], agentEdits: 'direct'});
    const page = await store.upsertPage({name: 'Tasks', data: emptyPageSnapshot()});
    table = (await store.createDatabase({pageId: page.id, schema: {views: [], properties: [
      {id: 'before', name: 'Before', type: 'dependency', syncedPropertyId: 'after'},
      {id: 'after', name: 'After', type: 'dependency', syncedPropertyId: 'before'},
    ]}})).id;
    [a, b] = [(await store.createRow(table, {name: 'a'})).id, (await store.createRow(table, {name: 'b'})).id];
    peers = await Promise.all((await f.participants(2)).map(async (db) => {
      let begins = 0;
      const counted: Db = {query: db.query.bind(db), close: db.close.bind(db), begin: (fn, options) => { begins++; return db.begin(fn, options); }};
      return {db: counted, pid: (await db.query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0]!.pid, begins: () => begins};
    }));
  });
  afterEach(() => f?.destroy());

  const link = (peer: number, row: string, input: RowLinksInput, by: Principal) => new PageStore(peers[peer]!.db).linkRows(table, row, input, by);
  const held = async (id: string) => (await store.getPage(id))!.properties;
  /** Runs `first` in a transaction that stays open until both links wait for their turn. */
  const behind = async <T>(first: (tx: Db) => Promise<unknown>, links: Array<() => Promise<T>>) => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    let ready!: () => void;
    const started = new Promise<void>((resolve) => { ready = resolve; });
    const turn = f.db.begin(async (tx) => {
      await lockAccessTree(tx);
      await first(tx);
      ready();
      await finished;
    });
    await started;
    const [watch] = await f.participants(1);
    const running = links.map((run) => run());
    const settled = Promise.allSettled(running);
    try {
      for (let i = 0; i < links.length; i++) await until(() => waitsForTurn(watch!, peers[i]!.pid), `link ${i} to wait for its turn`);
      // Neither holds a row while it waits.
      expect(await watch!.begin((tx) => tx.query('SELECT id FROM pages WHERE id = ANY($1::uuid[]) FOR UPDATE SKIP LOCKED', [[a, b]]))).toHaveLength(2);
    } finally {
      finish();
      await turn;
      await settled;
    }
    return settled;
  };

  for (const [says, one, two] of [['two people', owner, owner], ['a person and an agent', owner, agent], ['two agents', agent, agent]] as const) {
    it(`crosswise don't hold each other up, and all four ends are saved: ${says}`, async () => {
      const done = await behind(async () => undefined, [
        () => link(0, a, {propertyId: 'before', add: [b]}, one),
        () => link(1, b, {propertyId: 'before', add: [a]}, two),
      ]);
      expect(done.map(({status}) => status)).toEqual(['fulfilled', 'fulfilled']);
      expect(await held(a)).toEqual({before: [b], after: [b]});
      expect(await held(b)).toEqual({before: [a], after: [a]});
      // Nobody was ended by PostgreSQL to start again.
      expect(peers.map(({begins}) => begins())).toEqual([1, 1]);
    });
  }

  it('to the same row keep each other', async () => {
    const c = (await store.createRow(table, {name: 'c'})).id;
    const done = await behind(async () => undefined, [
      () => link(0, a, {propertyId: 'before', add: [c]}, owner),
      () => link(1, b, {propertyId: 'before', add: [c]}, owner),
    ]);
    expect(done.map(({status}) => status)).toEqual(['fulfilled', 'fulfilled']);
    expect(((await held(c)).after as string[]).sort()).toEqual([a, b].sort());
  });

  it('go by the rights there are when their turn comes', async () => {
    for (const id of [a, b]) {
      await store.setPageVisibility(id, 'restricted');
      await store.setPageAcl(id, {subject: guest.subject, level: 'write'});
    }
    const [done] = await behind(
      (tx) => tx.query('UPDATE page_acl SET level = \'read\' WHERE page_id = $1 AND subject = $2', [b, guest.subject]),
      [() => link(0, a, {propertyId: 'before', add: [b]}, guest)],
    );
    expect(done).toMatchObject({status: 'rejected', reason: {code: 'rows-refused', rows: 1}});
    expect([await held(a), await held(b)]).toEqual([{}, {}]);
  });

  it('and an edit of the row at the other end both stay', async () => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    let ready!: () => void;
    const started = new Promise<void>((resolve) => { ready = resolve; });
    const edit = peers[1]!.db.begin(async (tx) => {
      await tx.query('UPDATE pages SET properties = \'{"note": "new"}\'::jsonb WHERE id = $1', [b]);
      ready();
      await finished;
    });
    await started;
    const linking = link(0, a, {propertyId: 'before', add: [b]}, owner);
    try {
      await until(async () => (await f.db.query<{waits: boolean}>('SELECT cardinality(pg_blocking_pids($1)) > 0 AS waits', [peers[0]!.pid]))[0]!.waits, 'the link to wait for the edit');
    } finally {
      finish();
      await Promise.allSettled([edit, linking]);
    }
    await linking;
    expect(await held(b)).toEqual({note: 'new', after: [a]});
  });
});
