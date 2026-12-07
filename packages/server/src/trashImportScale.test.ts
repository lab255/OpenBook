import {expect, test} from 'vitest';
import {randomUUID} from 'node:crypto';
import {emptyPageSnapshot} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';

for (const mode of ['overwrite', 'copy'] as const) for (const depth of [3, 300]) {
  test(`2000 new pages, ${mode}, depth ${depth}, within 2x main import work`, async () => {
    const db = await PgliteDb.create('memory://');
    try {
      await new PageStore(db).migrate();
      const template = await new PageStore(db).upsertPage({data: emptyPageSnapshot()});
      const ids = Array.from({length: 2000}, () => randomUUID());
      const pages = ids.map((id, i) => ({...template, id, parentId: i === 0 ? null : ids[i < depth ? i - 1 : i % depth]}));
      const samples: number[][] = [[], []];
      for (let run = 0; run < 3; run++) for (const baseline of [true, false]) {
        await db.query('DELETE FROM pages'); await db.query('DELETE FROM import_log');
        const store = new PageStore(db);
        // Main's import loops, without the added trash admission checks. Keep
        // serialization, id remapping, FK writes and import bookkeeping intact.
        if (baseline) {
          Object.defineProperty(store, 'assertPageLiveTx', {value: async () => {}});
          Object.defineProperty(store, 'assertImportedPagesLiveTx', {value: async () => {}});
        }
        const start = performance.now();
        expect((await store.importBundle({mode, pages, databases: []})).created).toBe(2000);
        samples[baseline ? 0 : 1].push(performance.now() - start);
        expect((await new PageStore(db).listPages()).length).toBe(2000);
      }
      const main = Math.min(...samples[0]), current = Math.min(...samples[1]);
      process.stdout.write(`IMPORT SCALE ${JSON.stringify({mode, depth, main, current, samples})}\n`);
      // Current/main measured 0.99–1.12; 2x gives at least 1.5x headroom.
      expect(current).toBeLessThanOrEqual(main * 2);
    } finally {await db.close();}
  }, 120000);
}
