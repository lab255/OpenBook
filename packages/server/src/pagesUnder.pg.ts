/**
 * Sharing pages with those under them, with the driver for PostgreSQL: what it sends for a list
 * of values isn't what the embedded database gets. The rules are in pagesUnder.test.ts. Without
 * a server, the driver talks to the embedded database. That is one connection, so the cases
 * for two people at once need a server.
 */
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {emptyPageSnapshot, guestPrincipal, type PageVisibility, type Principal, type RowInput} from '@book.dev/sdk';
import {ACCESS_TREE_LOCK, applyPatches, idsWithin, lockAccessTree, readAccessNodes} from './accessTree';
import type {Db} from './dbCore';
import {externalPgUrl, provisionPostgres} from './ledgerFixtureSeed';
import {PageStore} from './store';
import {createBarrier, withQueryBarrier} from './testUtils/concurrency';
import {waitsForTurn} from './testUtils/moveCycle';
import {socketPostgres} from './testUtils/socketPostgres';

const issuer = 'https://account.book.pub';
const user = (name: string): Principal => ({kind: 'user', subject: `${issuer}#${name}`, issuer, name, verifiedVia: 'jws'});
const owner = user('owner');

const url = externalPgUrl();
let f: {db: Db; destroy: () => Promise<void>};
/** Connections of their own. */
let connections: (count: number) => Promise<Db[]>;
let store: PageStore;
beforeAll(async () => {
  if (url) {
    const server = await provisionPostgres(url, 'ob_cwd11_');
    f = server;
    connections = (count) => server.participants(count);
  } else {
    f = await socketPostgres();
    connections = async () => [f.db];
  }
  store = new PageStore(f.db);
  await store.migrate();
  await store.updateInstanceConfig({trustedIssuers: [{issuer, jwks: {keys: []}}], ownerSubject: owner.subject, emailAuthority: issuer});
}, 60_000);
afterAll(() => f.destroy());

const page = async (name: string, parentId: string | null = null, visibility?: PageVisibility): Promise<string> => {
  const {id} = await store.upsertPage({name, data: emptyPageSnapshot(), ...(parentId ? {parentId} : {})});
  if (visibility) await store.setPageVisibility(id, visibility);
  return id;
};
const share = (id: string, name: string) => store.setPageAcl(id, {subject: user(name).subject, level: 'read', under: true}, owner);
const opens = async (id: string, name = 'ann') => (await store.decidePageAccess(user(name), id)).decision.canRead;
const stored = async (id: string) => (await f.db.query<{visibility: string; visibility_under: string | null; own_access: boolean}>(
  'SELECT visibility, visibility_under, own_access FROM pages WHERE id = $1', [id]))[0];
const KEPT = {visibility: 'inherit', visibility_under: null, own_access: true};

it('keeps the pages under one as they were when it is opened alone', async () => {
  const top = await page('Section');
  const inner = await page('Pay', top, 'restricted');
  const deep = await page('Salaries', inner);
  await share(top, 'ann');
  await store.setPageVisibility(inner, 'inherit', {by: owner});
  expect([await opens(inner), await opens(deep)]).toEqual([true, false]);
  expect(await stored(deep)).toEqual(KEPT);
});

it('stores each of several pages with its own values, also empty ones', async () => {
  const [one, two, three] = [await page('One'), await page('Two'), await page('Three')];
  for (const order of [[one, two, three], [three, two, one]]) {
    const nodes = await readAccessNodes(f.db, order);
    const wanted = new Map([
      [one, {visibility: 'inherit', visibilityUnder: null, ownAccess: false}], [two, {visibility: 'members', visibilityUnder: 'restricted', ownAccess: true}],
      [three, {visibility: 'inherit', visibilityUnder: 'public', ownAccess: true}],
    ] as const);
    await applyPatches(f.db, nodes, new Map(order.map((id) => [id, wanted.get(id)!])));
    for (const [id, {visibility, visibilityUnder, ownAccess}] of wanted) expect(await stored(id)).toEqual({visibility, visibility_under: visibilityUnder, own_access: ownAccess});
  }
});

it('reads nothing for no pages', async () => {
  expect([(await readAccessNodes(f.db, [])).size, await idsWithin(f.db, [])]).toEqual([0, []]);
});

it('moves a page under a shared one without opening it', async () => {
  const top = await page('Handbook');
  await share(top, 'ann');
  const diary = await page('Diary');
  const inside = await page('Monday', diary);
  expect(await store.movePage(diary, top, [diary], owner)).toBeTruthy();
  expect(await stored(diary)).toEqual(KEPT);
  expect([await opens(diary), await opens(inside)]).toEqual([false, false]);
  await store.movePage(diary, null, [diary], owner);
  expect(await stored(diary)).toEqual({...KEPT, own_access: false});
});

it('opens no page by importing it under a shared one, and brings a backup back as it was', async () => {
  const top = await page('Projects');
  const plan = await page('Plan', top);
  const {pages, databases} = await store.exportAll();
  await store.movePage(plan, null, [plan], owner);
  await share(top, 'bo');
  await store.importBundle({mode: 'overwrite', pages, databases});
  expect((await store.getPage(plan))?.parentId).toBe(top);
  expect(await opens(plan, 'bo')).toBe(false);
  expect(await stored(plan)).toEqual(KEPT);

  const backup = await store.exportAll();
  await store.setPageVisibility(plan, {ownAccess: false}, {by: owner});
  expect(await opens(plan, 'bo')).toBe(true);
  await store.importBundle({...backup, mode: 'overwrite'});
  expect(await stored(plan)).toEqual(KEPT);
  expect([await opens(plan, 'bo'), await opens(top, 'bo')]).toEqual([false, true]);
});

it('opens no page in the trash, nor when it is put back', async () => {
  const top = await page('Recipes');
  const [gone, live] = [await page('Old', top), await page('New', top)];
  await store.deletePage(gone, owner);
  await share(top, 'cy');
  expect(await stored(gone)).toEqual(KEPT);
  expect((await store.restorePage(gone, owner))).toBeTruthy();
  expect([await opens(gone, 'cy'), await opens(live, 'cy')]).toEqual([false, true]);
});

it('sees what others committed, whatever the server does by default', async () => {
  const [db] = await connections(1);
  const seen: string[] = [];
  const looking: Db = {
    query: db.query.bind(db), close: db.close.bind(db),
    begin: (fn, options) => db.begin(async (tx) => {
      seen.push((await tx.query<{level: string}>('SELECT current_setting(\'transaction_isolation\') AS level'))[0].level);
      return fn(tx);
    }, options),
  };
  const id = await page('Plain');
  await db.query('SET default_transaction_isolation TO \'repeatable read\'');
  try {
    await new PageStore(looking).setPageVisibility(id, 'members', {by: owner});
    await db.begin(async (tx) => {
      seen.push((await tx.query<{level: string}>('SELECT current_setting(\'transaction_isolation\') AS level'))[0].level);
    });
  } finally {
    await db.query('RESET default_transaction_isolation');
  }
  expect(seen).toEqual(['read committed', 'repeatable read']);
});

type Tree = Record<string, string>;
type Act = (store: PageStore, tree: Tree) => Promise<unknown>;
const LOCK = 'pg_advisory_xact_lock';

interface Case {
  says: string;
  tree: () => Promise<Tree>;
  acts: [Act, Act];
  /** Pages that Ann can't open, whoever comes first. */
  closed?: string[];
  /** Where each of the two is held while the other one runs. */
  held?: [string, string];
  /** Whether the second has to wait for the first. */
  waits: boolean;
}

const section = async (setting: PageVisibility): Promise<Tree> => {
  const Section = await page('Section', null, 'restricted');
  const Pay = await page('Pay', Section, setting);
  return {Section, Pay, Salaries: await page('Salaries', Pay), Other: await page('Other', Section)};
};
const setTo = (name: string, update: Parameters<PageStore['setPageVisibility']>[1]): Act => (one, tree) => one.setPageVisibility(tree[name], update, {by: owner});
const shareSection: Act = (one, tree) => one.setPageAcl(tree.Section, {subject: user('ann').subject, level: 'read', under: true}, owner);
const openSection = setTo('Section', {visibility: 'public', under: true});

const CASES: Case[] = [
  ...([['shared with a person', shareSection], ['opened to everybody', openSection]] as const).flatMap(([how, above]): Case[] => [
    {says: `a section ${how} while a page in it is closed`, tree: () => section('inherit'), acts: [above, setTo('Pay', 'restricted')], closed: ['Pay'], waits: true},
    {says: `a section ${how} while a page in it is kept separate`, tree: () => section('inherit'), acts: [above, setTo('Pay', {ownAccess: true})], waits: true},
    {says: `a section ${how} while a closed page in it is opened alone`, tree: () => section('restricted'), acts: [above, setTo('Pay', 'inherit')], waits: true},
    {
      says: `a section ${how} while a page is moved into it`, waits: true,
      tree: async () => ({...await section('restricted'), Diary: await page('Diary', null, 'restricted'), Notes: await page('Notes')}),
      acts: [above, async (one, tree) => {
        await one.movePage(tree.Notes, tree.Section, [tree.Notes], owner);
      }],
      closed: ['Pay', 'Diary'],
    },
    {
      says: `a section ${how} while a row is added to an open table in it`, waits: false,
      tree: async () => {
        const Section = await page('Section', null, 'restricted');
        const Table = await page('Table', Section, 'public');
        const {id} = await store.createDatabase({pageId: Table, name: 'Table', schema: {properties: [], views: []}});
        return {Section, Table, Row: (await store.createRow(id, {name: 'Row'})).id};
      },
      acts: [above, async (one, tree) => {
        const table = await one.getDatabaseByPage(tree.Table);
        tree.Added = (await one.createRow(table!.id, {name: 'Added'}, owner)).id;
      }],
      held: ['UPDATE pages SET visibility|INSERT INTO page_acl', 'INSERT INTO pages'],
    },
    {
      says: `a section ${how} while a row that has to stay closed is added to a table in it`, waits: true,
      tree: async () => {
        const Section = await page('Section', null, 'restricted');
        const Table = await page('Table', Section);
        await store.createDatabase({pageId: Table, name: 'Table', schema: {properties: [], views: []}});
        return {Section, Table};
      },
      acts: [above, async (one, tree) => {
        const table = await one.getDatabaseByPage(tree.Table);
        tree.Added = (await one.createRow(table!.id, {name: 'Added', restrictIfPublic: true}, owner)).id;
      }],
    },
  ]),
];

/** What is stored for the pages of a tree, and who can open them. */
const outcome = async (tree: Tree): Promise<Record<string, unknown>> => Object.fromEntries(await Promise.all(Object.entries(tree).map(async ([name, id]) => [name, {
  ...await stored(id), ann: await opens(id), stranger: await opens(id, 'stranger'), guest: (await store.decidePageAccess(guestPrincipal(), id)).decision.canRead,
}])));
/** The two one after the other. */
const inTurn = async ({tree, acts}: Case, secondFirst: boolean): Promise<Record<string, unknown>> => {
  const made = await tree();
  for (const act of secondFirst ? [acts[1], acts[0]] : acts) await act(store, made);
  return outcome(made);
};

describe('two people at once', () => {
  for (const one of CASES) it(`${one.says}: either order is fine`, async () => {
    for (const secondFirst of [false, true]) {
      const after = await inTurn(one, secondFirst);
      for (const name of one.closed ?? []) expect(after[name], name).toMatchObject({ann: false, stranger: false, guest: false});
    }
  });

  it('has a server in CI', () => {
    if (process.env.OPENBOOK_REQUIRE_CONCURRENCY_PG === '1') expect(url).not.toBeNull();
  });

  const until = async (check: () => Promise<boolean>, what: string): Promise<void> => {
    const end = Date.now() + 10_000;
    while (!await check()) {
      if (Date.now() > end) throw new Error(`waited too long for: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  for (const one of CASES) for (const secondFirst of [false, true]) it.skipIf(!url)(`${one.says}${secondFirst ? ', the other way round' : ''}`, async () => {
    const {acts, waits, held = [LOCK, LOCK]} = one;
    const allowed = [await inTurn(one, false), await inTurn(one, true)];
    const tree = await one.tree();
    const [early, late] = await connections(2);
    const [earlyPid, latePid] = await Promise.all([early, late].map(async (db) => (await db.query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0].pid));
    const barrier = createBarrier(2);
    const faults: unknown[] = [];
    let paused = false;
    const at = held[secondFirst ? 1 : 0].split('|');
    const holding = withQueryBarrier(early, {
      barrier, harnessFaults: faults, rendezvous: 'after-query', rendezvousTimeoutMs: 15_000,
      matches: (sql) => {
        if (paused || !at.some((part) => sql.includes(part))) return false;
        paused = true;
        return true;
      },
    });
    const [first, second] = secondFirst ? [acts[1], acts[0]] : acts;
    const running = [first(new PageStore(holding), tree)];
    let done = false;
    try {
      await until(async () => barrier.arrived === 1, 'the first to be held');
      running.push(second(new PageStore(late), tree).finally(() => {done = true;}));
      const blocked = async () => (await f.db.query<{blockers: number[]}>('SELECT pg_blocking_pids($1) AS blockers', [latePid]))[0].blockers.includes(earlyPid);
      await until(async () => done || blocked(), 'the second to wait, or to be done');
      if (waits) expect(done).toBe(false);
    } finally {
      while (barrier.arrived < barrier.parties) void barrier.arriveAndWait();
      await Promise.allSettled(running);
    }
    await Promise.all(running);
    expect(faults).toEqual([]);
    expect(allowed).toContainEqual(await outcome(tree));
  });

  /** The same two for all that follows. A server has only so many. */
  let several: Promise<Db[]> | undefined;
  // Whoever held a page while waiting here could be waiting for somebody who waits for that
  // page: PostgreSQL then ends one of the two after a second, and it has to start again.
  const app: Principal = {...owner, name: 'Connector (agent)', verifiedVia: 'pat'};
  const shelf = async (): Promise<Tree> => {
    const tree: Tree = {...await section('inherit'), Notes: await page('Notes')};
    await store.createDatabase({pageId: tree.Other, name: 'Table', schema: {properties: [], views: []}});
    return tree;
  };
  const row = (input: (tree: Tree) => RowInput, key?: string): Act => async (one, tree) => {
    const {id} = (await store.getDatabaseByPage(tree.Other))!;
    if (key) await one.createRow(id, input(tree), owner, {idempotency: {scope: tree.Other, key}});
    else await one.createRow(id, input(tree), owner);
  };
  const TURNS: Array<[says: string, act: Act]> = [
    ['a page is moved', (one, tree) => one.movePage(tree.Notes, tree.Pay, [tree.Notes], owner)],
    ['an agent moves a page', (one, tree) => one.movePage(tree.Notes, tree.Pay, [tree.Salaries, tree.Notes], app)],
    ['an agent moves a page to the top', (one, tree) => one.movePage(tree.Salaries, null, [], app)],
    ['a page is copied', (one, tree) => one.upsertPage({name: 'Copy', data: emptyPageSnapshot(), parentId: tree.Pay, copyOf: tree.Notes}, owner)],
    ['a page starts out kept separate', (one, tree) => one.upsertPage({name: 'Apart', data: emptyPageSnapshot(), parentId: tree.Pay, ownAccess: true}, owner)],
    ['a row is copied', row((tree) => ({name: 'Copy', copyOf: tree.Notes}))],
    ['a row that has to stay closed is added', row(() => ({name: 'Added', restrictIfPublic: true}))],
    ['a row that has to stay closed is added once', row(() => ({name: 'Added', restrictIfPublic: true}), 'once')],
    ['a page is shared with a person', shareSection],
    ['a page is opened', openSection],
    ['a proposal is accepted', async (one, tree) => {
      const {id} = await store.proposals.propose(tree.Pay, {kind: 'page', name: 'Plan', blocks: []}, app);
      await one.proposals.accept(id, (await store.proposals.get(id, owner)).fingerprint, owner);
    }],
  ];
  for (const [says, act] of TURNS) it.skipIf(!url)(`waits for its turn before it holds a page: ${says}`, async () => {
    await store.updateInstanceConfig({agentEdits: 'direct'});
    const tree = await shelf();
    const [busy, late] = await (several ??= connections(3));
    const [busyPid, pid] = await Promise.all([busy, late].map(async (db) => (await db.query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0].pid));
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {finish = resolve;});
    const turn = busy.begin(async (tx) => {
      await lockAccessTree(tx);
      await finished;
    });
    let done = false;
    const running = until(async () => (await f.db.query('SELECT 1 FROM pg_locks WHERE pid = $1 AND locktype = \'advisory\' AND granted', [busyPid])).length > 0, 'the turn to be taken')
      .then(() => act(new PageStore(late), tree)).finally(() => {done = true;});
    try {
      await until(async () => done || waitsForTurn(f.db, pid), 'it to wait, or to be done');
      expect(done).toBe(false);
      const free = await f.db.begin((tx) => tx.query('SELECT id FROM pages WHERE id = ANY($1::uuid[]) FOR UPDATE SKIP LOCKED', [Object.values(tree)]));
      expect(free).toHaveLength(Object.values(tree).length);
    } finally {
      finish();
      await Promise.allSettled([turn, running]);
    }
    await Promise.all([turn, running]);
  });

  /** One of them is held at a statement while the other one starts, and has to wait for it. */
  const overlap = async (first: (one: PageStore) => Promise<unknown>, at: string, second: (one: PageStore) => Promise<unknown>) => {
    const [early, late] = await (several ??= connections(3));
    const [earlyPid, latePid] = await Promise.all([early, late].map(async (db) => (await db.query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0].pid));
    const barrier = createBarrier(2);
    const faults: unknown[] = [];
    let paused = false;
    const holding = withQueryBarrier(early, {
      barrier, harnessFaults: faults, rendezvous: 'after-query', rendezvousTimeoutMs: 15_000,
      matches: (sql) => !paused && sql.includes(at) && (paused = true),
    });
    const running = [first(new PageStore(holding))];
    let done = false;
    try {
      await until(async () => barrier.arrived === 1, 'the first to be held');
      running.push(second(new PageStore(late)).finally(() => {done = true;}));
      await until(async () => done || (await f.db.query<{blockers: number[]}>('SELECT pg_blocking_pids($1) AS blockers', [latePid]))[0].blockers.includes(earlyPid), 'the second to wait, or to be done');
      expect(done).toBe(false);
    } finally {
      while (barrier.arrived < barrier.parties) void barrier.arriveAndWait();
      await Promise.allSettled(running);
    }
    expect(faults).toEqual([]);
    return Promise.allSettled(running);
  };
  const bo = user('bo');
  const allStored = async (id: string) => ({
    page: await f.db.query('SELECT parent_id, visibility, visibility_under, own_access, listed FROM pages WHERE id = $1', [id]),
    acl: await f.db.query('SELECT subject, email, level, under FROM page_acl WHERE page_id = $1 ORDER BY subject, email', [id]),
  });
  const ASKED: Array<[says: string, act: (one: PageStore, id: string) => Promise<unknown>]> = [
    ['adds somebody', (one, id) => one.setPageAcl(id, {email: 'bo2@example.com', level: 'write'}, bo)],
    ['opens the page', (one, id) => one.setPageVisibility(id, 'public', {by: bo})],
    ['removes somebody', (one, id) => one.removePageAcl(id, {subject: user('cy').subject}, bo)],
    ['stops sharing it', (one, id) => one.stopSharing(id, bo)],
    ['moves the page', async (one, id) => one.movePage(id, await page('Elsewhere'), [id], bo)],
  ];
  const LOST: Array<[says: string, lose: (one: PageStore, id: string, member: string) => Promise<unknown>, at: string, status: number, role?: 'admin']> = [
    ['is removed from it', (one, id) => one.removePageAcl(id, {subject: bo.subject}, owner), 'DELETE FROM page_acl', 404],
    ['may only read it', (one, id) => one.setPageAcl(id, {subject: bo.subject, level: 'read'}, owner), 'INSERT INTO page_acl', 403],
    ['is no admin any more', (one, _id, member) => one.updateMember(member, {role: 'viewer'}), 'UPDATE members', 403, 'admin'],
    ['is no member any more', (one, _id, member) => one.removeMember(member), 'DELETE FROM members', 404, 'admin'],
  ];
  for (const [asks, act] of ASKED) for (const [loses, lose, at, status, role] of LOST) it.skipIf(!url)(`somebody ${asks}, and ${loses} while that waits`, async () => {
    const id = await page('Page', null, role ? 'members' : 'restricted');
    await store.setPageAcl(id, {subject: user('cy').subject, level: 'read'}, owner);
    const member = role ? await store.addMember({subject: bo.subject, role, status: 'active'}) : await store.setPageAcl(id, {subject: bo.subject, level: 'write'}, owner);
    try {
      let after: unknown;
      const [lost, refused] = await overlap((one) => lose(one, id, role ? (member as {id: string}).id : '').then(async (result) => {
        after = await allStored(id);
        return result;
      }), at, (one) => act(one, id));
      expect(lost).toMatchObject({status: 'fulfilled'});
      expect(refused).toMatchObject({status: 'rejected', reason: {status}});
      expect(await allStored(id)).toEqual(after);
      expect((await store.decidePageAccess(bo, id)).decision).toMatchObject({canWrite: false});
    } finally {
      await f.db.query('DELETE FROM members WHERE subject = $1', [bo.subject]);
    }
  });

  it.skipIf(!url)('somebody adds a person, and is removed right after', async () => {
    const id = await page('Page', null, 'restricted');
    await store.setPageAcl(id, {subject: bo.subject, level: 'write'}, owner);
    const both = await overlap(
      (one) => one.setPageAcl(id, {subject: user('cy').subject, level: 'read'}, bo), 'INSERT INTO page_acl',
      (one) => one.removePageAcl(id, {subject: bo.subject}, owner),
    );
    expect(both).toMatchObject([{status: 'fulfilled'}, {status: 'fulfilled', value: true}]);
    expect((await store.getPageAcl(id)).map(({subject}) => subject)).toEqual([user('cy').subject]);
  });

  it.skipIf(!url)('a person is removed while what they may do is changed', async () => {
    const id = await page('Page', null, 'restricted');
    await store.setPageAcl(id, {subject: bo.subject, level: 'read'}, owner);
    const both = await overlap(
      (one) => one.setPageAcl(id, {subject: bo.subject, level: 'write'}, owner), 'INSERT INTO page_acl',
      (one) => one.removePageAcl(id, {subject: bo.subject}, owner),
    );
    expect(both).toMatchObject([{status: 'fulfilled'}, {status: 'fulfilled', value: true}]);
    expect(await store.getPageAcl(id)).toEqual([]);
  });

  it.skipIf(!url)('two admins remove each other: the second is no admin any more', async () => {
    const [ann, boo] = [await store.addMember({subject: user('ann').subject, role: 'admin', status: 'active'}), await store.addMember({subject: bo.subject, role: 'admin', status: 'active'})];
    const as = (name: string) => async (then: PageStore) => {
      if (await then.resolveMemberRole(user(name)) !== 'admin') throw new Error('no admin');
    };
    try {
      const both = await overlap((one) => one.removeMember(boo.id, as('ann')), 'DELETE FROM members', (one) => one.removeMember(ann.id, as('bo')));
      expect(both).toMatchObject([{status: 'fulfilled', value: true}, {status: 'rejected', reason: {message: 'no admin'}}]);
      expect((await store.listMembers()).map(({id}) => id)).toEqual([ann.id]);
    } finally {
      await f.db.query('DELETE FROM members');
    }
  });

  /** What a connection was sent, and what went wrong on it. */
  const watched = (db: Db, sent: string[], faults: unknown[], start = 'begin'): Db => ({
    query: async (sql, params) => {
      sent.push(params?.[0] === ACCESS_TREE_LOCK ? 'turn' : sql);
      return db.query<never>(sql, params).catch((error: unknown) => {
        faults.push(error);
        throw error;
      });
    },
    begin: (fn, options) => {
      sent.push(start);
      return db.begin((tx) => fn(watched(tx, sent, faults, 'savepoint')), options);
    },
    close: () => db.close(),
  });

  it.skipIf(!url)('an agent moves a page while the owner changes the settings, and neither stands in the other\'s way', async () => {
    const tree = {Shared: await page('Shared'), Pay: await page('Pay', null, 'restricted'), Notes: await page('Notes')};
    await store.updateInstanceConfig({agentEdits: 'direct'});
    const [early, late, third] = await (several ??= connections(3));
    const [earlyPid, latePid, thirdPid] = await Promise.all([early, late, third].map(async (db) => (await db.query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0].pid));
    const waitsFor = async (one: number, other: number) => (await f.db.query<{blockers: number[]}>('SELECT pg_blocking_pids($1) AS blockers', [one]))[0].blockers.includes(other);
    const barrier = createBarrier(2);
    const [harness, faults]: unknown[][] = [[], []];
    let paused = false;
    // Whoever has the turn asks for the settings only after the other two wait.
    const holding = withQueryBarrier(watched(early, [], faults), {
      barrier, harnessFaults: harness, rendezvous: 'after-query', rendezvousTimeoutMs: 15_000, matches: (sql) => !paused && sql.includes('pg_advisory_xact_lock') && (paused = true),
    });
    const running: Array<Promise<unknown>> = [new PageStore(holding).setPageAcl(tree.Shared, {subject: user('ann').subject, level: 'read'}, owner)];
    try {
      await until(async () => barrier.arrived === 1, 'the turn to be taken');
      running.push(new PageStore(watched(late, [], faults)).movePage(tree.Notes, tree.Pay, [tree.Notes], {...owner, verifiedVia: 'pat'}));
      await until(() => waitsFor(latePid, earlyPid), 'the agent to wait for its turn');
      running.push(new PageStore(watched(third, [], faults)).updateInstanceConfig({defaultVisibility: 'members'}));
      await until(() => waitsFor(thirdPid, latePid), 'the owner to wait for the settings');
    } finally {
      while (barrier.arrived < barrier.parties) void barrier.arriveAndWait();
      await Promise.allSettled(running);
      await store.updateInstanceConfig({agentEdits: 'suggest'});
    }
    expect(await Promise.allSettled(running)).toMatchObject([{status: 'fulfilled'}, {status: 'fulfilled', value: {parentId: tree.Pay}}, {status: 'fulfilled'}]);
    expect([harness, faults]).toEqual([[], []]);
  });

  for (const [who, by] of [['a person', owner], ['an agent', {...owner, verifiedVia: 'pat'} as Principal]] as const) {
    it.skipIf(!url)(`${who} orders pages while one of them gets another place: it takes its turn, before the pages`, async () => {
      const shared = await page('Shared', null, 'public');
      const [one, two] = [await page('One'), await page('Two')];
      await store.setPageVisibility(shared, {visibility: 'public', under: true}, {by: owner});
      await store.updateInstanceConfig({agentEdits: 'direct'});
      const sent: string[] = [];
      const [, late] = await (several ??= connections(3));
      const both = await overlap(
        (other) => other.movePage(one, shared, [one], owner), 'UPDATE pages SET parent_id',
        () => new PageStore(watched(late, sent, [])).movePage(one, null, by === owner ? [two, one] : [one], by),
      ).finally(() => store.updateInstanceConfig({agentEdits: 'suggest'}));
      expect(both).toMatchObject([{status: 'fulfilled'}, {status: 'fulfilled', value: {parentId: null}}]);
      const first = (what: (sql: string) => boolean, from: number) => sent.findIndex((sql, at) => at > from && what(sql));
      const turn = (sql: string) => sql === 'turn', held = (sql: string) => sql.startsWith('SELECT id FROM pages') && sql.includes('FOR UPDATE');
      // It began again, and the second time in the order that every move has.
      const last = (what: (sql: string) => boolean) => sent.length - 1 - [...sent].reverse().findIndex(what);
      const start = sent.lastIndexOf('begin', last(held));
      expect(sent.slice(0, start).some(held)).toBe(true);
      expect(first(turn, start)).toBeGreaterThan(start);
      expect(first(held, start)).toBeGreaterThan(first(turn, start));
    });
  }
});
