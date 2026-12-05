import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, test} from 'vitest';
import {bookHtmlToPage, pageToBookHtml, type PageSnapshot} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {BookMirror} from './mirror';

const snap = (text: string): PageSnapshot => ({
  editorjs: {blocks: [{id: 'b', type: 'paragraph', data: {text}}]},
  names: [],
  values: [],
});

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => {release = resolve;});
  return {promise, release};
}

test('KNOWN VIOLATION M1 reachability probe: natural equal-millisecond writes admit an R-based external edit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ver-m1-natural-'));
  let store = new PageStore(await PgliteDb.create(dir));
  await store.migrate();
  const bound = 400;
  let rounds = 0;
  let hits = 0;
  try {
    const initial = await store.upsertPage({name: 'Natural', data: snap('initial')});
    for (; rounds < bound; rounds++) {
      await store.upsertPage({id: initial.id, name: 'Natural', data: snap(`R-${rounds}`)});
      // This is the snapshot/stamp a flush or external editor can have read.
      const base = (await store.getPage(initial.id))!;
      const written = await store.upsertPage({id: initial.id, name: 'Natural', data: snap(`W-${rounds}`)});
      if (written.updatedAt !== base.updatedAt) continue;
      hits++;
      // The external editor loaded R, then writes its R-based edit after W.
      // No direct SQL, clock patch, or invented base stamp is used here.
      const file = pageToBookHtml({
        id: base.id,
        name: base.name,
        icon: null,
        updatedAt: base.updatedAt,
        data: snap(`R-${rounds} plus external edit`),
      });
      const record = bookHtmlToPage(file)!;
      const copiesBefore = store.copiesMinted;
      const imported = await store.importBookPage(record, record.updatedAt);
      expect(imported.action, 'M1 fixed? Convert this to a preservation check and remove the registry entry.').toBe('updated');
      expect(store.copiesMinted).toBe(copiesBefore);
      expect(JSON.stringify((await store.getPage(initial.id))!.data)).toContain(`R-${rounds} plus external edit`);
      expect(JSON.stringify(imported.page.data)).not.toContain(`W-${rounds}`);
      const persisted = (await store.getPage(initial.id))!;
      await store.close();
      store = new PageStore(await PgliteDb.create(dir));
      expect(await store.getPage(initial.id)).toEqual(persisted);
      rounds++;
      break;
    }
    // Whether two writes share a millisecond depends on the machine: a fast
    // disk collides within a few hundred rounds, a slow CI runner may never.
    // A probabilistic outcome must not gate CI, so a run without a collision
    // says so loudly and passes. When a collision does occur, the assertions
    // above have already checked that the newer write was replaced. The
    // deterministic guard examples live in mirror.conformance.test.ts.
    if (hits === 0) {
      console.warn(
        `[M1] NOT DEMONSTRATED on this run: no natural timestamp collision in ${rounds} rounds ` +
          `(bound ${bound}). This is a reachability probe, not a pass for M1.`,
      );
    } else {
      console.log(`[M1] natural timestamp collision after ${rounds} rounds (bound ${bound}); newer write was replaced.`);
    }
  } finally {
    await store.close();
    await rm(dir, {recursive: true, force: true});
  }
}, 30000);

for (const equalStamp of [false, true]) {
  test(`KNOWN VIOLATION M3-drain drops re-enqueue after getPage (${equalStamp ? 'forced equal' : 'natural different'} stamps)`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ver-drain-'));
    let db = await PgliteDb.create(join(dir, 'db'));
    let store = new PageStore(db);
    await store.migrate();
    const out = join(dir, 'mirror');
    let mirror: BookMirror | undefined;
    const captured = barrier();
    const resumeWrite = barrier();
    try {
      const initial = await store.upsertPage({name: 'Drain', data: snap('initial')});
      mirror = await BookMirror.create({store, dir: out, watch: false, writeDebounceMs: 20});
      await store.upsertPage({id: initial.id, name: 'Drain', data: snap('R')});
      const base = (await store.getPage(initial.id))!;
      const originalGet = store.getPage.bind(store);
      let gateNextRead = true;
      store.getPage = async id => {
        const page = await originalGet(id);
        if (id === initial.id && gateNextRead) {
          gateNextRead = false;
          captured.release();
          await resumeWrite.promise;
        }
        return page;
      };
      mirror.enqueueWrite(initial.id);
      const inFlight = mirror.flush();
      await captured.promise;
      // The first flush holds R while a real app write commits W and enqueues.
      // Wait across the millisecond boundary for the natural-different control.
      while (new Date().toISOString() <= base.updatedAt) {
        await new Promise(resolve => setTimeout(resolve, 1));
      }
      const written = await store.upsertPage({id: initial.id, name: 'Drain', data: snap('W')});
      expect(written.updatedAt).not.toBe(base.updatedAt);
      if (equalStamp) {
        // Only this variant forces a stamp; the dropped enqueue occurs in both.
        await db.query('UPDATE pages SET updated_at = $2 WHERE id = $1', [initial.id, base.updatedAt]);
      }
      mirror.enqueueWrite(initial.id);
      resumeWrite.release();
      await inFlight;
      store.getPage = originalGet;
      const path = join(out, `drain--${initial.id.slice(0, 8)}`, `drain--${initial.id.slice(0, 8)}.html`);
      const disk = async () => bookHtmlToPage(await readFile(path, 'utf8'))!;
      expect((await disk()).data).toEqual(base.data);
      // Exercise the queued debounce and another explicit drain: neither sees W.
      await new Promise(resolve => setTimeout(resolve, 50));
      await mirror.flush();
      expect((await disk()).data, 'M3-drain fixed? Flip to W and remove the registry row.').toEqual(base.data);
      expect(JSON.stringify((await originalGet(initial.id))!.data)).toContain('W');
      await mirror.reconcileAll();
      await mirror.flush();
      expect(JSON.stringify((await disk()).data)).toContain(equalStamp ? 'R' : 'W');
      await mirror.close();
      mirror = undefined;
      await store.close();
      db = await PgliteDb.create(join(dir, 'db'));
      store = new PageStore(db);
      mirror = await BookMirror.create({store, dir: out, watch: false});
      expect(JSON.stringify((await store.getPage(initial.id))!.data)).toContain('W');
      expect(JSON.stringify((await disk()).data)).toContain(equalStamp ? 'R' : 'W');
    } finally {
      resumeWrite.release();
      await mirror?.close();
      await store.close();
      await rm(dir, {recursive: true, force: true});
    }
  }, 20000);
}
