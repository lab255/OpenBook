import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect, test} from 'vitest';
import {assertHolds, assertViolates, explore, exploreSchedules, mirrorModel, referenceImportDecision, type MirrorOptions} from '@book.dev/verify';
import {mirrorImportDecision} from './mirrorDecision';
import {bookHtmlToPage, type PageSnapshot} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {BookMirror} from './mirror';

const snap = (text: string): PageSnapshot => ({editorjs: {blocks: [{id: 'b', type: 'paragraph', data: {text}}]}, values: [], names: []});
const stamp = '2026-01-01T00:00:00.000Z';
// Kill drops volatile state without close()'s drain. Settle/suppress pending I/O
// before releasing the lock. Fresh instances may read ONLY durable state.
type Internals = {
  teardown(): void;
  releaseLock(): Promise<void>;
  statePersist: Promise<void>;
  persistState(): Promise<void>;
  writePageFile(id: string): Promise<void>;
};

for (const offset of [0, -1]) {
  test(`M1 forced-stamp guard example overwrites ${offset === 0 ? 'equal' : 'older transaction-start'} stamp`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ver-m1-'));
    let db = await PgliteDb.create(join(dir, 'db'));
    let store = new PageStore(db);
    await store.migrate();
    let violations = 0;
    try {
      const result = await exploreSchedules({
        setup: async () => {
          const page = await store.upsertPage({name: 'M1', data: snap('base')});
          return {id: page.id, committed: false, lost: false};
        },
        tasks: [
          async c => {
          // Direct row setup forces equal/start-time stamps deterministically.
            await db.query('UPDATE pages SET data = $2::jsonb, updated_at = $3 WHERE id = $1', [c.id, JSON.stringify(snap('app')), new Date(Date.parse(stamp) + offset).toISOString()]);
            c.committed = true;
          },
          async (c, pause) => {
            await pause('external edit ready');
            const prior = c.committed;
            const r = await store.importBookPage({id: c.id, name: 'M1', data: snap('external')}, stamp);
            c.lost = prior && r.action === 'updated';
          },
        ],
        check: async c => {
          if (c.lost) {
            expect(JSON.stringify((await store.getPage(c.id))!.data)).toContain('external');
            violations++;
          }
        },
      }, {stopOnFailure: false, settleMs: 1000});
      expect(result.complete).toBe(true);
      expect(result.schedules).toBe(3);
      expect(result.failures).toEqual([]);
      expect(violations, 'M1 fixed? Remove registry entry and invert this check.').toBeGreaterThan(0);
      console.log(`M1 forced offset=${offset}: ${result.schedules} serial orderings, ${violations} guard updates`);
      const persisted = await store.exportAll();
      await store.close();
      db = await PgliteDb.create(join(dir, 'db'));
      store = new PageStore(db);
      expect((await store.exportAll()).pages).toEqual(persisted.pages);
    } finally {
      await store.close();
      await rm(dir, {recursive: true, force: true});
    }
  }, 20000);
}

for (const equal of [false, true]) {
  test(`${equal ? 'KNOWN VIOLATION M3-theoretical' : 'M3/M4'} six crash boundaries, ${equal ? 'equal' : 'newer'} SQL-forced stamps, patched crash harness, fresh store`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ver-m3-'));
    let db = await PgliteDb.create(join(dir, 'db'));
    let store = new PageStore(db);
    await store.migrate();
    try {
    // commit, publish, enqueue-before-persist, persisted journal, file rename,
    // persisted index: six post-commit boundaries, no watcher timing.
      for (let cut = 0; cut < 6; cut++) {
        const out = join(dir, `mirror-${cut}`);
        const page = await store.upsertPage({name: `Crash${cut}`, data: snap('base')});
        await db.query('UPDATE pages SET updated_at = $2 WHERE id = $1', [page.id, stamp]);
        const mirror = await BookMirror.create({store, dir: out, watch: false, writeDebounceMs: 60000});
        const internal = mirror as unknown as Internals;
        await internal.statePersist;
        const path = join(out, `crash${cut}--${page.id.slice(0, 8)}`, `crash${cut}--${page.id.slice(0, 8)}.html`);
        await db.query('UPDATE pages SET data = $2::jsonb, updated_at = $3 WHERE id = $1', [page.id, JSON.stringify(snap('committed')), equal ? stamp : '2026-01-02T00:00:00.000Z']);
        if (cut === 2) internal.persistState = async () => {}; // kill before queued I/O
        if (cut >= 2) mirror.enqueueWrite(page.id);
        if (cut >= 3) await internal.statePersist;
        if (cut >= 4) await internal.writePageFile(page.id);
        if (cut >= 5) await mirror.flush();
        internal.teardown();
        await internal.statePersist;
        await internal.releaseLock();
        await store.close();
        db = await PgliteDb.create(join(dir, 'db'));
        store = new PageStore(db);
        const reboot = await BookMirror.create({store, dir: out, watch: false});
        const disk = bookHtmlToPage(await readFile(path, 'utf8'))!;
        const missing = equal && cut < 3;
        expect(JSON.stringify(disk.data), missing ? 'M3 fixed? Remove registry entry and invert check.' : `cut ${cut}`).toContain(missing ? 'base' : 'committed');
        expect(await reboot.importFile(path)).toBe('skipped');
        const before = reboot.metrics();
        await reboot.reconcileAll();
        await reboot.flush();
        expect(reboot.metrics()).toEqual(before);
        await reboot.close();
      }
    } finally {
      await store.close();
      await rm(dir, {recursive: true, force: true});
    }
  }, 30000);
}

test('M2 two concurrent deliveries reuse one copy, including after reload', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ver-m2-'));
  let store = new PageStore(await PgliteDb.create(join(dir, 'db')));
  await store.migrate();
  try {
    const page = await store.upsertPage({name: 'Copy', data: snap('app')});
    const record = {id: page.id, name: 'Copy', data: snap('external')};
    const results = await Promise.all([store.importBookPage(record, stamp), store.importBookPage(record, stamp)]);
    expect(results.map(r => r.action)).toEqual(['conflict', 'conflict']);
    expect(results[0].page.id).toBe(results[1].page.id);
    expect(store.copiesMinted).toBe(1);
    await store.close();
    store = new PageStore(await PgliteDb.create(join(dir, 'db')));
    expect((await store.importBookPage(record, stamp)).page.id).toBe(results[0].page.id);
  } finally {
    await store.close();
    await rm(dir, {recursive: true, force: true});
  }
});

test('M1 unstamped visibility and ordering writes are not overwritten by content import', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ver-metadata-'));
  const db = await PgliteDb.create(dir);
  const store = new PageStore(db);
  await store.migrate();
  try {
    const page = await store.upsertPage({name: 'Metadata', data: snap('base')});
    await store.setPageVisibility(page.id, {visibility: 'restricted', listed: false});
    // Position-only writes use the same unstamped SQL in movePage/reorderRows.
    await db.query('UPDATE pages SET position = 7 WHERE id = $1', [page.id]);
    expect((await store.getPage(page.id))!.updatedAt).toBe(page.updatedAt);
    expect((await store.importBookPage({id: page.id, name: 'Metadata', data: snap('external')}, page.updatedAt)).action).toBe('updated');
    const rows = await db.query<{visibility: string; listed: boolean; position: number}>('SELECT visibility, listed, position FROM pages WHERE id = $1', [page.id]);
    expect(rows[0]).toMatchObject({visibility: 'restricted', listed: false, position: 7});
  } finally {
    await store.close();
    await rm(dir, {recursive: true, force: true});
  }
});

// One writer/edit/flush and two imports, matching the reference-model bounds.
const bindings: Array<{options: MirrorOptions; states: number; transitions: number; violation: string | null}> = [
  {options: {mode: 'same'}, states: 60, transitions: 78, violation: 'M1'},
  {options: {mode: 'older'}, states: 60, transitions: 78, violation: 'M1'},
  {options: {mode: 'newer'}, states: 60, transitions: 78, violation: null},
  {options: {mode: 'version'}, states: 60, transitions: 78, violation: null},
  {options: {mode: 'newer', duplicateCopies: true}, states: 62, transitions: 78, violation: 'M2'},
];
for (const {options, states, transitions, violation} of bindings) {
  const prefix = violation === 'M1' ? 'KNOWN VIOLATION M1' : 'Shared guard';
  test(`${prefix}: real/reference model agreement for ${JSON.stringify(options)}`, () => {
    const actual = explore(mirrorModel(mirrorImportDecision, options));
    const reference = explore(mirrorModel(referenceImportDecision, options));
    expect(actual.complete).toBe(true);
    expect(reference.complete).toBe(true);
    expect(actual.states).toBe(states);
    expect(actual.transitions).toBe(transitions);
    expect(actual).toEqual(reference);
    if (violation) assertViolates(actual, violation);
    else assertHolds(actual);
  });
}

test('real/reference import decisions agree across the full small domain (240 cases)', () => {
  // Three stamps, five content values including differently ordered JSON keys,
  // every existing-row/content/base combination, plus every missing-row case.
  const stamps = ['0', '1', '2'];
  const contents: unknown[] = ['base', 'app', 'external', {a: 1, b: 2}, {b: 2, a: 1}];
  const currentRows = [null, ...stamps.flatMap(updatedAt => contents.map(data => ({updatedAt, data})))];
  let cases = 0;
  for (const current of currentRows) {
    for (const data of contents) {
      for (const base of stamps) {
        expect(mirrorImportDecision(current, data, base)).toBe(referenceImportDecision(current, data, base));
        cases++;
      }
    }
  }
  expect(cases).toBe(240);
});
