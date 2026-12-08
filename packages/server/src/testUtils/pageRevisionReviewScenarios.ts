import {expect} from 'vitest';
import * as Y from 'yjs';
import {canonicalJson, emptyPageSnapshot, type PageSnapshot} from '@book.dev/sdk';
import {createDoc, createSeededDoc, encodeSnapshot, decodeSnapshot, docToJSON, findBlock, blockText, makeTable, tableMoveRow, moveBlock, registerPropsConstructor, registerPropsProjection} from '@book.dev/ui/verification';
import {constructCanvasProps, projectCanvas} from '../../../ui/src/blockeditor/canvas/schema';
import {PageStore} from '../store';
import type {Db} from '../dbCore';
import {racePageWrites} from './pageRevisionScenarios';

type Blocks = ReturnType<typeof encodeSnapshot>['blocks'];
const snap = (doc: Y.Doc) => ({...emptyPageSnapshot(), editor: 'blocks', blockdoc: encodeSnapshot(doc)});
const clone = (doc: Y.Doc) => {const copy = new Y.Doc(); Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc)); return copy;};
const visit = (blocks: Blocks, id: string): Blocks[number] | undefined => {
  for (const block of blocks) {if (block.id === id) return block; const found = visit(block.children ?? [], id); if (found) return found;}
  return undefined;
};
const patch = (data: PageSnapshot, operation: number, serial: number): PageSnapshot => {
  const blocks = structuredClone((data.blockdoc as ReturnType<typeof encodeSnapshot>).blocks);
  const index = blocks.findIndex(block => block.id === 'a');
  switch (operation) {
  case 0: blocks.splice(index, 1); break;
  case 1: blocks.splice(blocks.findIndex(block => block.id === 'c'), 1); break;
  case 2: blocks.splice(1, 0, {id: `added-${serial}`, type: 'paragraph', text: [{t: 'tool'}]}); break;
  case 3: blocks.push(...blocks.splice(index, 1)); break;
  case 4: visit(blocks, 'group')!.children!.push(...blocks.splice(index, 1)); break;
  case 5: blocks.push(...visit(blocks, 'group')!.children!.splice(0, 1)); break;
  case 6: visit(blocks, 'other-group')!.children!.push(...visit(blocks, 'group')!.children!.splice(0, 1)); break;
  case 7: visit(blocks, 'a')!.text = [{t: 'tool a'}]; break;
  }
  return {...data, blockdoc: {v: 1, blocks}};
};

/** Real CAS/union race in both orders. The typed block is outside the changed subtree. */
export async function keyedJsonFuzz(db: Db, count: number, participants: Db[] = [db, db]): Promise<void> {
  const store = new PageStore(db);
  for (let seed = 0; seed < count; seed++) {
    const operation = seed % 8, nested = operation === 5 || operation === 6;
    const doc = createDoc([
      ...(!nested ? [{id: 'a', type: 'paragraph', text: 'a'}] : []),
      ...['b', 'c', 'd', 'e'].map(id => ({id, type: 'paragraph', text: id})),
      {id: 'group', type: 'group', children: nested ? [{id: 'a', type: 'paragraph', text: 'a'}, {id: 'inside', type: 'paragraph', text: 'inside'}] : []},
      {id: 'other-group', type: 'group', children: []},
    ]);
    const peer = clone(doc), targets = operation === 1 ? ['b', 'd', 'e'] : ['b', 'c', 'd', 'e'];
    const target = targets[Math.floor(seed / 8) % targets.length], typed = ` typed-${seed}`;
    blockText(findBlock(peer, target)!.block)!.insert(1, typed);
    const initial = snap(doc), submitted = patch(initial, operation, seed);
    const expected = structuredClone((submitted.blockdoc as ReturnType<typeof encodeSnapshot>).blocks);
    visit(expected, target)!.text = [{t: target + typed}];
    for (const first of [0, 1]) {
      const page = await store.upsertPage({data: initial});
      const outcomes = await racePageWrites(participants, [
        {...page, data: submitted, expectedRev: page.rev}, {...page, data: snap(peer), expectedRev: page.rev},
      ], first);
      expect(outcomes[1].status).toBe('fulfilled');
      if (outcomes[0].status === 'rejected') {
        expect(outcomes[0].reason).toMatchObject({reason: 'stale-base'});
        const current = (await store.getPage(page.id))!;
        await store.upsertPage({...current, data: patch(current.data, operation, seed), expectedRev: current.rev});
      }
      const loaded = (await new PageStore(db).getPage(page.id))!, fresh = decodeSnapshot(loaded.data.blockdoc as ReturnType<typeof encodeSnapshot>);
      try {
        expect(canonicalJson(docToJSON(fresh)), `JSON operation ${operation}, seed ${seed}, first ${first}`).toBe(canonicalJson(expected));
        expect(canonicalJson((loaded.data.blockdoc as ReturnType<typeof encodeSnapshot>).blocks)).toBe(canonicalJson(docToJSON(fresh)));
      } finally {fresh.destroy();}
    }
    doc.destroy(); peer.destroy();
  }
  process.stdout.write(JSON.stringify({probe: 'keyed JSON race', sessions: count, orders: 2 * count, losses: 0}) + '\n');
}

/** Canvas pressure/arity and table moves pass the real store union in both orders. */
export async function projectionUnionFuzz(db: Db, count: number, participants: Db[] = [db, db]): Promise<void> {
  registerPropsConstructor('canvas', constructCanvasProps); const unregister = registerPropsProjection('canvas', projectCanvas);
  const store = new PageStore(db);
  try {for (let seed = 0; seed < count; seed++) {
    const variable = seed % 2 === 1;
    const doc = createSeededDoc([{...makeTable(2 + seed % 3, 2), id: 'table'},
      {id: 'canvas', type: 'canvas', props: {shapes: {stroke: {id: 'stroke', kind: 'stroke', pressureMode: variable ? 'variable' : 'constant', pointArity: variable ? 3 : 2, points: variable ? [seed, 1, seed % 256, 2, 3, 255] : [seed, 1, 2, 3]}, rect: {id: 'rect', kind: 'rect', pressureMode: 'constant', pointArity: 2, points: []}}}},
      {id: 'delete', type: 'paragraph', text: 'delete me'}, {id: 'text', type: 'paragraph', text: 'base'}]);
    const a = clone(doc), b = clone(doc), expected = clone(doc), initial = snap(doc);
    const table = initial.blockdoc.blocks[0]; tableMoveRow(a, 'table', table.children!.at(-1)!.id, 0);
    a.getArray('blocks').delete(2, 1);
    blockText(findBlock(b, 'text')!.block)!.insert(4, ` peer-${seed}`);
    const shapes = (findBlock(b, 'canvas')!.block.get('props') as Y.Map<unknown>).get('shapes') as Y.Map<Y.Map<unknown>>;
    shapes.get('stroke')!.set('x', seed + 10);
    for (const peer of [a, b]) Y.applyUpdate(expected, Y.encodeStateAsUpdate(peer));
    for (const first of [0, 1]) {
      const page = await store.upsertPage({data: initial});
      const results = await racePageWrites(participants, [a, b].map(peer => ({...page, data: snap(peer), expectedRev: page.rev})), first);
      expect(results.every(result => result.status === 'fulfilled')).toBe(true);
      await store.upsertPage({...page, data: initial, expectedRev: page.rev}); // stale capture cannot resurrect the deletion
      const loaded = (await new PageStore(db).getPage(page.id))!, fresh = decodeSnapshot(loaded.data.blockdoc as ReturnType<typeof encodeSnapshot>);
      try {
        expect(canonicalJson((loaded.data.blockdoc as ReturnType<typeof encodeSnapshot>).blocks)).toBe(canonicalJson(docToJSON(expected)));
        expect(canonicalJson(docToJSON(fresh))).toBe(canonicalJson(docToJSON(expected)));
      } finally {fresh.destroy();}
    }
    for (const peer of [doc, a, b, expected]) peer.destroy();
  }} finally {unregister();}
  process.stdout.write(JSON.stringify({probe: 'projection union race', sessions: count, orders: 2 * count, losses: 0}) + '\n');
}

/** The owner-accepted boundary: typing inside a moved subtree follows client moveBlock. */
export async function movedSubtreeParity(db: Db): Promise<void> {
  const store = new PageStore(db), base = createDoc([{id: 'a', type: 'paragraph', text: 'a'}, ...['b', 'c', 'd'].map(id => ({id, type: 'paragraph', text: id}))]);
  const typed = clone(base), moved = clone(base);
  try {
    blockText(findBlock(typed, 'a')!.block)!.insert(1, ' concurrent');
    moveBlock(moved, 'a', null, 4); Y.applyUpdate(moved, Y.encodeStateAsUpdate(typed));
    for (const first of [0,1]) {
      const page = await store.upsertPage({data: snap(base)});
      const outcomes = await racePageWrites([db,db],[
        {...page,data:patch(page.data,3,0),expectedRev:page.rev},
        {...page,data:snap(typed),expectedRev:page.rev},
      ],first);
      let expected = moved;
      if (outcomes[0].status==='rejected') {
        const current=(await store.getPage(page.id))!;
        await store.upsertPage({...current,data:patch(current.data,3,0),expectedRev:current.rev});
        // A CAS retry sees the typing before performing the client-equivalent move.
        expected=clone(typed);moveBlock(expected,'a',null,4);
      }
      const fresh=decodeSnapshot((await new PageStore(db).getPage(page.id))!.data.blockdoc as ReturnType<typeof encodeSnapshot>);
      try {expect(docToJSON(fresh)).toEqual(docToJSON(expected));expect(blockText(findBlock(fresh,'a')!.block)!.toString()).toBe(first===0?'a':'a concurrent');}
      finally {fresh.destroy();if(expected!==moved)expected.destroy();}
    }
  } finally {base.destroy();typed.destroy();moved.destroy();}
}


/** An upgraded store must materialize pre-upgrade JSON rows, not only new pages. */
export async function priorJsonSeedRace(db: Db, participants: Db[] = [db,db]): Promise<void> {
  const store=new PageStore(db);
  for(const first of [0,1]) {
    const raw={...emptyPageSnapshot(),editor:'blocks',blockdoc:{v:1,blocks:[{id:'a',type:'paragraph',text:[{t:'base'}]}]}};
    const created=await store.upsertPage({data:raw});
    await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[created.id,JSON.stringify(raw)]);
    const page=(await store.getPage(created.id))!;
    const {seedJsonPage}=await import('../../../ui/src/blockeditor/jsonSeed');
    const peer=await seedJsonPage(page.id,page.data,page.contentEpoch);
    try {
      blockText(findBlock(peer,'a')!.block)!.insert(4,' typed');
      const append=(data:PageSnapshot)=>({...data,blockdoc:{v:1,blocks:[...(data.blockdoc as ReturnType<typeof encodeSnapshot>).blocks,{id:'agent',type:'paragraph',text:[{t:'agent append'}]}]}});
      const results=await racePageWrites(participants,[{...page,data:append(page.data),expectedRev:page.rev},{...page,data:snap(peer),expectedRev:page.rev}],first);
      expect(results[1].status).toBe('fulfilled');
      if(results[0].status==='rejected') {const latest=(await store.getPage(page.id))!;await store.upsertPage({...latest,data:append(latest.data),expectedRev:latest.rev});}
      const loaded=(await new PageStore(db).getPage(page.id))!,fresh=decodeSnapshot(loaded.data.blockdoc as ReturnType<typeof encodeSnapshot>);
      try {expect(blockText(findBlock(fresh,'a')!.block)!.toString()).toBe('base typed');expect(blockText(findBlock(fresh,'agent')!.block)!.toString()).toBe('agent append');}
      finally {fresh.destroy();}
    } finally {peer.destroy();}
  }
  // A purged id retains its ordering watermark on both backends.
  const old=await store.upsertPage({data:emptyPageSnapshot()});await store.renamePage(old.id,'renamed');
  await store.deletePage(old.id);const [removed]=await db.query<{rev:number}>('SELECT rev FROM pages WHERE id=$1',[old.id]);await store.purgePage(old.id);
  const reused=await store.upsertPage({id:old.id,data:emptyPageSnapshot()});expect(reused.rev).toBeGreaterThan(Number(removed.rev));
  expect((await new PageStore(db).getPage(old.id))!.rev).toBe(reused.rev);
}

/** Legacy EditorJS remains a visible replacement, never an unfenced binary base. */
export async function legacyJsonFirstBinaryRace(db:Db, participants:Db[]=[db,db]):Promise<void> {
  const {appendTextToSnapshot}=await import('@book.dev/sdk');
  const store=new PageStore(db);
  for(const first of [0,1]) {
    const legacy={...emptyPageSnapshot(),editorjs:{blocks:[{id:'a',type:'paragraph',data:{text:'base'}}]}};
    const page=await store.upsertPage({data:legacy});
    const local=createSeededDoc([{id:'a',type:'paragraph',text:'base'}],`mig-${page.id}`);
    try {
      blockText(findBlock(local,'a')!.block)!.insert(4,' local typing');
      const tool=appendTextToSnapshot(legacy,'agent append');
      const outcomes=await racePageWrites(participants,[{...page,data:tool,expectedRev:page.rev},{...page,data:snap(local),expectedRev:page.rev}],first);
      if(first===0) {
        expect(outcomes[0].status).toBe('fulfilled');
        expect(outcomes[1]).toMatchObject({status:'rejected',reason:{reason:'stale-base'}});
        const durable=(await new PageStore(db).getPage(page.id))!;
        expect(durable.contentEpoch).toBe(durable.rev);
        expect(JSON.stringify(durable.data)).toContain('agent append');
        // This deliberately remains local until the user exports/reloads/reapplies.
        expect(blockText(findBlock(local,'a')!.block)!.toString()).toBe('base local typing');
      } else {
        expect(outcomes[1].status).toBe('fulfilled');
        expect(outcomes[0]).toMatchObject({status:'rejected',reason:{reason:'stale-base'}});
        const fresh=(await store.getPage(page.id))!;
        await store.upsertPage({...fresh,data:appendTextToSnapshot(fresh.data,'agent append'),expectedRev:fresh.rev});
        const durable=(await new PageStore(db).getPage(page.id))!;
        expect(JSON.stringify(durable.data)).toContain('agent append');expect(JSON.stringify(durable.data)).toContain('base local typing');
      }
    } finally {local.destroy();}
  }
  const data={...emptyPageSnapshot(),editorjs:{blocks:[{id:'a',type:'paragraph',data:{text:'same'}}]}};
  const page=await store.upsertPage({data});
  const renamed=await store.upsertPage({...page,name:'metadata only',expectedRev:page.rev});
  expect(renamed.contentEpoch).toBe(page.contentEpoch);
  await store.updateInstanceConfig({requireJsonRevision:true});
  try {await expect(store.upsertPage({...renamed,data:appendTextToSnapshot(data,'legacy')})).rejects.toMatchObject({reason:'revision-required'});}
  finally {await store.updateInstanceConfig({requireJsonRevision:false});}
}
