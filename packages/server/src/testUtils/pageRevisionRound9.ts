import {registerRound10Tests} from './pageRevisionRound10';
import {beforeAll, afterAll, test, expect} from 'vitest';
import * as Y from 'yjs';
import {emptyPageSnapshot, snapshotText, guestPrincipal} from '@book.dev/sdk';
import {PageStore} from '../store';
import type {Db} from '../dbCore';
import {encodeServerBlockDoc} from '../collabPersist';

export function registerRound9Tests(make: () => Promise<{db: Db; destroy: () => Promise<void>}>) {
  registerRound10Tests(make);
  let db: Db, store: PageStore, fixture: Awaited<ReturnType<typeof make>>;
  beforeAll(async () => { fixture = await make(); db = fixture.db; store = new PageStore(db); await store.migrate(); });
  afterAll(async () => fixture.destroy());
  const json = (text: string) => ({...emptyPageSnapshot(), editor:'blocks' as const,
    blockdoc:{v:1, blocks:[{id:`p-${text}`, type:'paragraph', text:[{t:text}]}]}});
  const shift = async (id: string, seconds: number) => {
    await db.query('UPDATE page_versions SET created_at=created_at-($2::int*interval \'1 second\'), protected_until=protected_until-($2::int*interval \'1 second\') WHERE page_id=$1', [id, seconds]);
  };
  test.each([{seconds:20,restore:false},{seconds:46,restore:false},{seconds:20,restore:true}])('R9-F1/F3 documented retention trade-off: automatic captures $seconds seconds apart, restore=$restore', async ({seconds,restore}) => {
    const {PageStore: MainStore} = await import('virtual:revision-main-store');
    for (const [variant, Store] of [['main', MainStore], ['head', PageStore]] as const) {
      const active = new Store(db);
      let page = await active.upsertPage({data:json('base')});
      await db.query('INSERT INTO page_versions(id,page_id,data,created_at) SELECT gen_random_uuid(),$1,$2::jsonb,now()-(n*interval \'12 hours\') FROM generate_series(1,55) n', [page.id, JSON.stringify(page.data)]);
      const type = async (value: string) => { const current = (await active.getPage(page.id))!; page = await active.upsertPage({...current, data:json(value), expectedRev:current.rev}); };
      const legacy = async (value: string) => { await active.upsertPage({id:page.id, data:{...emptyPageSnapshot(), editorjs:{blocks:[{id:`e-${value}`, type:'paragraph', data:{text:value}}]}}}); };
      await type('VALUABLE1'); await shift(page.id,120); await legacy('legacy1');
      await type('VALUABLE2');
      if (restore) {
        await shift(page.id,10);
        const versions = await active.listPageVersions(page.id,1000), target = versions[versions.length-1];
        if (variant === 'head') await active.restorePageVersion(page.id,target.id);
        else {
          const before = (await active.getPage(page.id))!, version = (await active.getPageVersion(page.id,target.id))!;
          await active.upsertPage({...before,data:version.data},undefined,{captureMode:'force'});
        }
        await type('VALUABLE3'); await shift(page.id,10); await legacy('legacy3');
      } else { await shift(page.id,seconds); await legacy('legacy2'); }
      await shift(page.id,90); await type('later'); await active.prunePageVersions();
      const history = await Promise.all((await active.listPageVersions(page.id,1000)).map(v => active.getPageVersion(page.id,v.id)));
      const values = history.map(v => snapshotText(v!.data));
      expect(values.includes('VALUABLE1')).toBe(seconds === 46 || variant === 'main');
      expect(values.includes('VALUABLE2')).toBe(restore || seconds === 46 || variant === 'head');
      if (restore) expect(values.includes('VALUABLE3')).toBe(variant === 'head');
      expect(history.length).toBe(50);
      const retained = history.find(v => snapshotText(v!.data) === (seconds === 46 || variant === 'main' ? 'VALUABLE1' : 'VALUABLE2'))!;
      await active.upsertPage({...page, data:retained!.data, expectedRev:undefined}, undefined, {captureMode:'force'});
      expect(snapshotText((await new Store(db).getPage(page.id))!.data)).toBe(snapshotText(retained!.data));
    }
  });
  const writers = ['binary-rev','binary-old','binary-marker','replace','serverDoc','apply','http-apply','json-rev','json-legacy'] as const;
  test.each(['object','string'].flatMap(shape => writers.map(writer => ({shape,writer}))))('R9-F4 corrupt binary heals non-array $shape blocks via $writer', async ({shape,writer}) => {
    let page = await store.upsertPage({data:json('base')});
    const data = {...page.data, blockdoc:{v:1, update:btoa('corrupt!'), blocks:shape === 'object' ? {a:1} : 'invalid'}};
    await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1', [page.id,JSON.stringify(data)]);
    page = (await store.getPage(page.id))!;
    const incoming = new Y.Doc(); incoming.clientID = 90;
    const block = new Y.Map<unknown>(); block.set('id','t'); block.set('type','paragraph'); block.set('text',new Y.Text('TYPING')); incoming.getArray('blocks').push([block]);
    const encoded = encodeServerBlockDoc(incoming), update = Y.encodeStateAsUpdate(incoming); incoming.destroy();
    const snapshot = {...emptyPageSnapshot(), editor:'blocks' as const, blockdoc:encoded};
    if (writer === 'serverDoc') await store.saveServerDoc(page.id,encoded,new Map(),page.rev);
    else if (writer === 'apply') expect(await store.applyPageUpdate(page.id,update,guestPrincipal())).not.toBe('stale');
    else if (writer === 'http-apply') {
      const {createApp} = await import('../app');
      const response = await createApp(store).request(`/api/pages/${page.id}/updates/apply`, {method:'POST',headers:{'Content-Type':'application/json','X-OpenBook-Client':'1'},body:JSON.stringify({update:Buffer.from(update).toString('base64'),clientId:90})});
      expect(response.status).toBe(204);
    } else await store.upsertPage({...page, data:writer.startsWith('json') ? json('TYPING') : snapshot,
      expectedRev:writer === 'binary-old' || writer === 'binary-marker' || writer === 'json-legacy' ? undefined : page.rev,
      revisionAware:writer === 'binary-marker', replace:writer === 'replace'});
    const durable = (await new PageStore(db).getPage(page.id))!, reload = new Y.Doc();
    try { Y.applyUpdate(reload,Buffer.from((durable.data.blockdoc as {update:string}).update,'base64')); expect(snapshotText({...durable.data,blockdoc:encodeServerBlockDoc(reload)})).toContain('TYPING'); }
    finally { reload.destroy(); }
  });
}
