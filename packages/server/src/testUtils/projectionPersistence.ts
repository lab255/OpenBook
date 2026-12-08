import {expect} from 'vitest';
import * as Y from 'yjs';
import type {PageSnapshot} from '@book.dev/sdk';
import type {Db} from '../dbCore';
import {PageStore} from '../store';
import {ServerAuthoritativePersister,docToBlocksJSON,encodeServerBlockDoc,type ServerBlockDoc} from '../collabPersist';

/** Two offline authors, concurrent ingests held at one base-load barrier, both
 * dispatch orders, real durable checkpoint and reload using stored bytes only. */
export async function projectionPersistence(db:Db,reverse:boolean):Promise<void> {
  const store=new PageStore(db),base=new Y.Doc();base.clientID=1;
  const rows=new Y.Array<Y.Map<unknown>>();
  for(const [id,ord] of [['header','z'],['body','a']]) {
    const row=new Y.Map<unknown>();row.set('id',id);row.set('type','row');row.set('props',new Y.Map([['ord',ord]]));
    const cell=new Y.Map<unknown>();cell.set('id',`${id}-cell`);cell.set('type','cell');cell.set('props',new Y.Map([['col','c0']]));cell.set('text',new Y.Text(id));
    const cells=new Y.Array<Y.Map<unknown>>();cells.push([cell]);row.set('children',cells);rows.push([row]);
  }
  const table=new Y.Map<unknown>();table.set('id','table');table.set('type','table');table.set('props',new Y.Map([['col:c0','a']]));table.set('children',rows);
  const canvas=new Y.Map<unknown>();canvas.set('id','canvas');canvas.set('type','canvas');
  const points=new Y.Array<number>();points.push([1,2,51]);
  const shape=new Y.Map<unknown>([['kind','stroke'],['pressureMode','variable'],['points',points]]);
  canvas.set('props',new Y.Map([['shapes',new Y.Map([['s',shape]])]]));base.getArray('blocks').push([table,canvas]);
  // Reproduce an existing old-server snapshot: physical rows, absent arity.
  const old=encodeServerBlockDoc(base);old.blocks[0].children!.reverse();delete (old.blocks[1].props!.shapes as Record<string,Record<string,unknown>>).s.pointArity;
  const page=await store.upsertPage({name:`projection-${reverse}`,data:{editor:'blocks',blockdoc:old} as unknown as PageSnapshot});
  const storedBefore=(await store.getPage(page.id))!.data as unknown as {blockdoc:ServerBlockDoc};
  expect(storedBefore.blockdoc.blocks[0].children![0].id).toBe('header');
  const peers=[10,20].map(id=>{const d=new Y.Doc();Y.applyUpdate(d,Buffer.from(old.update,'base64'));d.clientID=id;return d;});
  const aTable=peers[0].getArray<Y.Map<unknown>>('blocks').get(0);
  (((aTable.get('children') as Y.Array<Y.Map<unknown>>).get(0)).get('props') as Y.Map<unknown>).set('ord','zz');
  const bCanvas=peers[1].getArray<Y.Map<unknown>>('blocks').get(1);
  ((((bCanvas.get('props') as Y.Map<unknown>).get('shapes') as Y.Map<Y.Map<unknown>>).get('s')!.get('points')) as Y.Array<number>).push([3,4,204]);
  let release!:()=>void;const barrier=new Promise<void>(resolve=>release=resolve);
  let checkpoint:ServerBlockDoc|undefined;
  const persister=new ServerAuthoritativePersister({
    loadBase:async()=>{await barrier;return Buffer.from(old.update,'base64');},
    saveDoc:(id,blockdoc,authors)=>{checkpoint=blockdoc;return store.saveServerDoc(id,blockdoc,authors);},debounceMs:60_000,
  });
  try {
    const order=reverse?[...peers].reverse():peers;
    const pending=order.map(doc=>persister.ingest(page.id,Y.encodeStateAsUpdate(doc),'author'));
    release();await Promise.all(pending);await persister.flushAll();
    const saved=(await store.getPage(page.id))!.data as unknown as {blockdoc:ServerBlockDoc};
    expect(saved.blockdoc.blocks[0].children!.map(row=>row.id)).toEqual(['body','header']);
    expect(saved.blockdoc.blocks[1].props).toMatchObject({shapes:{s:{pointArity:3,points:[1,2,51,3,4,204]}}});
    const fresh=new Y.Doc();Y.applyUpdate(fresh,Buffer.from(saved.blockdoc.update,'base64'));
    expect(JSON.stringify(docToBlocksJSON(fresh))).toBe(JSON.stringify(checkpoint!.blocks));
    // JSONB reorders object keys on storage; ordered arrays and values must agree.
    expect(docToBlocksJSON(fresh)).toEqual(saved.blockdoc.blocks);
    expect((fresh.getArray<Y.Map<unknown>>('blocks').get(1).get('props') as Y.Map<unknown>).toJSON()).toMatchObject({shapes:{s:{points:[1,2,51,3,4,204]}}});
    fresh.destroy();
  } finally {await persister.close();peers.forEach(doc=>doc.destroy());base.destroy();}
}
