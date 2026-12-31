/**
 * What the app compares before it opens something, with two servers on one PostgreSQL database.
 * Neither may miss what was changed through the other. The rules are in accessSummary.test.ts
 * and webAddressSignIn.test.ts. Without a server, the driver talks to the embedded database.
 * That is one connection, so the case with a change that isn't stored yet needs a server.
 */
import {afterAll, beforeAll, expect, it} from 'vitest';
import {emptyPageSnapshot} from '@book.dev/sdk';
import {accessSummary} from './accessSummary';
import type {Db} from './dbCore';
import {externalPgUrl, provisionPostgres} from './ledgerFixtureSeed';
import {PageStore} from './store';
import {socketPostgres} from './testUtils/socketPostgres';

const url = externalPgUrl();
let f: {db: Db; destroy: () => Promise<void>};
let here: PageStore;
let there: PageStore;
let connections: Db[];
beforeAll(async () => {
  if (url) {
    const server = await provisionPostgres(url, 'ob_cwd11_');
    f = server;
    connections = await server.participants(2);
  } else {
    f = await socketPostgres();
    connections = [f.db, f.db];
  }
  await new PageStore(f.db).migrate();
  [here, there] = connections.map((db) => new PageStore(db));
}, 60_000);
afterAll(() => f.destroy());

const table = async () => {
  const page = await here.upsertPage({name: 'Answers', data: emptyPageSnapshot()});
  return {page, database: await here.createDatabase({pageId: page.id})};
};
const read = async () => {
  const {accessVersion, pagesBy} = await accessSummary(here);
  return {version: accessVersion, usual: pagesBy!.usual.rows, open: pagesBy!.public.rows};
};

it('tells a new row from one that was shared through the other server', async () => {
  const {database} = await table();
  const row = await here.createRow(database.id, {});
  const before = await read();
  await there.createRow(database.id, {});
  const more = await read();
  expect(more).toEqual({...before, usual: before.usual + 1});
  // As many rows without a setting as before, and one more that is open.
  await there.setPageVisibility(row.id, 'public');
  await there.createRow(database.id, {});
  const shared = await read();
  expect(shared).toEqual({version: expect.any(String), usual: more.usual, open: more.open + 1});
  expect(shared.version).not.toBe(more.version);
  // Both say the same about the same library.
  expect((await accessSummary(there)).accessVersion).toBe(shared.version);
});

it.skipIf(!url)('changes together with the counts, once a change is stored', async () => {
  const {database} = await table();
  const row = await here.createRow(database.id, {});
  const before = await read();
  let stored!: () => void;
  const held = new Promise<void>((resolve) => {stored = resolve;});
  let changed!: () => void;
  const reached = new Promise<void>((resolve) => {changed = resolve;});
  const change = connections[1]!.begin(async (tx) => {
    await tx.query('UPDATE pages SET visibility = \'public\' WHERE id = $1', [row.id]);
    changed();
    await held;
  });
  await reached;
  expect(await read()).toEqual(before);
  stored();
  await change;
  const after = await read();
  expect(after.open).toBe(before.open + 1);
  expect(after.version).not.toBe(before.version);
});

it('only the newest choice about signing in at the web address ends it, on both servers', async () => {
  const turnedOn = async (store: PageStore) => (await store.updateInstanceConfig({webAddressSignIn: true})).webAddressSignInTurn;
  const first = await turnedOn(here);
  const [one, other] = await Promise.all([turnedOn(here), turnedOn(there)]);
  const {webAddressSignInTurn: last} = await here.getInstanceConfig();
  expect([one, other]).toContain(last);
  const end = (store: PageStore, webAddressSignInTurn?: string) => store.updateInstanceConfig({webAddressSignIn: false, webAddressSignInTurn});
  for (const old of [undefined, first, one === last ? other : one]) await expect(end(there, old)).rejects.toMatchObject({status: 409});
  expect((await there.getInstanceConfig()).webAddressSignIn).toBe(true);
  await end(there, last);
  expect((await here.getInstanceConfig()).webAddressSignIn).toBe(false);
});
