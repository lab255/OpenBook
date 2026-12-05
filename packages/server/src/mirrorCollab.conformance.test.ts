import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as Y from 'yjs';
import {expect, test} from 'vitest';
import type {PageSnapshot} from '@book.dev/sdk';
import {exploreSchedules} from '@book.dev/verify';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {ServerAuthoritativePersister, encodeServerBlockDoc} from './collabPersist';

function doc(text: string) {
  const d = new Y.Doc();
  const b = new Y.Map<unknown>();
  b.set('id', 'b');
  b.set('type', 'paragraph');
  b.set('text', new Y.Text(text));
  d.getArray('blocks').push([b]);
  return d;
}
for (const dirty of [true, false]) {
  test(dirty ? 'KNOWN VIOLATION M6 import is overwritten by live document checkpoint; concurrent schedules and reload' : 'M6 fault-removal probe: a clean live document does not checkpoint over import', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ver-m6-'));
    let store = new PageStore(await PgliteDb.create(dir));
    await store.migrate();
    let lost = 0;
    try {
      const result = await exploreSchedules({
        setup: async () => {
          const live = doc('live');
          const external = doc('external');
          const page = await store.upsertPage({name: 'M6', data: {editor: 'blocks', blockdoc: encodeServerBlockDoc(live)} as unknown as PageSnapshot});
          const baseUpdate = Y.encodeStateAsUpdate(live);
          const persister = new ServerAuthoritativePersister({
            loadBase: async () => baseUpdate,
            saveDoc: (id, data, authors) => store.saveServerDoc(id, data, authors), debounceMs: 60000,
          });
          const sv = Y.encodeStateVector(live);
          if (dirty) (live.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0, 'dirty ');
          await persister.ingest(page.id, Y.encodeStateAsUpdate(live, sv), '');
          return {page, live, external, persister, imported: false, clobbered: false};
        },
        tasks: [
          async c => {
            const r = await store.importBookPage({id: c.page.id, name: 'M6', data: {editor: 'blocks', blockdoc: encodeServerBlockDoc(c.external)} as unknown as PageSnapshot}, '9999');
            expect(r.action).toBe('updated');
            c.imported = true;
          },
          async (c, pause) => {
            await pause('checkpoint');
            const imported = c.imported;
            await c.persister.flushAll();
            c.clobbered = imported;
          },
        ],
        check: async c => {
          if (c.clobbered && dirty) {
            expect(JSON.stringify((await store.getPage(c.page.id))!.data)).toContain('dirty live');
            lost++;
          } else {
            expect(JSON.stringify((await store.getPage(c.page.id))!.data)).toContain('external');
          }
        },
        teardown: async c => {
          await c.persister.close();
          c.live.destroy();
          c.external.destroy();
        },
      }, {stopOnFailure: false, settleMs: 1000});
      expect(result.complete).toBe(true);
      expect(result.failures).toEqual([]);
      expect(result.schedules).toBe(3);
      expect(lost, 'M6 fixed? Remove registry entry and invert this test.').toBe(dirty ? 2 : 0);
      console.log(`M6: ${result.schedules} schedules, ${lost} losses`);
      const durable = await store.exportAll();
      await store.close();
      store = new PageStore(await PgliteDb.create(dir));
      expect((await store.exportAll()).pages).toEqual(durable.pages);
    } finally {
      await store.close();
      await rm(dir, {recursive: true, force: true});
    }
  }, 20000);
}
