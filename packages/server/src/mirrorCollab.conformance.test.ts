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
for (const mode of ['binary', 'clean', 'json', 'dirty-loss', 'legacy-replacement-loss', 'replacement-mutation'] as const) {
  const dirty = mode !== 'clean';
  const title = mode === 'legacy-replacement-loss' ? 'KNOWN VIOLATION M6-DIRTY-EVICTION last-holder pending typing is dropped after a foreign old-bundle replacement' : mode === 'dirty-loss' ? 'M6 mirror patch retains pending typing or its preimage in every schedule' : mode === 'binary' ? 'M6 foreign binary mirror patch survives compatible checkpoints; same three schedules and reload'
    : mode === 'clean' ? 'M6 fault-removal probe: a clean live document does not checkpoint over import'
      : mode === 'json' ? 'M6 JSON-only mirror patch survives compatible checkpoints; concurrent schedules and reload'
        : 'M6 mutation probe: old checkpoint replacement erases the foreign binary import';
  test(title, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ver-m6-'));
    let store = new PageStore(await PgliteDb.create(dir));
    await store.migrate();
    let lost = 0, dropped = 0;
    try {
      const result = await exploreSchedules({
        setup: async () => {
          const live = doc('live');
          const external = doc('external');
          const page = await store.upsertPage({name: 'M6', data: {editor: 'blocks', blockdoc: encodeServerBlockDoc(live)} as unknown as PageSnapshot});
          const baseUpdate = Y.encodeStateAsUpdate(live);
          const refused: unknown[] = [];
          const persister = new ServerAuthoritativePersister({
            loadBase: async () => ({update:baseUpdate,rev:page.rev!}),
            saveDoc: async (id, data, authors, expectedRev) => {
              try {
                if (mode === 'replacement-mutation') return (await store.importBookPage({id, name: 'M6', data: {editor: 'blocks', blockdoc: data} as unknown as PageSnapshot}, '9999')).page;
                return await store.saveServerDoc(id, data, authors, expectedRev);
              } catch (error) { refused.push(error); throw error; }
            }, debounceMs: 60000,
          });
          const sv = Y.encodeStateVector(live);
          if (dirty) (live.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0, 'dirty ');
          await persister.ingest(page.id, Y.encodeStateAsUpdate(live, sv), '');
          return {page, live, external, persister, refused, imported: false, clobbered: false};
        },
        tasks: [
          async c => {
            const blockdoc = encodeServerBlockDoc(c.external);
            if (mode === 'json') delete (blockdoc as {update?: string}).update;
            const input={id:c.page.id,name:'M6',data:{editor:'blocks',blockdoc} as unknown as PageSnapshot};
            const r = mode==='legacy-replacement-loss'?{action:'updated',page:await store.upsertPage(input)}:await store.importBookPage(input, '9999');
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
          if (c.clobbered && mode === 'replacement-mutation') {
            expect(JSON.stringify((await store.getPage(c.page.id))!.data)).toContain('dirty live');
            lost++;
          } else {
            expect(JSON.stringify((await store.getPage(c.page.id))!.data)).toContain('external');
          }
          if(mode==='binary'||mode==='json'||mode==='dirty-loss') {
            expect(c.refused).toEqual([]);
            if(c.clobbered)expect(JSON.stringify((await store.getPage(c.page.id))!.data)).toContain('dirty ');
            if(mode==='dirty-loss') {
              const versions=await store.listPageVersions(c.page.id);
              const states=[(await store.getPage(c.page.id))!.data,...await Promise.all(versions.map(async v=>(await store.getPageVersion(c.page.id,v.id))!.data))];
              expect(states.some(data=>JSON.stringify(data).includes('dirty '))).toBe(true);
            }
          }
          if (mode === 'legacy-replacement-loss' && c.clobbered) {
            expect(c.refused).not.toHaveLength(0);
            expect(c.refused[0]).toMatchObject({reason: 'stale-base'});
            const attempts = c.refused.length;
            await c.persister.flushAll();
            expect(c.refused.length).toBe(attempts); // valid replacement drops the foreign cache
            expect(c.persister.size()).toBe(0);
            if (mode === 'legacy-replacement-loss') {
              // Simulate the originating client already gone: the persister
              // was the last holder. Neither page nor version history retains it.
              const persisted = (await store.getPage(c.page.id))!;
              expect(JSON.stringify(persisted.data)).not.toContain('dirty live');
              const versions = await store.listPageVersions(c.page.id);
              for (const version of versions) expect(JSON.stringify((await store.getPageVersion(c.page.id,version.id))!.data)).not.toContain('dirty live');
              dropped++;
            }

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
      expect(lost).toBe(mode === 'replacement-mutation' ? 2 : 0);
      expect(dropped).toBe(mode === 'legacy-replacement-loss' ? 2 : 0);
      if (mode === 'replacement-mutation') expect(() => expect(lost).toBe(0)).toThrow();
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
