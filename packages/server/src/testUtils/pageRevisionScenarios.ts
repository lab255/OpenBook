import {expect} from 'vitest';
import * as Y from 'yjs';
import {emptyPageSnapshot, type PageInput, type StoredPage} from '@book.dev/sdk';
import {PageStore} from '../store';
import {encodeServerBlockDoc} from '../collabPersist';
import type {Db} from '../dbCore';

export function revisionDoc(count = 1, clientID?: number): Y.Doc {
  const doc = new Y.Doc();
  if (clientID !== undefined) doc.clientID = clientID;
  for (let i = 0; i < count; i++) {
    const block = new Y.Map<unknown>();
    block.set('id', `b${i}`); block.set('type', 'paragraph'); block.set('text', new Y.Text(`base ${i}`));
    doc.getArray('blocks').push([block]);
  }
  return doc;
}
const snapshot = (doc: Y.Doc) => ({...emptyPageSnapshot(), editor: 'blocks', blockdoc: encodeServerBlockDoc(doc)});
const clone = (doc: Y.Doc) => { const next = new Y.Doc(); Y.applyUpdate(next, Y.encodeStateAsUpdate(doc)); return next; };

/** The first transaction pauses AFTER its locking read. The second transaction
 * is submitted while that lock/mutex is held; PG waits on the row and PGlite on
 * its transaction mutex. Both orders are real overlapping operations. */
export async function racePageWrites(dbs: Db[], inputs: PageInput[], first: number): Promise<PromiseSettledResult<StoredPage>[]> {
  return racePageOperations(dbs, first, (store, actor) => store.upsertPage(inputs[actor]));
}

export async function racePageOperations(dbs: Db[], first: number, operation: (store: PageStore, actor: number) => Promise<StoredPage>, pauseAfterWrite = false): Promise<PromiseSettledResult<StoredPage>[]> {
  let locked!: () => void, submitted!: () => void, ready!: () => void;
  const secondReady = new Promise<void>(resolve => { ready = resolve; });
  const firstLocked = new Promise<void>(resolve => { locked = resolve; });
  const secondSubmitted = new Promise<void>(resolve => { submitted = resolve; });
  let reachedRead = false, secondStarted = false;
  const stores = dbs.map((db, actor) => new PageStore({
    query: db.query.bind(db), close: async () => {},
    async begin(fn, options) {
      if (actor !== first) { ready(); await firstLocked; secondStarted = true; submitted(); }
      else await secondReady;
      return db.begin(async tx => {
        const query: Db['query'] = async <T>(sql: string, params?: unknown[]): Promise<T[]> => {
          const rows = await tx.query<T>(sql, params);
          if (actor === first && !reachedRead && (pauseAfterWrite ? /^\s*(UPDATE pages SET|INSERT INTO pages)/.test(sql) : /^SELECT \* FROM pages WHERE id = \$1 FOR (?:NO KEY )?UPDATE$/.test(sql))) {
            reachedRead = true; locked(); await secondSubmitted;
          }
          return rows;
        };
        return fn({...tx, query, begin: tx.begin.bind(tx), close: async () => {}});
      }, options);
    },
  }));
  const result = await Promise.allSettled(stores.map((store, i) => operation(store, i).finally(() => { if (i === first) locked(); })));
  expect(reachedRead, 'race must pause inside the first transaction').toBe(true);
  expect(secondStarted, 'second transaction must be submitted while the first holds its lock').toBe(true);
  return result;
}

/** Differential corpus: the old replacement loses a confirmed operation while
 * the stored union equals the independently integrated document, deletions too. */
export async function revisionFuzz(db: Db, count: number, participants: Db[] = [db, db]): Promise<void> {
  const store = new PageStore(db);
  let divergentLastCaptures = 0;
  for (let seed = 0; seed < count; seed++) {
    let rng = seed + 1;
    const random = () => { rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0; return rng; };
    const base = revisionDoc(4), peers = [clone(base), clone(base)], expected = clone(base);
    for (const [actor, doc] of peers.entries()) {
      for (let op = 0; op < 8; op++) {
        const blocks = doc.getArray<Y.Map<unknown>>('blocks');
        if (!blocks.length) break;
        const index = random() % blocks.length;
        const text = blocks.get(index).get('text') as Y.Text;
        switch (random() % 3) {
        case 0: text.insert(text.length, ` a${actor}-${op}`); break;
        case 1: if (text.length) text.delete(random() % text.length, 1); break;
        case 2: if (blocks.length > 1) blocks.delete(index, 1); break;
        }
      }
      Y.applyUpdate(expected, Y.encodeStateAsUpdate(doc));
    }
    for (const order of [[0, 1], [1, 0]]) {
      const page = await store.upsertPage({name: `seed${seed}`, data: snapshot(base)});
      const result = await racePageWrites(participants, peers.map(doc => ({...page, data: snapshot(doc), expectedRev: page.rev})), order[0]);
      expect(result.every(item => item.status === 'fulfilled')).toBe(true);
      const reloaded = (await new PageStore(db).getPage(page.id))!;
      const fresh = new Y.Doc();
      Y.applyUpdate(fresh, Buffer.from((reloaded.data.blockdoc as {update: string}).update, 'base64'));
      expect(encodeServerBlockDoc(fresh).blocks, `seed ${seed}, order ${order}`).toEqual(encodeServerBlockDoc(expected).blocks);
      if (JSON.stringify(encodeServerBlockDoc(peers[order[1]]).blocks) !== JSON.stringify(encodeServerBlockDoc(expected).blocks)) divergentLastCaptures++;
      fresh.destroy();
    }
    for (const doc of [base, ...peers, expected]) doc.destroy();
  }
  expect(divergentLastCaptures, 'corpus must require a union rather than accepting its last capture').toBeGreaterThan(0);
  process.stdout.write(JSON.stringify({probe: 'revision union corpus', sessions: count, orders: count * 2, losses: 0}) + '\n');
}

/** Non-gating cost probe, run against both backends. */
export async function revisionCost(db: Db): Promise<void> {
  const doc = revisionDoc(5000, 10_000_001), store = new PageStore(db);
  const stale = snapshot(doc);
  const page = await store.upsertPage({name: 'merge-cost', data: stale});
  const text = doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text;
  for (let i = 0; i < 1000; i++) { text.insert(0, `history-${i}`); text.delete(0, 1); }
  const changed = snapshot(doc);
  await store.upsertPage({...page, data: changed, expectedRev: page.rev});
  const start = performance.now();
  const merged = await store.upsertPage({...page, data: stale, expectedRev: page.rev});
  process.stdout.write(JSON.stringify({probe: 'revision merge cost (non-gating)',
    blocks: 5000, historyEdits: 2000, ms: performance.now() - start,
    replacementBytes: Buffer.from(stale.blockdoc.update, 'base64').length,
    unionBytes: Buffer.from((merged.data.blockdoc as {update: string}).update, 'base64').length,
    latestBytes: Buffer.from(changed.blockdoc.update, 'base64').length,
  }) + '\n');
  doc.destroy();
}

export async function jsonCasRace(db: Db, participants: Db[] = [db, db]): Promise<void> {
  const {appendTextToSnapshot, modifyPage, snapshotText} = await import('@book.dev/sdk');
  const store = new PageStore(db);
  for (const first of [0, 1]) {
    const doc = revisionDoc();
    const base = await store.upsertPage({name: 'CAS', data: snapshot(doc)});
    const inputs = [0, 1].map(actor => ({...base, expectedRev: base.rev, data: appendTextToSnapshot(base.data, `actor${actor}`, `actor${actor}`)}));
    const outcomes = await racePageWrites(participants, inputs, first);
    expect(outcomes[first].status).toBe('fulfilled');
    expect(outcomes[1 - first]).toMatchObject({status: 'rejected', reason: {code: 'page-revision-conflict', page: {rev: 2}}});
    const actor = 1 - first;
    await modifyPage({getPage: id => store.getPage(id), savePage: input => store.upsertPage(input)}, base.id,
      fresh => ({...fresh, data: appendTextToSnapshot(fresh.data, `actor${actor}`, `actor${actor}`)}));
    const fresh = (await new PageStore(db).getPage(base.id))!;
    expect(fresh.rev).toBe(3);
    expect(snapshotText(fresh.data)).toContain('actor0'); expect(snapshotText(fresh.data)).toContain('actor1');
    doc.destroy();
  }
}


/** Same foreign-import boundary as M6, with commit orders forced while a row
 * write remains uncommitted. JSON-only mirror writes retain the M6 limitation. */
export async function mirrorCheckpointRace(db: Db, participants: Db[] = [db, db]): Promise<void> {
  const {snapshotText} = await import('@book.dev/sdk');
  const store = new PageStore(db);
  for (const binary of [true, false]) for (const first of [0, 1]) {
    const live = revisionDoc(), external = revisionDoc();
    (external.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0, 'external ');
    const page = await store.upsertPage({data: snapshot(live)});
    (live.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0, 'dirty ');
    const imported = snapshot(external);
    if (!binary) delete (imported.blockdoc as {update?: string}).update;
    const results = await racePageOperations(participants, first, async (actorStore, actor) => actor === 0
      ? (await actorStore.importBookPage({...page, data: imported}, '9999')).page
      : (await actorStore.saveServerDoc(page.id, encodeServerBlockDoc(live), new Map()))!, true);
    expect(results[0].status).toBe('fulfilled');
    if (first === 0) expect(results[1]).toMatchObject({status: 'rejected', reason: {reason: 'foreign-history'}});
    else expect(results[1].status).toBe('fulfilled');
    const reloaded = (await new PageStore(db).getPage(page.id))!;
    expect(snapshotText(reloaded.data)).toBe('external base 0');
    live.destroy(); external.destroy();
  }
}
