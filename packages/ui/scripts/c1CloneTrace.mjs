import ts from 'typescript';
/** Test-only source-to-clone provenance. No instrumentation enters a shipped build. */
export function c1CloneTrace() {
  return {name:'c1-clone-trace', enforce:'pre', transform(code,id) {
    if (!/\/blockeditor\/(?:model|c1Baseline.gen)\.ts\?c1-trace$/.test(id)) return;
    const file=ts.createSourceFile(id,code,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS), edits=[];
    const visit=node=>{
      if(ts.isFunctionDeclaration(node)&&['makeBlock','blockToJSON','projectBlock'].includes(node.name?.text)) {
        const name=node.name.text;
        edits.push({start:node.name.getStart(file),end:node.name.end,text:`__trace_${name}`});
        const args=node.parameters.map(p=>p.name.getText(file));
        const signature=code.slice(node.getStart(file),node.body.getStart(file));
        const input=args[0];
        const body=name==='makeBlock'
          ? `const result=__trace_${name}(${args.join(',')}); const source=__c1Inputs.get(${input}); if(source){__c1Clones.set(result,source);__c1Records.push({block:result,source,tokens:__c1InputTokens(input)});} return result;`
          : `const source=__c1Snapshot(${input}); const result=__trace_${name}(${args.join(',')}); __c1JSON.set(result,source); return result;`;
        edits.push({start:node.end,end:node.end,text:`\n${signature}{${body}}`});
      }
      if(ts.isVariableDeclaration(node)&&['strip','adapt'].includes(node.name.getText(file))&&ts.isArrowFunction(node.initializer)) {
        const arrow=node.initializer, body=arrow.body;
        if(ts.isParenthesizedExpression(body)&&ts.isObjectLiteralExpression(body.expression)) {
          const input=arrow.parameters[0].name.getText(file);
          edits.push({start:body.getStart(file),end:body.end,text:`__c1Input(${input}, ${body.getText(file)})`});
        }
      }
      if(ts.isCallExpression(node)&&node.expression.getText(file)==='cloneProjectedBlock') {
        edits.push({start:node.expression.getStart(file),end:node.expression.end,text:'__c1ProjectedClone'});
      }
      ts.forEachChild(node,visit);
    };visit(file);
    for(const e of edits.sort((a,b)=>b.start-a.start))code=code.slice(0,e.start)+e.text+code.slice(e.end);
    return {code:code+`\n
const __c1JSON=new WeakMap<object,any>(), __c1Inputs=new WeakMap<object,any>(), __c1Clones=new WeakMap<object,any>();
const __c1Records:any[]=[];
export function c1TakeClones(){return __c1Records.splice(0);}
function __c1InputTokens(input:NewBlock){const tokens=new Set<string>();const walk=(b:NewBlock)=>{if(b.props?.c1Witness)tokens.add('block:'+b.props.c1Witness);const text=typeof b.text==='string'?b.text:(b.text??[]).map(r=>r.t).join('');for(const m of text.matchAll(/\\[\\[edit-\\d+\\]\\]/g))tokens.add(m[0]);b.children?.forEach(walk);};walk(input);return tokens;}
function __c1Snapshot(b:BlockMap){
  const item=(b as any)._item;if(!item)return undefined;
  const tokens=new Set<string>();
  const walk=(n:BlockMap)=>{const witness=(n.get('props') as any)?.get('c1Witness');if(witness)tokens.add('block:'+witness);const text=n.get('text');if(text instanceof Y.Text)for(const m of text.toString().matchAll(/\\[\\[edit-\\d+\\]\\]/g))tokens.add(m[0]);const children=n.get('children');if(children instanceof Y.Array)for(const c of children)walk(c);};walk(b);
  return {key:item.id.client+'.'+item.id.clock,tokens};
}
function __c1Input(json:object,input:NewBlock){const source=__c1JSON.get(json)??__c1Inputs.get(json);if(source)__c1Inputs.set(input,source);return input;}
function __c1ProjectedClone(json:any,...args:any[]){
  const input=cloneProjectedBlock(json,...args);
  const link=(a:any,b:any)=>{__c1Input(a,b);a.children?.forEach((child:any,i:number)=>link(child,b.children[i]));};
  link(json,input);return input;
}
export function c1CloneSource(block:BlockMap):{key:string;tokens:Set<string>}|undefined{return __c1Clones.get(block);}
`,map:null};
  }};
}
