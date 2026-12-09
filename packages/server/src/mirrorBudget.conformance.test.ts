import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect, test} from 'vitest';
import {bookHtmlToPage} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {BookMirror, WriteBudgetError} from './mirror';
import {drainSnapshot, latch, mirrorInternals} from './testUtils/mirrorDrain';

for (const durableEnqueue of [false, true]) {
  for (const equalStamp of [false, true]) {
    for (const closeFirst of [false, true]) {
      test(`${equalStamp && !durableEnqueue ? 'KNOWN VIOLATION M3-SHUTDOWN-DEFER' : 'M3 budget deferral recovers'}: durableEnqueue=${durableEnqueue}, equalStamp=${equalStamp}, closeFirst=${closeFirst}`, async () => {
        const dir = await mkdtemp(join(tmpdir(), 'mirror-budget-'));
        let db = await PgliteDb.create(join(dir, 'db'));
        let store = new PageStore(db);
        await store.migrate();
        const out = join(dir, 'book');
        const logs: string[] = [];
        let mirror: BookMirror | undefined;
        const entered = latch(), resume = latch();
        try {
          const page = await store.upsertPage({name: 'Budget', data: drainSnapshot('base')});
          mirror = await BookMirror.create({store, dir: out, watch: false,
            writeBudget: {writes: durableEnqueue ? 20 : 22, intervalMs: 60_000}, writeDebounceMs: 60_000,
            log: line => logs.push(line)});
          const internal = mirrorInternals(mirror);
          const path = join(out, `budget--${page.id.slice(0, 8)}`, `budget--${page.id.slice(0, 8)}.html`);
          // Exhaust the real budget, not a patched counter. Every explicit failure
          // remains visible. The journal eventually fails under the same budget.
          let tripped = false;
          for (let i = 1; i <= 30 && !tripped; i++) {
            await store.upsertPage({id: page.id, name: 'Budget', data: drainSnapshot(`churn-${i}`)});
            mirror.enqueueWrite(page.id);
            await internal.statePersist; // deterministic journal-before-file budget accounting
            try {await mirror.flush();} catch (error) {
              expect(error).toBeInstanceOf(WriteBudgetError);
              tripped = true;
            }
          }
          expect(tripped).toBe(true);
          await internal.statePersist;
          const journal = JSON.parse(await readFile(join(out, '.openbook-mirror.json'), 'utf8'));
          const baselineFile = await readFile(path, 'utf8');
          expect(journal.pending[page.id]).toBe(durableEnqueue ? 'write' : undefined);
          await store.upsertPage({id: page.id, name: 'Budget', data: drainSnapshot('last-accepted')});
          const baseStamp = journal.index[page.id].updatedAt as string;
          await db.query('UPDATE pages SET updated_at = $2 WHERE id = $1', [
            page.id, equalStamp ? baseStamp : new Date(Date.parse(baseStamp) + 1000).toISOString(),
          ]);
          mirror.enqueueWrite(page.id);
          const originalGet = store.getPage.bind(store);
          store.getPage = async id => {
            const row = await originalGet(id);
            entered.release();
            await resume.promise;
            return row;
          };
          // Both calls overlap at the real read. Force each to own the flight once.
          let explicit: Promise<void>;
          let closing: Promise<void>;
          if (closeFirst) {
            closing = mirror.close();
            await entered.promise;
            explicit = mirror.flush();
          } else {
            explicit = mirror.flush();
            await entered.promise;
            closing = mirror.close();
          }
          const rejection = expect(explicit).rejects.toBeInstanceOf(WriteBudgetError);
          resume.release();
          await Promise.all([closing, rejection]);
          store.getPage = originalGet;
          expect(internal.pending.has(page.id)).toBe(true);
          expect(logs.some(line => line.includes('shutdown deferred pending work'))).toBe(true);
          expect(await readFile(path, 'utf8')).toBe(baselineFile);
          await store.close();
          db = await PgliteDb.create(join(dir, 'db'));
          store = new PageStore(db);
          expect(JSON.stringify((await store.getPage(page.id))!.data)).toContain('last-accepted');
          const boot = await BookMirror.create({store, dir: out, watch: false});
          try {
            const disk = bookHtmlToPage(await readFile(path, 'utf8'))!;
            if (equalStamp && !durableEnqueue) {
              expect(JSON.stringify(disk.data), 'M3-SHUTDOWN-DEFER disappeared: convert this residual guard').not.toContain('last-accepted');
            } else expect(JSON.stringify(disk.data)).toContain('last-accepted');
          } finally {await boot.close();}
        } finally {
          resume.release();
          if (mirror && !mirrorInternals(mirror).closed) await mirror.close();
          await store.close();
          await rm(dir, {recursive: true, force: true});
        }
      }, 60_000);
    }
  }
}

for (const equalStamp of [false, true]) {
  test(`${equalStamp ? 'KNOWN VIOLATION M3-SHUTDOWN-DEFER' : 'shutdown I/O deferral recovers'}: ENOSPC blocks file and journal, equalStamp=${equalStamp}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mirror-io-defer-'));
    let db = await PgliteDb.create(join(dir, 'db'));
    let store = new PageStore(db);
    await store.migrate();
    const out = join(dir, 'book');
    let mirror: BookMirror | undefined;
    try {
      const page = await store.upsertPage({name: 'Disk', data: drainSnapshot('base')});
      mirror = await BookMirror.create({store, dir: out, watch: false, writeDebounceMs: 60_000});
      const internal = mirrorInternals(mirror);
      const journal = JSON.parse(await readFile(join(out, '.openbook-mirror.json'), 'utf8'));
      const path = join(out, journal.index[page.id].path);
      await store.upsertPage({id: page.id, name: 'Disk', data: drainSnapshot('accepted')});
      // Controlled stamp is the only way boot cannot infer the committed change.
      await db.query('UPDATE pages SET updated_at = $2 WHERE id = $1', [page.id,
        equalStamp ? journal.index[page.id].updatedAt
          : new Date(Date.parse(journal.index[page.id].updatedAt) + 1000).toISOString()]);
      internal.atomicWrite = async () => {throw Object.assign(new Error('disk full'), {code: 'ENOSPC'});};
      mirror.enqueueWrite(page.id);
      await internal.statePersist;
      await mirror.close();
      expect(internal.pending.has(page.id)).toBe(true);
      expect(JSON.stringify(bookHtmlToPage(await readFile(path, 'utf8'))!.data)).toContain('base');
      await store.close();
      db = await PgliteDb.create(join(dir, 'db'));
      store = new PageStore(db);
      expect(JSON.stringify((await store.getPage(page.id))!.data)).toContain('accepted');
      const boot = await BookMirror.create({store, dir: out, watch: false});
      try {
        const disk = JSON.stringify(bookHtmlToPage(await readFile(path, 'utf8'))!.data);
        expect(disk).toContain(equalStamp ? 'base' : 'accepted');
      } finally {await boot.close();}
    } finally {
      if (mirror && !mirrorInternals(mirror).closed) await mirror.close();
      await store.close();
      await rm(dir, {recursive: true, force: true});
    }
  }, 60_000);
}
