import {test, expect} from 'vitest';
import * as Y from 'yjs';
import {BLOCK_TYPE_CATALOGUE} from '@book.dev/sdk';
import * as client from '@book.dev/ui/verification';
import * as frozenServer from './testUtils/mainCollabPersist';
import {docToBlocksJSON, encodeServerBlockDoc} from './collabPersist';

type Model = typeof client;
// Canonical JSON: object insertion order is not replicated; array order is.
const wire = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const reload = (doc: Y.Doc) => {const fresh = new Y.Doc();Y.applyUpdate(fresh,Y.encodeStateAsUpdate(doc));return fresh;};

/** Every catalogue type plus nested containers, a keyed table, and raw canvas
 * shapes (arity is intentionally absent in binary, as in the real constructor). */
function fixture(seed: number): Y.Doc {
  const blocks: client.NewBlock[] = BLOCK_TYPE_CATALOGUE.map(({type,nature,richText},i) => ({id:`kind-${i}`,type,
    ...(nature==='text'||richText?{text:[{t:`${type}:${seed}`,a:{b:true}},{t:' tail'}]}:{}),
    props:{fixture:seed,nested:{strings:['a','b'],number:seed%17}},
    ...(nature==='container'?{children:type==='columns'?[{id:`column-${i}`,type:'column',children:[{id:`inner-${i}`,type:'paragraph',text:'nested'}]}]:[{id:`inner-${i}`,type:'paragraph',text:'nested'}]}:{}),
  }));
  blocks.push({id:'T',type:'togglelist',text:'container',children:[{id:'x',type:'paragraph',text:'move me'}]},
    {id:'host',type:'togglelist',children:[]},{...client.makeTable(2+seed%3,2+(seed>>2)%3),id:'table'});
  const doc=client.createSeededDoc(blocks);
  const canvas=client.findBlock(doc,`kind-${BLOCK_TYPE_CATALOGUE.findIndex(b=>b.type==='canvas')}`)!.block;
  const props=canvas.get('props') as Y.Map<unknown>,shapes=new Y.Map<unknown>();props.set('shapes',shapes);
  for(const mode of ['constant','variable'] as const)for(const arity of [undefined,2,3,4]) {
    const id=`${mode}-${arity}`;
    const shape=client.createShape({id,kind:'stroke',pressureMode:mode,pointArity:mode==='variable'?3:2,points:mode==='variable'?[1,2,0,3,4,255]:[1,2,3,4]});
    if(arity!==undefined)shape.set('pointArity',arity);shapes.set(id,shape);
  }
  return doc;
}

function edits(a:Y.Doc,b:Y.Doc,seed:number):void {
  let state=seed;const random=(n:number)=>{state^=state<<13;state^=state>>>17;state^=state<<5;return(state>>>0)%n;};
  const table=client.findBlock(a,'table')!.block;
  const rows=client.tableGrid(table).rows, cols=client.tableColumns(table);
  if(seed%3===0) {
    client.tableMoveRow(a,'table',client.blockId(rows[0]),rows.length-1);
    client.tableMoveColumn(b,'table',cols[0].id,cols.length-1);
  } else if(seed%3===1) {
    client.tableInsertRow(a,'table',1);client.tableInsertColumn(b,'table',1);
  } else {
    const anchor=client.blockId(client.tableGrid(table).cells[0][0]!);
    client.tableSplitCell(a,anchor);client.tableSplitCell(b,anchor);
  }
  for(let step=0;step<4;step++){const doc=step%2?a:b;const grid=client.tableGrid(client.findBlock(doc,'table')!.block);const columns=client.tableColumns(client.findBlock(doc,'table')!.block);
    if(random(2))client.tableMoveRow(doc,'table',client.blockId(grid.rows[random(grid.rows.length)]),random(grid.rows.length));
    else client.tableMoveColumn(doc,'table',columns[random(columns.length)].id,random(columns.length));
  }
  if(seed%5===0){client.moveBlock(a,'table',null,0);client.moveBlock(b,'table','host',0);}
  else if(seed%7===0){const row=client.blockId(rows[0]);client.moveBlock(a,row,'table',0);client.moveBlock(b,row,'table',2);}
  client.moveBlock(a,'T',null,seed%5);client.moveBlock(b,'T','host',0);
  client.blockText(client.findBlock(a,'x')!.block)!.insert(0,'A');
  client.blockText(client.findBlock(b,'x')!.block)!.insert(0,'B');
}

test('projection differential: 3000 all-type documents, both concurrent delivery orders, aliases and persisted reload',async()=>{
  const count=Number(process.env.OPENBOOK_PROJECTION_SEEDS??3000);
  const fixturePath=new URL('../../ui/src/blockeditor/model.ts',import.meta.url).pathname+'?projection-main';
  let mainClient:Model=await import(fixturePath), mainServer:typeof frozenServer=frozenServer;
  if(process.env.OPENBOOK_PROJECTION_BASELINE==='1') {
    const modelPath=new URL('../../ui/src/blockeditor/projectionBaseline.gen.ts',import.meta.url).pathname;mainClient=await import(modelPath);
    const serverPath=new URL('./projectionBaseline.gen.ts',import.meta.url).pathname;mainServer=await import(serverPath);
  }
  const unregister=client.registerPropsProjection('canvas',client.projectCanvas);
  const unregisterMain=mainClient.registerPropsProjection('canvas',client.projectCanvas);
  let oldMismatches=0, checks=0, repairs=0;
  try {
    for(let seed=1;seed<=count;seed++) {
      const base=fixture(seed);
      if(seed%3===2)client.tableMergeCells(base,'table',{top:0,left:0,bottom:1,right:1});
      const a=reload(base),b=reload(base);a.clientID=10;b.clientID=20;
      [a,b].forEach(d=>{d.on('update',(_u:Uint8Array,origin:unknown)=>{if(origin==='block-identity')repairs++;});client.setIdentityRepairWritable(d,seed%2===0);});
      edits(a,b,seed);
      const updates=[Y.encodeStateAsUpdate(a),Y.encodeStateAsUpdate(b)];
      for(const d of [a,b])for(const update of updates)Y.applyUpdate(d,update,'net');
      client.docToJSON(a);client.docToJSON(b);await Promise.resolve();await Promise.resolve();
      const repaired=[Y.encodeStateAsUpdate(a),Y.encodeStateAsUpdate(b)];
      let expected:string|undefined;
      for(const order of [repaired,[...repaired].reverse()]) {
        const canonical=new Y.Doc();for(const update of order)Y.applyUpdate(canonical,update);
        const before=Y.encodeStateAsUpdate(canonical);let writes=0;canonical.on('update',()=>writes++);
        const json=docToBlocksJSON(canonical),actual=wire(json);
        expect(actual,`client seed ${seed}`).toBe(wire(client.docToJSON(canonical)));
        // Independent pre-sharing UI block serializer: does not call the SDK projector.
        expect(actual,`independent UI serializer seed ${seed}`).toBe(wire(client.rootBlocks(canonical).map(client.blockToJSON)));
        expect(actual,`actual main client seed ${seed}`).toBe(wire(mainClient.docToJSON(canonical)));
        if(actual!==wire(mainServer.docToBlocksJSON(canonical)))oldMismatches++;
        if(expected)expect(actual,`delivery order seed ${seed}`).toBe(expected);expected=actual;
        const saved=encodeServerBlockDoc(canonical),fresh=new Y.Doc();Y.applyUpdate(fresh,Buffer.from(saved.update,'base64'));
        expect(wire(docToBlocksJSON(fresh)),`reload seed ${seed}`).toBe(actual);
        await Promise.resolve();await Promise.resolve();expect(writes).toBe(0);expect(Y.encodeStateAsUpdate(canonical)).toEqual(before);
        fresh.destroy();canonical.destroy();checks++;
      }
      a.destroy();b.destroy();base.destroy();
    }
    expect(repairs).toBeGreaterThan(0);
    expect(oldMismatches).toBe(checks);
    process.stdout.write(`PROJECTION_PARITY ${JSON.stringify({seeds:count,checks,types:BLOCK_TYPE_CATALOGUE.length,repairs,oldServerMismatches:oldMismatches})}\n`);
  } finally {unregister();unregisterMain?.();}
},300000);

test('shared projection preserves server degradation and does not write malformed facets',()=>{
  const doc=new Y.Doc();const block=new Y.Map<unknown>();block.set('id','a');block.set('type','paragraph');
  const text=new Y.Text();text.insert(0,'before');text.insertEmbed(6,{image:'x'});text.insert(7,'after');block.set('text',text);
  block.set('props',new Y.Text());block.set('children',new Y.Text());doc.getArray('blocks').push([block,new Y.Text()]);
  const before=Y.encodeStateAsUpdate(doc);expect(wire(client.docToJSON(doc))).toBe(wire(docToBlocksJSON(doc)));
  expect(docToBlocksJSON(doc)).toEqual([{id:'a',type:'paragraph',text:[{t:'before'},{t:'after'}]}]);
  expect(Y.encodeStateAsUpdate(doc)).toEqual(before);doc.destroy();
});


test('unregistered canvas codec now emits the reader discriminator (declared client change)',async()=>{
  const path=new URL('../../ui/src/blockeditor/model.ts',import.meta.url).pathname+'?projection-main';
  const main:Model=await import(path),doc=fixture(1);
  const id=`kind-${BLOCK_TYPE_CATALOGUE.findIndex(b=>b.type==='canvas')}`;
  const old=(JSON.parse(wire(main.docToJSON(doc))) as ReturnType<Model['docToJSON']>).find(b=>b.id===id)!.props!.shapes as Record<string,Record<string,unknown>>;
  const current=client.docToJSON(doc).find(b=>b.id===id)!.props!.shapes as Record<string,Record<string,unknown>>;
  expect(old['variable-undefined'].pointArity).toBeUndefined();
  expect(old['constant-undefined'].pointArity).toBeUndefined();
  expect(current['variable-undefined'].pointArity).toBe(3);
  expect(current['constant-undefined'].pointArity).toBe(2);
  doc.destroy();
});
