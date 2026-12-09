import {test} from 'vitest';
import * as Y from 'yjs';
import {revisionDoc} from './testUtils/pageRevisionScenarios';
import {encodeServerBlockDoc} from './collabPersist';

test('non-gating stored versus submitted coverage decode cost',()=>{
  const doc=revisionDoc(5000,10000001);
  try {
    const submitted=encodeServerBlockDoc(doc).update;
    const text=doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text;
    for(let i=0;i<1000;i++){text.insert(0,`history-${i}`);text.delete(0,1);}
    const stored=encodeServerBlockDoc(doc).update;
    for(const [side,value] of [['stored',stored],['submitted',submitted]] as const){
      const samples:number[]=[];
      for(let i=0;i<9;i++){const at=performance.now();const bytes=Uint8Array.from(atob(value),c=>c.charCodeAt(0));Y.decodeUpdate(bytes);if(i>=2)samples.push(performance.now()-at);}
      process.stdout.write(JSON.stringify({probe:'coverage decode split',side,bytes:atob(value).length,meanMs:samples.reduce((a,b)=>a+b,0)/samples.length,samples})+'\n');
    }
  }finally{doc.destroy();}
});
