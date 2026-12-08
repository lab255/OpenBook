import * as Y from 'yjs';
import {expect, test, vi} from 'vitest';
// @ts-expect-error Test-only Vite provenance transform; shipped model is unchanged.
import * as tracedHead from '../model?c1-trace';
import type * as ModelModule from '../model';
const head=tracedHead as typeof ModelModule & {c1CloneSource(b:Y.Map<unknown>):{key:string;tokens:Set<string>}|undefined};
const runtime = (globalThis as unknown as {process:{env:Record<string,string|undefined>;stdout:{write(s:string):void}}}).process;
type Model = typeof ModelModule & {c1CloneSource?: typeof head.c1CloneSource; c1TakeClones?:()=>{block:Y.Map<unknown>;source:{key:string;tokens:Set<string>};tokens:Set<string>}[]};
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
function fixture():ModelModule.NewBlock[]{
  const para=(id:string):ModelModule.NewBlock=>({id,type:'paragraph',text:`${id}|`});
  const table:ModelModule.NewBlock={id:'table',type:'table',children:[0,1].map(r=>({id:`row${r}`,type:'row',children:[0,1].map(c=>({id:`cell${r}${c}`,type:'cell',text:`cell${r}${c}|`}))}))};
  const blocks:ModelModule.NewBlock[]=[{id:'T',type:'togglelist',children:[para('x'),{id:'U',type:'togglelist',children:[para('y')]}]},para('a'),para('b'),para('c'),{id:'P',type:'columns',children:[{id:'L',type:'column',children:[para('l')]},{id:'R',type:'column',children:[para('r')]}]},table];
  const mark=(b:ModelModule.NewBlock):ModelModule.NewBlock=>({...b,props:{...b.props,c1Witness:b.id},children:b.children?.map(mark)});return blocks.map(mark);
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
type Loss={phase:number;token:string;category:string;events:number[];rawPresent:boolean; synchronous?:{step:number;descendantTarget:boolean}[]; proof?:string;copy?:string};
type Result={causalEvents:Record<string,number[]>;kept:Record<number,string[]>;losses:Loss[];selected:Record<number,string[]>;errors:{step:number;message:string;mainOnSameDocument?:string}[]};
const moveKinds=new Set(['move','multi','indent','outdent','side','row','column']);
function applyMove(model:Model,doc:Y.Doc,op:Op):void {
  if(op.kind==='move'&&(!op.target||model.findBlock(doc,op.target)))model.moveBlock(doc,op.id,op.target,op.index);
  else if(op.kind==='multi'&&(!op.target||model.findBlock(doc,op.target)))model.moveBlocks(doc,[op.id,op.id==='b'?'c':'b'],op.target,op.index);
  else if(op.kind==='indent')model.nestInToggle(doc,op.id);
  else if(op.kind==='outdent')model.nestInToggle(doc,op.id,true);
  else if(op.kind==='side')model.dropBeside(doc,op.id,op.target??'b',op.index%2?'left':'right');
  else if(op.kind==='row')model.tableMoveRow(doc,'table',`row${op.index%2}`,1-op.index%2);
  else if(op.kind==='column'){const table=model.findBlock(doc,'table');if(table){const col=model.tableColumns(table.block)[op.index%2];if(col)model.tableMoveColumn(doc,'table',col.id,1-op.index%2);}}
}
let comparisonModel:Model|undefined;
let uuid=0;
let fallbackWrites=0;
async function execute(model:Model,replicas:number,events:Event[],fallback=false):Promise<Result>{
  uuid=0;
  const base=model.createSeededDoc(fixture()),bytes=Y.encodeStateAsUpdate(base);base.destroy();
  const docs=Array.from({length:replicas},(_,i)=>{const d=new Y.Doc();Y.applyUpdate(d,bytes);d.clientID=11*(i+1);model.setIdentityRepairWritable?.(d,true);return d;});
  const witnessByKey=new Map<string,string>();
  const types=new Map<string,string>(), births=new Map<string,{step:number;peer:number}>(), normalized=new Map<string,number>();
  const cloneProofs=new Map<string,{step:number;clone:string;tokens:Set<string>;sourceTokens:Set<string>}[]>();
  const ancestors=new Map<string,string[]>();
  const remember=(nodes:Node[])=>{for(const node of nodes){types.set(node.key,String(node.block.get('type')));witnessByKey.set(node.key,node.witness);const parents:string[]=[];let parent:unknown=node.block.parent;while(parent){if(parent instanceof Y.Map)parents.push(key(parent));parent=(parent as {parent?:unknown}).parent;}ancestors.set(node.key,parents);}};
  const origins=new Map<string,string>(),edges=new Map<string,Set<string>>(),explicit=new Set<string>();
  const descendantDrops=new Set<number>();
  const synchronous=new Map<string,{step:number;descendantTarget:boolean}[]>();
  const deletions=new Map<string,{step:number;kind:string;peer:number}[]>(),obligations=new Map<string,string>();
  const selected:Record<number,string[]>={},errors:Result['errors']=[],frames=new Map<number,{peer:number;update:Uint8Array}>();
  let phase=0;const kept:Record<number,string[]>={};
  remember(raw(docs[0]));
  for(const n of raw(docs[0])){origins.set(n.key,`seed:${n.witness}`);if(n.witness)obligations.set(`block:${n.witness}`,n.key);}
  const alive=(node:string,seen=new Set<string>()):boolean=>{if(seen.has(node))return true;seen.add(node);const next=edges.get(node);return next?.size?[...next].some(n=>alive(n,new Set(seen))):!explicit.has(node);};
  const witnesses=(json:ModelModule.BlockJSON[]):Set<string>=>{const result=new Set<string>();const visit=(blocks:ModelModule.BlockJSON[])=>{for(const b of blocks){if(b.props?.c1Witness)result.add(`block:${b.props.c1Witness}`);for(const match of (b.text?.map(r=>r.t).join('')??'').matchAll(/\[\[edit-\d+\]\]/g))result.add(match[0]);visit(b.children??[]);}};visit(json);return result;};
  const failures=new Map<string,Loss>();
  const causalEvents:Record<string,number[]>={};
  const lineage=(owner:string):Set<string>=>{const reachable=new Set<string>();const walk=(id:string)=>{if(reachable.has(id))return;reachable.add(id);edges.get(id)?.forEach(walk);ancestors.get(id)?.forEach(walk);};walk(owner);return reachable;};
  const inspect=()=>{
    const views=docs.map(d=>witnesses(model.docToJSON(d)));
    kept[phase]=[...views[0]].filter(token=>views.every(view=>view.has(token)));
    for(const [token,owner] of obligations)causalEvents[`${phase}:${token}`]=[...new Set([...lineage(owner)].flatMap(id=>[...(deletions.get(id)??[]).map(e=>e.step),...(births.has(id)?[births.get(id)!.step]:[])]))];
    for(const doc of docs){
      const projected=witnesses(model.docToJSON(doc));const presentRaw=new Set<string>();
      const liveNodes=raw(doc);
      for(const n of liveNodes){if(n.witness)presentRaw.add(`block:${n.witness}`);for(const match of n.text.matchAll(/\[\[edit-\d+\]\]/g))presentRaw.add(match[0]);}
      // A visible source token is owed by THIS clone, regardless of a sibling
      // that never saw it, explicitly deleted the original, or kept its own copy.
      // Follow only this clone's descendants through later moves; ancestor or
      // sibling witnesses cannot discharge its obligation.
      const cloneLossTokens=new Set<string>();
      for(const proofs of cloneProofs.values())for(const copy of proofs){
        if(!alive(copy.clone))continue;
        const branch=new Set<string>();const visit=(id:string)=>{if(branch.has(id))return;branch.add(id);edges.get(id)?.forEach(visit);};visit(copy.clone);
        const branchNodes=liveNodes.filter(n=>branch.has(n.key)||(ancestors.get(n.key)??[]).some(id=>branch.has(id)));
        for(const token of copy.sourceTokens){
          if(copy.tokens.has(token))continue;
          if(branchNodes.some(n=>token===`block:${n.witness}`||n.text.includes(token)))continue;
          cloneLossTokens.add(token);
          failures.set(`${phase}:${token}:clone-drop-${copy.step}`,{phase,token,copy:origins.get(copy.clone),category:'unclassified',events:[copy.step],rawPresent:presentRaw.has(token),proof:`clone ${copy.clone} dropped a token visible in its own mover source at step ${copy.step}`});
        }
      }
      for(const [token,owner] of obligations)if(alive(owner)&&!projected.has(token)&&!cloneLossTokens.has(token)){
        const reachable=lineage(owner);
        const causes=[...reachable].flatMap(id=>deletions.get(id)??[]);
        const sync=synchronous.get(token)??[];
        const pruned=[...reachable].flatMap(node=>births.has(node)?(ancestors.get(node)??[]).filter(id=>normalized.has(id) && (deletions.get(id)??[]).some(event=>event.step===normalized.get(id) && event.peer!==births.get(node)!.peer)):[])[0];
        const copied=[...reachable].flatMap(id=>(cloneProofs.get(id)??[]).filter(proof=>!proof.tokens.has(token)&&!proof.sourceTokens.has(token)));
        const deleted=causes.filter(cause=>cause.kind==='delete');
        const normalizedWitness=token.startsWith('block:') && [...reachable].some(id=>normalized.has(id) && witnessByKey.get(id)===token.slice(6));
        let category='unclassified',proof='no positive causal predicate matched';
        if(presentRaw.has(token)) {category='projection omission';proof='token exists in raw live structure';}
        else if(sync.some(e=>e.descendantTarget) || causes.some(e=>descendantDrops.has(e.step))) {category='move into descendant';proof='physical lineage/ancestor deleted by an operation whose destination is inside its source';}
        else if(normalizedWitness) {category='empty-layout normalization';proof='layout removed while every non-layout descendant token survived locally';}
        else if(pruned) {category='insert into concurrently pruned column';proof=`new node inserted into a physical column concurrently normalized by another peer: ${pruned}`;}
        else if(deleted.length) {category='explicit delete of an unseen branch';proof=`explicit deletion of physical lineage/ancestor at ${deleted.map(e=>e.step)}`;}
        else if(copied.length) {category='move versus unseen content';proof=`mover source and physical clone both lacked this token at ${copied.map(e=>e.step)}`;}
        failures.set(`${phase}:${token}`,{phase,token,category,events:[...new Set([...causes.map(e=>e.step),...copied.map(e=>e.step),...[...reachable].flatMap(id=>births.has(id)?[births.get(id)!.step]:[]),...(token.startsWith('[[edit-')?[Number(token.slice(7,-2))]:[])])],rawPresent:presentRaw.has(token),synchronous:sync,proof});
      }
    }
  };
  try{
    for(const event of events){
      if(event.kind==='deliver'&&'from'in event){const frame=frames.get(event.frame);if(frame?.peer===event.from)Y.applyUpdate(docs[event.to],frame.update,'net');continue;}
      if(event.kind==='quiesce'){
        if(fallback && phase===0) {
          const updates=docs.map(d=>Y.encodeStateAsUpdate(d));
          docs.forEach(d=>d.destroy());
          for(let i=0;i<replicas;i++){const d=new Y.Doc();updates.forEach(u=>Y.applyUpdate(d,u,'net'));d.clientID=100+i;model.setIdentityRepairWritable?.(d,true);docs[i]=d;}
          let timerWindow=true;
          docs.forEach(d=>d.on('update',(_u:Uint8Array,origin:unknown)=>{if(timerWindow && origin==='block-identity')fallbackWrites++;}));
          docs.forEach(model.docToJSON);await Promise.resolve();await Promise.resolve();await vi.advanceTimersByTimeAsync(3000);timerWindow=false;
        }
        for(let turn=0;turn<3;turn++){docs.forEach(model.docToJSON);await Promise.resolve();await Promise.resolve();const updates=docs.map(d=>Y.encodeStateAsUpdate(d));for(const d of docs)for(const update of updates)Y.applyUpdate(d,update,'net');}
        inspect();phase++;
        for(const doc of docs){const fresh=new Y.Doc();Y.applyUpdate(fresh,Y.encodeStateAsUpdate(doc));expect(model.docToJSON(fresh)).toEqual(model.docToJSON(doc));fresh.destroy();}
        continue;
      }
      model.c1TakeClones?.();
      const op=event as Op,doc=docs[op.peer];uuid=(op.step+1)*1000;
      const before=raw(doc);remember(before);const found=model.findBlock(doc,op.id);
      const destination=['move','multi'].includes(op.kind)?(op.target?model.findBlock(doc,op.target)?.block:undefined):op.kind==='side'?model.findBlock(doc,op.target??'b')?.block:undefined;
      const addressed:Array<Y.Map<unknown>|undefined>=op.kind==='insert'?[]:op.kind==='row'?[model.findBlock(doc,'table')?.block,model.findBlock(doc,`row${op.index%2}`)?.block]:[found?.block];
      if(destination)addressed.push(destination);
      if(op.kind==='multi')addressed.push(model.findBlock(doc,op.id==='b'?'c':'b')?.block);
      if(found&&['indent','outdent'].includes(op.kind)){
        const siblings=model.visibleBlocks?.(found.parent)??found.parent.toArray(),at=siblings.indexOf(found.block);
        if(op.kind==='indent')addressed.push(siblings[at-1]);
        else {addressed.push(...siblings.slice(at));const owner=model.parentBlockOf(doc,found.parent);if(owner)addressed.push(owner);}
      }
      const targets=addressed.filter((n):n is Y.Map<unknown>=>!!n);
      selected[op.step]=targets.map(n=>origins.get(key(n))??`unknown:${n.get('id')}`);
      if(op.kind==='multi')selected[op.step].push(`top-most:${model.orderedTopMost(doc,[op.id,op.id==='b'?'c':'b']).map(id=>{const node=model.findBlock(doc,id)?.block;return node?origins.get(key(node)):id;}).join(',')}`);
      const beforeTokens=witnesses(model.docToJSON(doc));
      let descendantTarget=false;let ancestor:unknown=destination?.parent;while(ancestor){if(ancestor===found?.block){descendantTarget=true;break;}ancestor=(ancestor as {parent?:unknown}).parent;}
      if(descendantTarget)descendantDrops.add(op.step);
      const tokensFor=(node:Y.Map<unknown>,includeLayout=false):Set<string>=>{
        const result=new Set<string>();const visit=(b:Y.Map<unknown>)=>{const props=b.get('props') as Y.Map<unknown>|undefined;const witness=props?.get('c1Witness');if(witness && (includeLayout || (b.get('type')!=='column' && b.get('type')!=='columns')))result.add(`block:${witness}`);const text=b.get('text');if(text instanceof Y.Text)for(const m of text.toString().matchAll(/\[\[edit-\d+\]\]/g))result.add(m[0]);const children=b.get('children');if(children instanceof Y.Array)for(const c of children)if(c instanceof Y.Map)visit(c);};visit(node);return result;
      };
      const beforeContents=new Map(before.map(n=>[n.key,tokensFor(n.block)]));
      const beforeCloneContents=new Map(before.map(n=>[n.key,tokensFor(n.block,true)]));
      const operationUUID=uuid;
      const beforeUpdate=model===head&&comparisonModel&&moveKinds.has(op.kind)?Y.encodeStateAsUpdate(doc):undefined;
      try{
        if(moveKinds.has(op.kind))applyMove(model,doc,op);
        else if(op.kind==='delete')model.removeBlock(doc,op.id);
        else if(op.kind==='type'&&found){const text=model.blockText(found.block);if(text){const token=`[[edit-${op.step}]]`;obligations.set(token,key(found.block));doc.transact(()=>text.insert(text.length,token),'local');}}
        else if(op.kind==='insert'){const id=`new-${op.step}`;model.insertBlock(doc,model.rootBlocks(doc),op.index,{id,type:'paragraph',text:`${id}|`,props:{c1Witness:id}});}
      }catch(error){
        let mainOnSameDocument:string|undefined;
        if(beforeUpdate&&comparisonModel){const probe=new Y.Doc();Y.applyUpdate(probe,beforeUpdate);probe.clientID=doc.clientID;const savedUUID=uuid;uuid=operationUUID;
          try{applyMove(comparisonModel,probe,op);mainOnSameDocument='succeeded';}catch(baselineError){mainOnSameDocument=String(baselineError);}finally{probe.destroy();uuid=savedUUID;}}
        errors.push({step:op.step,message:String(error),mainOnSameDocument});
      }
      const afterTokens=witnesses(model.docToJSON(doc));
      if(op.kind!=='delete')for(const token of beforeTokens)if(!afterTokens.has(token)){const list=synchronous.get(token)??[];list.push({step:op.step,descendantTarget});synchronous.set(token,list);}
      const after=raw(doc);remember(after);const afterKeys=new Set(after.map(n=>n.key)),beforeKeys=new Set(before.map(n=>n.key));
      for(const n of before)if(!afterKeys.has(n.key)){const list=deletions.get(n.key)??[];list.push({step:op.step,kind:op.kind,peer:op.peer});deletions.set(n.key,list);if(op.kind==='delete')explicit.add(n.key);else if(['column','columns'].includes(types.get(n.key)!) && [...beforeContents.get(n.key)!].every(token=>afterTokens.has(token)))normalized.set(n.key,op.step);}
      const ordinal=new Map<string,number>(), usedSources=new Set<string>(), sourceForClone=new Map<string,string>();
      for(const n of after)if(!beforeKeys.has(n.key)){
        births.set(n.key,{step:op.step,peer:op.peer});
        const label=n.witness||String(n.block.get('type'));const index=ordinal.get(label)??0;ordinal.set(label,index+1);
        const sourceCandidates=before.filter(old=>old.witness===n.witness && !afterKeys.has(old.key) && !usedSources.has(old.key));
        const parentWitnesses=(id:string)=>(ancestors.get(id)??[]).map(p=>witnessByKey.get(p)).filter(Boolean);
        const parents=parentWitnesses(n.key);
        const physicalParents=(ancestors.get(n.key)??[]).flatMap(id=>sourceForClone.has(id)?[sourceForClone.get(id)!]:[]);
        const score=(node:Node)=>physicalParents.filter(id=>(ancestors.get(node.key)??[]).includes(id)).length*100+Number(targets.includes(node.block))*10+parentWitnesses(node.key).filter(p=>parents.includes(p)).length;
        sourceCandidates.sort((a,b)=>score(b)-score(a));
        const exact=model.c1CloneSource?.(n.block);
        const source=exact?before.find(old=>old.key===exact.key):sourceCandidates[0];if(source)sourceForClone.set(n.key,source.key);
        origins.set(n.key,`${op.step}:${label}#${index}${source?`<${origins.get(source.key)}>`:''}`);
        if(n.witness&&op.kind==='insert')obligations.set(`block:${n.witness}`,n.key);
        if(!model.c1TakeClones&&n.witness&&source&&['move','multi','indent','outdent','side'].includes(op.kind)){
          usedSources.add(source.key);
          const next=edges.get(source.key)??new Set<string>();next.add(n.key);edges.set(source.key,next);
          const proofs=cloneProofs.get(source.key)??[];proofs.push({step:op.step,clone:n.key,tokens:tokensFor(n.block,true),sourceTokens:exact?.tokens??beforeCloneContents.get(source.key)!});cloneProofs.set(source.key,proofs);
        }
      }
      for(const record of model.c1TakeClones?.()??[]){
        if(!(record.block as unknown as {_item:unknown})._item)continue;
        const clone=key(record.block),source=record.source.key;
        const next=edges.get(source)??new Set<string>();next.add(clone);edges.set(source,next);
        const proofs=cloneProofs.get(source)??[];
        proofs.push({step:op.step,clone,tokens:afterKeys.has(clone)?tokensFor(record.block,true):record.tokens,sourceTokens:record.source.tokens});cloneProofs.set(source,proofs);
      }
      model.docToJSON(doc);await Promise.resolve();await Promise.resolve();frames.set(op.step,{peer:op.peer,update:Y.encodeStateAsUpdate(doc)});
    }
    return {causalEvents,kept,losses:[...failures.values()],selected,errors};
  }finally{docs.forEach(d=>d.destroy());}
}
function classify(main:Result,current:Result):Loss[]{
  return current.losses.filter(l=>main.kept[l.phase]?.includes(l.token)).map(loss=>({...loss,category:loss.category!=='unclassified'&&[...loss.events,...(main.causalEvents[`${loss.phase}:${loss.token}`]??[])].some(step=>JSON.stringify(main.selected[step])!==JSON.stringify(current.selected[step]))?`ID routing -> ${loss.category}`:loss.category}));
}
test.skipIf(runtime.env.OPENBOOK_C1_DIFFERENTIAL!=='1')('C1 identical-schedule main/head loss differential',async()=>{
  const path='../c1Baseline.gen.ts?c1-trace';const main=await import(path) as Model;comparisonModel=main;
  const random=vi.spyOn(crypto,'randomUUID').mockImplementation(()=>`${(++uuid).toString(16).padStart(8,'0')}-0000-0000-0000-000000000000`);
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
  const count=runtime.env.OPENBOOK_C1_SEED?1:Number(runtime.env.OPENBOOK_C1_SEEDS??3000);
  const output:{summary:unknown;variants:unknown[];minimal:Record<string,unknown>}={summary:{},variants:[],minimal:{}};
  const counts:Record<string,number>={};
  try{
    for(const fallback of [false,true])for(const deletes of [false,true]){
      const headLoses:unknown[]=[],mainLoses:unknown[]=[],errors:unknown[]=[];
      for(let index=1;index<=(fallback?Math.min(count,300):count);index++){
        const seed=Number(runtime.env.OPENBOOK_C1_SEED??index);
        const plan=schedule(seed,deletes),a=await execute(main,plan.replicas,plan.events,fallback),b=await execute(head,plan.replicas,plan.events,fallback);
        if(runtime.env.OPENBOOK_C1_SEED&&b.errors.some(error=>error.mainOnSameDocument==='succeeded')){
          let events=plan.events.slice();for(let i=0;i<events.length;i++){if(events[i].kind==='quiesce')continue;const candidate=events.filter((_,j)=>j!==i);const result=await execute(head,plan.replicas,candidate,fallback);if(result.errors.some(error=>error.mainOnSameDocument==='succeeded')){events=candidate;i=-1;}}
          runtime.stdout.write('C1_THROW '+JSON.stringify({seed,replicas:plan.replicas,events,errors:(await execute(head,plan.replicas,events,fallback)).errors})+'\n');
        }
        expect(b.errors.filter(error=>error.mainOnSameDocument==='succeeded'), `head-only throw on identical document seed ${seed} deletes ${deletes} fallback ${fallback}`).toEqual([]);
        const losses=classify(a,b),reverse=classify(b,a);
        // Reviewer regressions: inspect the actual second multi operand and
        // distinguish explicit deletion and concurrent layout pruning.
        if(seed===301||seed===647)for(const loss of losses)expect(loss.category).toContain('ID routing ->');
        if(seed===635)for(const loss of losses.filter(l=>l.token==='block:R'))expect(loss.category).toContain('empty-layout normalization');
        if(seed===91)for(const loss of losses.filter(l=>l.token==='[[edit-11]]'))expect(loss.category).toBe('ID routing -> move versus unseen content');
        if(seed===273&&!deletes)for(const loss of losses.filter(l=>l.token==='block:c'))expect(loss.category).toContain('insert into concurrently pruned column');
        if(seed===1782&&deletes)for(const loss of losses.filter(l=>l.token==='[[edit-16]]'))expect(loss.category).toBe('ID routing -> explicit delete of an unseen branch');
        if(losses.length){headLoses.push({seed,losses});for(const loss of losses){counts[loss.category]=(counts[loss.category]??0)+1;
          if(!output.minimal[loss.category]){
            let events=plan.events.slice();
            for(let i=0;i<events.length;i++){if(events[i].kind==='quiesce')continue;const candidate=events.filter((_,j)=>j!==i);const x=await execute(main,plan.replicas,candidate,fallback),y=await execute(head,plan.replicas,candidate,fallback);if(classify(x,y).some(l=>l.category===loss.category)){events=candidate;i=-1;}}
            const minimalMain=await execute(main,plan.replicas,events,fallback),minimalHead=await execute(head,plan.replicas,events,fallback);
            output.minimal[loss.category]={seed,deletes,fallback,replicas:plan.replicas,events,losses:classify(minimalMain,minimalHead),selectedMain:minimalMain.selected,selectedHead:minimalHead.selected,minimality:'single-event deletion minimal; three quiescence checkpoints retained'};
          }
        }}
        if(reverse.length)mainLoses.push({seed,losses:reverse});if(a.errors.length||b.errors.length)errors.push({seed,main:a.errors,head:b.errors});
      }
      output.variants.push({deletes,fallback,seeds:fallback?Math.min(count,300):count,headLosesMainKeeps:headLoses,mainLosesHeadKeeps:mainLoses,operationErrors:errors});
    }
    output.summary={fallbackWrites,seedsPerVariant:count,replicas:'2–4',phases:3,operationsPerPhase:8,classifications:counts,variants:output.variants.map(value=>{const v=value as {deletes:boolean;fallback:boolean;headLosesMainKeeps:unknown[];mainLosesHeadKeeps:unknown[];operationErrors:unknown[]};return{deletes:v.deletes,fallback:v.fallback,headLosesMainKeeps:v.headLosesMainKeeps.length,mainLosesHeadKeeps:v.mainLosesHeadKeeps.length,operationErrorSeeds:v.operationErrors.length};})};
    const fsPath='node:fs';const fs=await import(fsPath) as {writeFileSync(path:string,data:string):void};
    fs.writeFileSync(runtime.env.OPENBOOK_C1_RESULT!,JSON.stringify(output));
    runtime.stdout.write('C1_DIFFERENTIAL '+JSON.stringify(output.summary)+'\n');
    expect(counts.unclassified??0).toBe(0);
    expect(fallbackWrites).toBeGreaterThan(0);
  }finally{comparisonModel=undefined;random.mockRestore();vi.useRealTimers();}
},600000);

test.skipIf(runtime.env.OPENBOOK_C1_DIFFERENTIAL!=='1')('C1 differential underlying mechanisms already exist in the baseline',async()=>{
  const path='../c1Baseline.gen.ts?c1-trace';const main=await import(path) as Model;
  const seed=main.createSeededDoc(fixture());
  const a=new Y.Doc(),b=new Y.Doc();[a,b].forEach(d=>Y.applyUpdate(d,Y.encodeStateAsUpdate(seed)));a.clientID=11;b.clientID=22;
  main.moveBlock(a,'a',null,0);main.blockText(main.findBlock(b,'a')!.block)!.insert(0,'offline edit');
  Y.applyUpdate(a,Y.encodeStateAsUpdate(b));expect(JSON.stringify(main.docToJSON(a))).not.toContain('offline edit');
  const descendant=main.createSeededDoc(fixture());main.dropBeside(descendant,'T','x','right');expect(main.findBlock(descendant,'T')).toBeNull();expect(main.findBlock(descendant,'x')).toBeNull();
  const layout=main.createSeededDoc(fixture());main.moveBlock(layout,'l',null,0);main.moveBlock(layout,'r',null,0);expect(main.findBlock(layout,'P')).toBeNull();
  const pruner=new Y.Doc(),inserter=new Y.Doc();[pruner,inserter].forEach(d=>Y.applyUpdate(d,Y.encodeStateAsUpdate(seed)));pruner.clientID=33;inserter.clientID=44;
  main.moveBlock(pruner,'l',null,0);main.moveBlock(inserter,'c','L',0);Y.applyUpdate(pruner,Y.encodeStateAsUpdate(inserter));expect(main.findBlock(pruner,'c')).toBeNull();
  const deleter=new Y.Doc(),typer=new Y.Doc();[deleter,typer].forEach(d=>Y.applyUpdate(d,Y.encodeStateAsUpdate(seed)));deleter.clientID=55;typer.clientID=66;
  main.removeBlock(deleter,'T');main.blockText(main.findBlock(typer,'x')!.block)!.insert(0,'unseen deletion edit');Y.applyUpdate(deleter,Y.encodeStateAsUpdate(typer));expect(JSON.stringify(main.docToJSON(deleter))).not.toContain('unseen deletion edit');
  [pruner,inserter,deleter,typer,seed,a,b,descendant,layout].forEach(d=>d.destroy());
});

test('R5 differential rejects a clone that drops content visible to the mover',async()=>{
  const events:Event[]=[{kind:'type',peer:0,id:'x',target:null,index:0,step:0},{kind:'move',peer:0,id:'T',target:null,index:0,step:1},{kind:'quiesce'}];
  const mutant:Model={...head,moveBlock(doc,id,target,index){head.moveBlock(doc,id,target,index);const text=head.blockText(head.findBlock(doc,'x')!.block)!;const at=text.toString().indexOf('[[edit-0]]');if(at>=0)text.delete(at,'[[edit-0]]'.length);}};
  const normal=await execute(head,2,events),broken=await execute(mutant,2,events);
  expect(classify(normal,broken).filter(loss=>loss.token==='[[edit-0]]').map(loss=>loss.category)).toEqual(['unclassified']);
});

test.skipIf(runtime.env.OPENBOOK_C1_DIFFERENTIAL!=='1')('R5 every move/drop API that succeeds on main succeeds on head for the same generated table document',async()=>{
  const path='../c1Baseline.gen.ts?c1-trace';const main=await import(path) as Model;
  for(let seed=1;seed<=300;seed++){
    const table=head.makeTable(1+seed%4,1+(seed>>2)%4);table.children?.forEach((row,i)=>row.id=`row${i}`);
    table.id='table';
    const base=head.createSeededDoc(seed%2?[{id:'T',type:'togglelist',children:[table]},{id:'b',type:'paragraph'}]:[{id:'T',type:'togglelist',children:[]},table,{id:'b',type:'paragraph'}]);
    const a=new Y.Doc(),b=new Y.Doc();[a,b].forEach(d=>Y.applyUpdate(d,Y.encodeStateAsUpdate(base)));a.clientID=10;b.clientID=20;
    head.tableInsertRow(a,'table',seed%5);head.tableInsertColumn(b,'table',(seed>>3)%5);Y.applyUpdate(a,Y.encodeStateAsUpdate(b));
    const bytes=Y.encodeStateAsUpdate(a);
    for(const kind of moveKinds){
      const op:Op={kind,peer:0,id:'table',target:seed%2?'T':null,index:seed%4,step:0};
      const results=[main,head].map(model=>{const d=new Y.Doc();Y.applyUpdate(d,bytes);d.clientID=30;try{applyMove(model,d,op);return null;}catch(error){return String(error);}finally{d.destroy();}});
      if(results[0]===null)expect(results[1],`seed ${seed} ${kind}`).toBeNull();
    }
    [base,a,b].forEach(d=>d.destroy());
  }
},120000);
test.each(['unseen-move','delete-original','visible-move'])('R6 another branch cannot mask a visible clone loss: %s',async concurrent=>{
  const events:Event[]=[{kind:'type',peer:0,id:'x',target:null,index:0,step:0}];
  if(concurrent==='visible-move')events.push({kind:'deliver',from:0,to:1,frame:0});
  events.push({kind:'move',peer:0,id:'T',target:null,index:0,step:1},{kind:concurrent==='delete-original'?'delete':'move',peer:1,id:'T',target:null,index:0,step:2},{kind:'quiesce'});
  const mutant:Model={...head,moveBlock(doc,id,target,index){head.moveBlock(doc,id,target,index);if(doc.clientID!==11)return;const text=head.blockText(head.findBlock(doc,'x')!.block)!;const at=text.toString().indexOf('[[edit-0]]');if(at>=0)text.delete(at,'[[edit-0]]'.length);}};
  const normal=await execute(head,2,events),broken=await execute(mutant,2,events);
  expect(classify(normal,broken).filter(loss=>loss.token==='[[edit-0]]').map(loss=>loss.category)).toContain('unclassified');
});

test('R6 clone provenance instrumentation preserves model results',async()=>{
  const normal=await import('../model');
  for(let seed=1;seed<=30;seed++){
    const plan=schedule(seed,seed%2===0);
    const a=await execute(normal,plan.replicas,plan.events),b=await execute(head,plan.replicas,plan.events);
    expect(b.kept).toEqual(a.kept);expect(b.errors).toEqual(a.errors);
  }
});

test('clone tracing plugin supplies per-clone evidence',()=>{
  expect(typeof head.c1CloneSource).toBe('function');
  expect(typeof (head as Model).c1TakeClones).toBe('function');
});
