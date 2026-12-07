import * as Y from 'yjs';
import {test} from 'vitest';
import * as head from '../model';
const runtime=(globalThis as unknown as {process:{env:Record<string,string|undefined>;cpuUsage(before?:{user:number;system:number}):{user:number;system:number};stdout:{write(s:string):void}}}).process;
test.skipIf(runtime.env.OPENBOOK_C1_DIFFERENTIAL!=='1')('R4 report actual-main/head per-keystroke cost, including an unrepaired conflict',async()=>{
  const path='../c1Baseline.gen.ts';const main=await import(path) as typeof head;
  const shape:head.NewBlock[]=Array.from({length:500},(_,i)=>({id:`t${i}`,type:'togglelist',children:Array.from({length:9},(_,j)=>({id:`p${i}-${j}`,type:'paragraph',text:'text'}))}));
  const base=main.createSeededDoc(shape),bytes=Y.encodeStateAsUpdate(base);base.destroy();
  const samples:Record<string,number>={};
  for(const name of ['main','head','head-unrepaired']){
    const model=name==='main'?main:head;const doc=new Y.Doc();Y.applyUpdate(doc,bytes);doc.clientID=10;
    if(name==='head-unrepaired'){
      const peer=new Y.Doc();Y.applyUpdate(peer,bytes);peer.clientID=20;
      head.moveBlock(doc,'t0',null,500);head.moveBlock(peer,'t0',null,2);Y.applyUpdate(doc,Y.encodeStateAsUpdate(peer),'net');peer.destroy();
      head.setIdentityRepairWritable(doc,false);
    }
    const text=model.blockText(model.findBlock(doc,'p499-8')!.block)!;model.docToJSON(doc);
    const times:number[]=[];
    for(let i=0;i<120;i++){const start=runtime.cpuUsage();doc.transact(()=>text.insert(text.length,'x'),'local');model.docToJSON(doc);const elapsed=runtime.cpuUsage(start);if(i>=20)times.push((elapsed.user+elapsed.system)/1000);}
    samples[name]=times.sort((a,b)=>a-b)[50];doc.destroy();
  }
  runtime.stdout.write('C1_TYPING_COST '+JSON.stringify({method:'median CPU milliseconds for Y.Text insertion plus JSON materialization; 20 warmups, 100 samples; excludes DOM',blocks:5000,unrepairedBlocks:5010,samples})+'\n');
},60000);
