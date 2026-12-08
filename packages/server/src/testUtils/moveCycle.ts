import {expect} from 'vitest';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {PageStore} from '../store';
import type {Db} from '../dbCore';
export const moveMainRef = 'a99c1acbf0a8d1f6a4031e47410494e11d35c210';
export const moveRowRead = 'SELECT id FROM pages WHERE id = $1 AND deleted_at IS NULL';

/** The mutation is main's entire move method, checked byte-for-byte; it only
 * removes the new row lock. All token gates, ancestry locks and retries remain. */
export function assertMainMoveBaseline() {
  const main = execFileSync('git', ['show', `${moveMainRef}:packages/server/src/store.ts`], {encoding: 'utf8'});
  const head = readFileSync(new URL('../store.ts', import.meta.url), 'utf8');
  const method = (s: string) => s.slice(s.indexOf('  async movePage('), s.indexOf('  /** Non-durable relay admission'));
  expect(method(head).replace(`${moveRowRead} FOR UPDATE`, moveRowRead)).toBe(method(main));
}
export function mainMoveDb(db: Db): Db {
  return {query: (sql, params) => db.query(sql === `${moveRowRead} FOR UPDATE` ? moveRowRead : sql, params),
    begin: (fn, options) => db.begin(tx => fn(mainMoveDb(tx)), options), close: () => db.close()};
}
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
 * same SQL on both sides; the only move difference is the source-row lock. */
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
