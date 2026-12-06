import * as Y from 'yjs';
import {expect, test, vi} from 'vitest';
import * as head from '../model';
const runtime = (globalThis as unknown as {process:{env:Record<string,string|undefined>;stdout:{write(s:string):void}}}).process;
type Model = typeof head;
type Op = {kind:string; peer:number; id:string; target:string|null; index:number; step:number};
type Event = Op | {kind:'deliver';from:number;to:number;frame:number} | {kind:'quiesce'};
type Node = {block:Y.Map<unknown>; key:string; witness:string; text:string};
// Witnesses are independent of repaired IDs. Clone edges and physical ancestors
// attribute deletion to the actual operation; explicit user deletion cancels its
// branch obligation. Compare presence at the SAME quiescence checkpoint, never
// count an edit absent from the baseline as something the baseline kept.
const key = (b:Y.Map<unknown>) => {const item=(b as unknown as {_item:{id:{client:number;clock:number}}})._item;return `${item.id.client}.${item.id.clock}`;};
function raw(doc:Y.Doc):Node[]{
  const result:Node[]=[];
  const walk=(list:Y.Array<unknown>)=>{for(const b of list)if(b instanceof Y.Map){const props=b.get('props');const text=b.get('text');result.push({block:b,key:key(b),witness:props instanceof Y.Map?String(props.get('c1Witness')??''):'',text:text instanceof Y.Text?text.toString():''});const children=b.get('children');if(children instanceof Y.Array)walk(children);}};
  walk(doc.getArray('blocks'));return result;
}
function fixture():head.NewBlock[]{
  const para=(id:string):head.NewBlock=>({id,type:'paragraph',text:`${id}|`});
  const table:head.NewBlock={id:'table',type:'table',children:[0,1].map(r=>({id:`row${r}`,type:'row',children:[0,1].map(c=>({id:`cell${r}${c}`,type:'cell',text:`cell${r}${c}|`}))}))};
  const blocks:head.NewBlock[]=[{id:'T',type:'togglelist',children:[para('x'),{id:'U',type:'togglelist',children:[para('y')]}]},para('a'),para('b'),para('c'),{id:'P',type:'columns',children:[{id:'L',type:'column',children:[para('l')]},{id:'R',type:'column',children:[para('r')]}]},table];
  const mark=(b:head.NewBlock):head.NewBlock=>({...b,props:{...b.props,c1Witness:b.id},children:b.children?.map(mark)});return blocks.map(mark);
}
function schedule(seed:number,deletes:boolean):{replicas:number;events:Event[]}{
  let state=seed;const random=(n:number)=>{state^=state<<13;state^=state>>>17;state^=state<<5;return(state>>>0)%n;};
  const replicas=2+random(3),events:Event[]=[];let step=0;
  for(let phase=0;phase<3;phase++){
    for(let i=0;i<8;i++){
      const kinds=['move','multi','indent','outdent','side','type','row',deletes?'delete':'insert'];
      events.push({kind:kinds[random(kinds.length)],peer:random(replicas),id:['a','b','c','x','y','T','U','l','r'][random(9)],target:[null,'T','U','L','R'][random(5)],index:random(4),step:step++});
      if(random(3)===0){const from=random(replicas);events.push({kind:'deliver',from,to:(from+1+random(replicas-1))%replicas,frame:random(step)});}
    }
    events.push({kind:'quiesce'});
  }
  return {replicas,events};
}
type Loss={phase:number;token:string;category:string;events:number[];rawPresent:boolean; synchronous?:{step:number;descendantTarget:boolean}[]};
type Result={kept:Record<number,string[]>;losses:Loss[];selected:Record<number,string[]>;errors:{step:number;message:string}[]};
let uuid=0;
async function execute(model:Model,replicas:number,events:Event[]):Promise<Result>{
  uuid=0;
  const base=model.createSeededDoc(fixture()),bytes=Y.encodeStateAsUpdate(base);base.destroy();
  const docs=Array.from({length:replicas},(_,i)=>{const d=new Y.Doc();Y.applyUpdate(d,bytes);d.clientID=11*(i+1);return d;});
  const ancestors=new Map<string,string[]>();
  const remember=(nodes:Node[])=>{for(const node of nodes){const parents:string[]=[];let parent:unknown=node.block.parent;while(parent){if(parent instanceof Y.Map)parents.push(key(parent));parent=(parent as {parent?:unknown}).parent;}ancestors.set(node.key,parents);}};
  const origins=new Map<string,string>(),edges=new Map<string,Set<string>>(),explicit=new Set<string>();
  const synchronous=new Map<string,{step:number;descendantTarget:boolean}[]>();
  const deletions=new Map<string,{step:number;kind:string}[]>(),obligations=new Map<string,string>();
  const selected:Record<number,string[]>={},errors:Result['errors']=[],frames=new Map<number,{peer:number;update:Uint8Array}>();
  let phase=0;const kept:Record<number,string[]>={};
  remember(raw(docs[0]));
  for(const n of raw(docs[0])){origins.set(n.key,`seed:${n.witness}`);if(n.witness)obligations.set(`block:${n.witness}`,n.key);}
  const alive=(node:string,seen=new Set<string>()):boolean=>{if(explicit.has(node))return false;if(seen.has(node))return true;seen.add(node);const next=edges.get(node);return !next?.size||[...next].some(n=>alive(n,new Set(seen)));};
  const witnesses=(json:head.BlockJSON[]):Set<string>=>{const result=new Set<string>();const visit=(blocks:head.BlockJSON[])=>{for(const b of blocks){if(b.props?.c1Witness)result.add(`block:${b.props.c1Witness}`);for(const match of (b.text?.map(r=>r.t).join('')??'').matchAll(/\[\[edit-\d+\]\]/g))result.add(match[0]);visit(b.children??[]);}};visit(json);return result;};
  const failures=new Map<string,Loss>();
  const inspect=()=>{
    const views=docs.map(d=>witnesses(model.docToJSON(d)));
    kept[phase]=[...views[0]].filter(token=>views.every(view=>view.has(token)));
    for(const doc of docs){
      const projected=witnesses(model.docToJSON(doc));const presentRaw=new Set<string>();
      for(const n of raw(doc)){if(n.witness)presentRaw.add(`block:${n.witness}`);for(const match of n.text.matchAll(/\[\[edit-\d+\]\]/g))presentRaw.add(match[0]);}
      for(const [token,owner] of obligations)if(alive(owner)&&!projected.has(token)){
        const reachable=new Set<string>();const walk=(id:string)=>{if(reachable.has(id))return;reachable.add(id);edges.get(id)?.forEach(walk);ancestors.get(id)?.forEach(walk);};walk(owner);
        const causes=[...reachable].flatMap(id=>deletions.get(id)??[]);
        const moves=causes.filter(e=>['move','multi','indent','outdent','side'].includes(e.kind));
        const structural=token==='block:P'||token==='block:L'||token==='block:R';
        const sync=synchronous.get(token)??[];
        const category=presentRaw.has(token)?'projection omission':structural?'existing empty-layout normalization':sync.some(e=>e.descendantTarget)?'existing move-into-descendant loss':sync.length?'synchronous move/layout loss':moves.length?'clone/delete move-versus-edit':causes.some(e=>e.kind==='delete')?'explicit delete with a concurrent unseen edit':'unclassified';
        failures.set(`${phase}:${token}`,{phase,token,category,events:moves.map(e=>e.step),rawPresent:presentRaw.has(token),synchronous:sync});
      }
    }
  };
  try{
    for(const event of events){
      if(event.kind==='deliver'&&'from'in event){const frame=frames.get(event.frame);if(frame?.peer===event.from)Y.applyUpdate(docs[event.to],frame.update,'net');continue;}
      if(event.kind==='quiesce'){
        for(let turn=0;turn<3;turn++){docs.forEach(model.docToJSON);await Promise.resolve();const updates=docs.map(d=>Y.encodeStateAsUpdate(d));for(const d of docs)for(const update of updates)Y.applyUpdate(d,update,'net');}
        inspect();phase++;
        for(const doc of docs){const fresh=new Y.Doc();Y.applyUpdate(fresh,Y.encodeStateAsUpdate(doc));expect(model.docToJSON(fresh)).toEqual(model.docToJSON(doc));fresh.destroy();}
        continue;
      }
      const op=event as Op,doc=docs[op.peer];uuid=(op.step+1)*1000;
      const before=raw(doc);remember(before);const found=model.findBlock(doc,op.id);
      const targets=[found?.block,model.findBlock(doc,op.target??'b')?.block].filter((n):n is Y.Map<unknown>=>!!n);
      selected[op.step]=targets.map(n=>origins.get(key(n))??`unknown:${n.get('id')}`);
      const beforeTokens=witnesses(model.docToJSON(doc));
      let descendantTarget=false;let ancestor:unknown=targets[1]?.parent;while(ancestor){if(ancestor===found?.block){descendantTarget=true;break;}ancestor=(ancestor as {parent?:unknown}).parent;}
      const candidates=new Map<string,string[]>();
      for(const n of before)if(n.witness){const list=candidates.get(n.witness)??[];list.push(n.key);candidates.set(n.witness,list);}
      try{
        if(op.kind==='move'&&(!op.target||model.findBlock(doc,op.target)))model.moveBlock(doc,op.id,op.target,op.index);
        else if(op.kind==='multi'&&(!op.target||model.findBlock(doc,op.target)))model.moveBlocks(doc,[op.id,op.id==='b'?'c':'b'],op.target,op.index);
        else if(op.kind==='indent')model.nestInToggle(doc,op.id);
        else if(op.kind==='outdent')model.nestInToggle(doc,op.id,true);
        else if(op.kind==='side')model.dropBeside(doc,op.id,op.target??'b',op.index%2?'left':'right');
        else if(op.kind==='row')model.tableMoveRow(doc,'table',`row${op.index%2}`,1-op.index%2);
        else if(op.kind==='delete')model.removeBlock(doc,op.id);
        else if(op.kind==='type'&&found){const text=model.blockText(found.block);if(text){const token=`[[edit-${op.step}]]`;obligations.set(token,key(found.block));doc.transact(()=>text.insert(text.length,token),'local');}}
        else if(op.kind==='insert'){const id=`new-${op.step}`;model.insertBlock(doc,model.rootBlocks(doc),op.index,{id,type:'paragraph',text:`${id}|`,props:{c1Witness:id}});}
      }catch(error){errors.push({step:op.step,message:String(error)});}
      const afterTokens=witnesses(model.docToJSON(doc));
      if(op.kind!=='delete')for(const token of beforeTokens)if(!afterTokens.has(token)){const list=synchronous.get(token)??[];list.push({step:op.step,descendantTarget});synchronous.set(token,list);}
      const after=raw(doc);remember(after);const afterKeys=new Set(after.map(n=>n.key)),beforeKeys=new Set(before.map(n=>n.key));
      for(const n of before)if(!afterKeys.has(n.key)){const list=deletions.get(n.key)??[];list.push({step:op.step,kind:op.kind});deletions.set(n.key,list);if(op.kind==='delete')explicit.add(n.key);}
      for(const n of after)if(!beforeKeys.has(n.key)){
        origins.set(n.key,`${op.step}:${n.witness||n.block.get('type')}`);
        if(n.witness&&op.kind==='insert')obligations.set(`block:${n.witness}`,n.key);
        if(n.witness&&['move','multi','indent','outdent','side'].includes(op.kind))for(const source of candidates.get(n.witness)??[])if(!afterKeys.has(source)){const next=edges.get(source)??new Set<string>();next.add(n.key);edges.set(source,next);}
      }
      model.docToJSON(doc);await Promise.resolve();frames.set(op.step,{peer:op.peer,update:Y.encodeStateAsUpdate(doc)});
    }
    return {kept,losses:[...failures.values()],selected,errors};
  }finally{docs.forEach(d=>d.destroy());}
}
function classify(main:Result,current:Result):Loss[]{
  return current.losses.filter(l=>main.kept[l.phase]?.includes(l.token)).map(loss=>({...loss,category:loss.category==='clone/delete move-versus-edit'&&loss.events.some(step=>JSON.stringify(main.selected[step])!==JSON.stringify(current.selected[step]))?'ID routing followed by existing clone/delete loss':loss.category}));
}
test.skipIf(runtime.env.OPENBOOK_C1_DIFFERENTIAL!=='1')('C1 identical-schedule main/head loss differential',async()=>{
  const path='../c1Baseline.gen.ts';const main=await import(path) as Model;
  const random=vi.spyOn(crypto,'randomUUID').mockImplementation(()=>`${(++uuid).toString(16).padStart(8,'0')}-0000-0000-0000-000000000000`);
  const count=Number(runtime.env.OPENBOOK_C1_SEEDS??3000);
  const output:{summary:unknown;variants:unknown[];minimal:Record<string,unknown>}={summary:{},variants:[],minimal:{}};
  const counts:Record<string,number>={};
  try{
    for(const deletes of [false,true]){
      const headLoses:unknown[]=[],mainLoses:unknown[]=[],errors:unknown[]=[];
      for(let seed=1;seed<=count;seed++){
        const plan=schedule(seed,deletes),a=await execute(main,plan.replicas,plan.events),b=await execute(head,plan.replicas,plan.events);
        const losses=classify(a,b),reverse=classify(b,a);
        if(losses.length){headLoses.push({seed,losses});for(const loss of losses){counts[loss.category]=(counts[loss.category]??0)+1;
          if(!output.minimal[loss.category]){
            let events=plan.events.slice();
            for(let i=0;i<events.length;i++){if(events[i].kind==='quiesce')continue;const candidate=events.filter((_,j)=>j!==i);const x=await execute(main,plan.replicas,candidate),y=await execute(head,plan.replicas,candidate);if(classify(x,y).some(l=>l.category===loss.category)){events=candidate;i=-1;}}
            const minimalMain=await execute(main,plan.replicas,events),minimalHead=await execute(head,plan.replicas,events);
            output.minimal[loss.category]={seed,deletes,replicas:plan.replicas,events,losses:classify(minimalMain,minimalHead),selectedMain:minimalMain.selected,selectedHead:minimalHead.selected,minimality:'single-event deletion minimal; three quiescence checkpoints retained'};
          }
        }}
        if(reverse.length)mainLoses.push({seed,losses:reverse});if(a.errors.length||b.errors.length)errors.push({seed,main:a.errors,head:b.errors});
      }
      output.variants.push({deletes,seeds:count,headLosesMainKeeps:headLoses,mainLosesHeadKeeps:mainLoses,operationErrors:errors});
    }
    output.summary={seedsPerVariant:count,replicas:'2–4',phases:3,operationsPerPhase:8,classifications:counts,variants:output.variants.map(value=>{const v=value as {deletes:boolean;headLosesMainKeeps:unknown[];mainLosesHeadKeeps:unknown[];operationErrors:unknown[]};return{deletes:v.deletes,headLosesMainKeeps:v.headLosesMainKeeps.length,mainLosesHeadKeeps:v.mainLosesHeadKeeps.length,operationErrorSeeds:v.operationErrors.length};})};
    runtime.stdout.write('C1_DIFFERENTIAL '+JSON.stringify(output)+'\n');
    expect(counts.unclassified??0).toBe(0);
  }finally{random.mockRestore();}
},600000);

test.skipIf(runtime.env.OPENBOOK_C1_DIFFERENTIAL!=='1')('C1 differential underlying mechanisms already exist in the baseline',async()=>{
  const path='../c1Baseline.gen.ts';const main=await import(path) as Model;
  const seed=main.createSeededDoc(fixture());
  const a=new Y.Doc(),b=new Y.Doc();[a,b].forEach(d=>Y.applyUpdate(d,Y.encodeStateAsUpdate(seed)));a.clientID=11;b.clientID=22;
  main.moveBlock(a,'a',null,0);main.blockText(main.findBlock(b,'a')!.block)!.insert(0,'offline edit');
  Y.applyUpdate(a,Y.encodeStateAsUpdate(b));expect(JSON.stringify(main.docToJSON(a))).not.toContain('offline edit');
  const descendant=main.createSeededDoc(fixture());main.dropBeside(descendant,'T','x','right');expect(main.findBlock(descendant,'T')).toBeNull();expect(main.findBlock(descendant,'x')).toBeNull();
  const layout=main.createSeededDoc(fixture());main.moveBlock(layout,'l',null,0);main.moveBlock(layout,'r',null,0);expect(main.findBlock(layout,'P')).toBeNull();
  [seed,a,b,descendant,layout].forEach(d=>d.destroy());
});
