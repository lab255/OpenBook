import {expect} from 'vitest';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {ACCESS_TREE_LOCK} from '../accessTree';
import {PageStore} from '../store';
import type {Db} from '../dbCore';
export const moveMainRef = 'a99c1acbf0a8d1f6a4031e47410494e11d35c210';
export const reviewedMoveRef = '71670470e73f511c1fe4c27fded149bd6c400110';
const stableCall = '      if (parentId) await this.lockStableMoveDestinationTx(tx, parentId);\n';
export const moveRowRead = 'SELECT id FROM pages WHERE id = $1 AND deleted_at IS NULL';

/** Who can read a page now depends on its place. These are all the lines the
 * move method has for that; the move itself must still be the reviewed one. */
const accessLines: Array<[head: string, reviewed: string]> = [
  ['    author?: Principal,\n    confirm?: string,\n', '    author?: Principal,\n'],
  ['    [id, parentId] = [plainId(id), parentId && plainId(parentId)];\n', ''],
  ['      let turn = false;\n', ''],
  ['        if (!turn && await store.getsOtherParentTx(store.db, id, parentId)) throw new MovedMeanwhileError();\n', ''],
  ['      }, parentId === null, async (tx) => {\n        turn = await this.lockMoveAccessTx(tx, id, parentId);\n        await this.requireStillWriteTx(tx, id, author);\n      });\n', '      }, parentId === null);\n'],
  ['    let access: MoveAccess | null = null;\n', ''],
  ['      const turn = await this.lockMoveAccessTx(tx, id, parentId);\n', ''],
  ['      access = await this.planMoveAccessTx(tx, id, parentId, turn, author, confirm);\n', ''],
  ['      if (access) await this.settleMoveTx(tx, id, access);\n', ''],
];
const reviewedNote = / {4}\/\/ NOTE \(Collab T1, access epoch\)[\s\S]*?(?= {4}return ok \?)/;
const bumpLine = / {4}if \(ok && access\) this\.bumpAccess\(\);.*\n/;

/** The mutation is main's entire move method, checked byte-for-byte; it only
 * removes the new row lock and post-lock chain stabilization. All token gates,
 * ancestry locks and retries remain. */
export function assertMainMoveBaseline() {
  const main = execFileSync('git', ['show', `${moveMainRef}:packages/server/src/store.ts`], {encoding: 'utf8'});
  const head = readFileSync(new URL('../store.ts', import.meta.url), 'utf8');
  const method = (s: string) => s.slice(s.indexOf('  async movePage('), s.indexOf('\n  }\n', s.indexOf('  async movePage(')) + 5).replace(reviewedNote, '');
  let move = method(head);
  expect(move).toMatch(bumpLine);
  move = move.replace(bumpLine, '');
  for (const [line, before] of accessLines) {
    expect(move.split(line)).toHaveLength(2);
    move = move.replace(line, before);
  }
  const reviewed = execFileSync('git', ['show', `${reviewedMoveRef}:packages/server/src/store.ts`], {encoding: 'utf8'});
  expect(move.replace(stableCall, '')).toBe(method(reviewed));
  expect(move.replace(stableCall, '').replace(`${moveRowRead} FOR UPDATE`, moveRowRead)).toBe(method(main));
}
const takesTurn = (sql: string, params?: unknown[]): boolean => sql === 'SELECT pg_advisory_xact_lock($1)' && params?.length === 1 && params[0] === ACCESS_TREE_LOCK;
/** Moves without the lock that makes them take turns. The locks on the pages themselves are
 * then all that is left against a ring, and are tested on their own. `skipped` counts. */
export const withoutTurns = (db: Db, skipped = {count: 0}): Db => ({
  query: (sql, params) => {
    if (!takesTurn(sql, params)) return db.query(sql, params);
    skipped.count++;
    return Promise.resolve([]);
  },
  begin: (fn, options) => db.begin(tx => fn(withoutTurns(tx, skipped)), options), close: () => db.close(),
});
/** Whether a connection waits for its turn to move pages. */
export const waitsForTurn = async (db: Db, pid: number): Promise<boolean> => (await db.query(
  'SELECT 1 FROM pg_locks WHERE pid = $1 AND locktype = \'advisory\' AND NOT granted AND ((classid::bigint << 32) | objid::bigint) = $2', [pid, ACCESS_TREE_LOCK])).length === 1;
/** Omit the new post-source-lock stabilization reads, and the lock that came after both
 * versions unless `turns`. The method source above is checked against both actual pinned
 * versions. No other query changes. */
function priorMoveDb(db: Db, main: boolean, turns = false): Db {
  let afterSourceLock = false;
  return {query: (sql, params) => {
    if (!turns && takesTurn(sql, params)) return Promise.resolve([]);
    if (sql === `${moveRowRead} FOR UPDATE`) {
      afterSourceLock = true;
      return db.query(main ? moveRowRead : sql, params);
    }
    if (afterSourceLock && sql.includes('WITH RECURSIVE ancestors(id)')) return Promise.resolve([]);
    if (sql.includes('SELECT id FROM subtree WHERE id = $2') || sql.startsWith('UPDATE pages SET parent_id')) afterSourceLock = false;
    return db.query(sql, params);
  }, begin: (fn, options) => db.begin(tx => fn(priorMoveDb(tx, main, turns)), options), close: () => db.close()};
}
export const mainMoveDb = (db: Db): Db => priorMoveDb(db, true);
/** Main's moves, taking turns: nothing else keeps those of people from making a ring. Those of
 * agents lock their pages in any version. */
export const mainMoveInTurnsDb = (db: Db): Db => priorMoveDb(db, true, true);
export const reviewedMoveDb = (db: Db): Db => priorMoveDb(db, false);
export async function persistedForest(db: Db): Promise<boolean> {
  const rows = await db.query<{id: string; parent_id: string | null; host: string | null}>(
    'SELECT p.id, p.parent_id, d.page_id AS host FROM pages p LEFT JOIN databases d ON d.id = p.database_id');
  const byId = new Map(rows.map(row => [row.id, row]));
  for (const row of rows) {
    const stack: Array<[string, Set<string>]> = [[row.id, new Set()]];
    while (stack.length) {
      const [id, path] = stack.pop()!;
      if (path.has(id)) return false;
      const p = byId.get(id); if (!p) continue;
      const next = new Set(path); next.add(id);
      if (p.parent_id) stack.push([p.parent_id, next]);
      if (p.host) stack.push([p.host, next]);
    }
  }
  // Reload public records from a new store, with no shared in-memory state.
  const fresh = new PageStore(db);
  for (const row of rows) expect((await fresh.getPage(row.id))?.parentId ?? null).toBe(row.parent_id);
  return true;
}

/** Diagnostic same-run cost, never a wall-clock CI gate. Saves use exactly the
 * same SQL on both sides; moves add source locking and chain stabilization. */
export async function moveLockCost(db: Db, backend: string): Promise<void> {
  const {emptyPageSnapshot} = await import('@book.dev/sdk');
  const samples = {main: {move: [] as number[], save: [] as number[]}, head: {move: [] as number[], save: [] as number[]}};
  const traces: string[][] = [];
  for (let trial = 0; trial < 3; trial++) for (const kind of (trial % 2 ? ['head', 'main'] : ['main', 'head']) as Array<'main' | 'head'>) {
    const trace: string[] = [];
    let recording = false;
    const record = (inner: Db): Db => ({
      query: (sql, params) => {if (recording) trace.push(sql); return inner.query(sql, params);},
      begin: (fn, options) => inner.begin(tx => fn(record(tx)), options), close: () => inner.close(),
    });
    const store = new PageStore(record(kind === 'main' ? mainMoveDb(db) : db));
    const parent = await store.upsertPage({data: emptyPageSnapshot()});
    const page = await store.upsertPage({data: emptyPageSnapshot()});
    for (const operation of ['move', 'save'] as const) {
      const start = performance.now();
      for (let i = 0; i < 30; i++) {
        if (operation === 'move') await store.movePage(page.id, i % 2 ? null : parent.id, []);
        else await store.upsertPage({id: page.id, name: `save-${i}`, data: emptyPageSnapshot()});
      }
      samples[kind][operation].push((performance.now() - start) / 30);
    }
    recording = true;
    await store.upsertPage({id: page.id, name: 'trace-save', data: emptyPageSnapshot()});
    traces.push(trace);
  }
  for (const trace of traces) expect(trace).toEqual(traces[0]);
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[1];
  console.info('MOVE LOCK COST', JSON.stringify({backend, unit: 'ms per operation; median of 3 × 30',
    main: {move: median(samples.main.move), save: median(samples.main.save)},
    head: {move: median(samples.head.move), save: median(samples.head.save)}, saveSqlIdentical: true}));
}

export async function purgedMoveDestination(db: Db, baseline: boolean): Promise<void> {
  const {emptyPageSnapshot} = await import('@book.dev/sdk');
  const store = new PageStore(baseline ? mainMoveDb(db) : db);
  const page = await store.upsertPage({data: emptyPageSnapshot()}), parent = await store.upsertPage({data: emptyPageSnapshot()});
  await store.deletePage(parent.id); await store.purgePage(parent.id);
  await expect(store.movePage(page.id, parent.id, [])).rejects.toMatchObject({code: '23503'});
  expect((await new PageStore(db).getPage(page.id))?.parentId).toBeNull();
}
