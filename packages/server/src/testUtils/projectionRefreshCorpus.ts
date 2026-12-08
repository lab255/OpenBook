import * as Y from 'yjs';
import type {PageSnapshot} from '@book.dev/sdk';
import * as client from '@book.dev/ui/verification';
import {encodeServerBlockDoc} from '../collabPersist';
import {encodeServerBlockDoc as oldEncode} from './mainCollabPersist';

export const clone=<T>(value:T):T=>JSON.parse(JSON.stringify(value));
export const canonical=(value:unknown):string=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(k=>[k,item[k]])):item);
export function largeProjectionPage():Y.Doc {
  return client.createSeededDoc([
    ...Array.from({length:4699},(_,i)=>({id:`p${i}`,type:'paragraph' as const,text:`Paragraph ${i}: steady-state projection cost`})),
    {...client.makeTable(50,5),id:'table'},
  ]);
}
export const pairKinds=['old','correct','cell','paragraph','prop','ord','extra','deleted-row','hand-order','dropped-binary','corrupt-binary','newer-binary','pending-binary','old','old','correct'] as const;
export function refreshPair(seed:number):{data:PageSnapshot;kind:typeof pairKinds[number]} {
  let state=seed;
  const random=(n:number)=>{state^=state<<13;state^=state>>>17;state^=state<<5;return(state>>>0)%n;};
  const table=client.makeTable(2+random(5),2+random(4));table.id='table';
  table.children!.forEach((row,r)=>{row.id=`row${r}`;row.children!.forEach((cell,c)=>{cell.id=`cell${r}-${c}`;cell.text=`cell ${seed}/${r}/${c}`;});});
  const doc=client.createSeededDoc([{id:'p',type:'paragraph',text:`paragraph ${seed}`},{id:'nested',type:'togglelist',children:[table]}]);doc.clientID=10;
  // Keyed reorders, legacy layouts, gaps and spans, including concurrent edits.
  const mode=random(7),block=client.findBlock(doc,'table')!.block;
  if(mode===0)client.tableMoveRow(doc,'table','row0',table.children!.length-1);
  else if(mode===1)client.tableMoveColumn(doc,'table',client.tableColumns(block)[0].id,table.children![0].children!.length-1);
  else if(mode===2)client.tableMergeCells(doc,'table',{top:0,left:0,bottom:1,right:1});
  else if(mode===3) {
    const peer=new Y.Doc();Y.applyUpdate(peer,Y.encodeStateAsUpdate(doc));peer.clientID=20;
    client.tableInsertRow(doc,'table',1);client.tableInsertColumn(peer,'table',1);
    Y.applyUpdate(doc,Y.encodeStateAsUpdate(peer));peer.destroy();
  } else if(mode===4) {
    const cell=client.findBlock(doc,'cell0-0')!.block;
    (cell.get('props') as Y.Map<unknown>).set('colspan',1);
  } else if(mode===5) {
    const props=block.get('props') as Y.Map<unknown>;
    for(const key of [...props.keys()])if(key.startsWith('col:'))props.delete(key);
  }
  // An unregistered-codec client can serialize raw canvas props next to a table.
  // These are arbitrary stored pairs, not claims that main server saved canvas.
  if(seed%11===0) {
    const shape=new Y.Map<unknown>([['kind','stroke'],['pressureMode','variable'],['points',Y.Array.from([1,2,128])]]);
    doc.getArray('blocks').push([new Y.Map<unknown>([['id','canvas'],['type','canvas'],['props',new Y.Map([['shapes',new Y.Map([['s',shape]])]])]])]);
  }
  let blocks=clone(oldEncode(doc).blocks),update=encodeServerBlockDoc(doc).update;
  const kind=pairKinds[(seed-1)%pairKinds.length];
  if(kind==='correct')blocks=encodeServerBlockDoc(doc).blocks;
  const rows=blocks[1].children![0].children!;
  if(kind==='cell')rows[0].children![0].text=[{t:'JSON-only edit'}];
  if(kind==='paragraph')blocks[0].text=[{t:'JSON-only edit'}];
  if(kind==='prop')rows[0].children![0].props={...rows[0].children![0].props,bg:'JSON-only'};
  if(kind==='ord')rows[0].props={...rows[0].props,ord:'JSON-only'};
  if(kind==='extra')blocks.push({id:'extra',type:'paragraph',text:[{t:'JSON-only block'}]});
  if(kind==='deleted-row')rows.splice(random(rows.length),1);
  if(kind==='hand-order')rows.reverse();
  if(kind==='corrupt-binary')update='AQIDBA==';
  if(kind==='newer-binary') {
    client.blockText(client.findBlock(doc,'p')!.block)!.insert(0,'binary-only ');update=encodeServerBlockDoc(doc).update;
  }
  if(kind==='pending-binary') {
    client.blockText(client.findBlock(doc,'p')!.block)!.insert(0,'dependency ');
    const vector=Y.encodeStateVector(doc);
    client.blockText(client.findBlock(doc,'p')!.block)!.insert(0,'pending ');
    update=Buffer.from(Y.encodeStateAsUpdate(doc,vector)).toString('base64');
  }
  const data={editor:'blocks',blockdoc:{v:1,...(kind==='dropped-binary'?{}:{update}),blocks},mtimes:[['table','2000-01-01']],authors:[['table','original']]} as unknown as PageSnapshot;
  doc.destroy();return {data,kind};
}
