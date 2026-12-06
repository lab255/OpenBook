import * as Y from 'yjs';
import {expect,test} from 'vitest';
import {create,operations} from '@book.dev/ui/verification';
import {docToBlocksJSON,encodeServerBlockDoc} from './collabPersist';
test('B2 server projection and checkpoint encoding do not mutate the canonical document',()=>{
  const a=create(0),b=create(1);operations.move(a);operations.move(b);
  const doc=new Y.Doc();[a,b].forEach(d=>Y.applyUpdate(doc,Y.encodeStateAsUpdate(d)));
  const before=Y.encodeStateAsUpdate(doc);let writes=0;doc.on('update',()=>writes++);
  docToBlocksJSON(doc);encodeServerBlockDoc(doc);expect(writes).toBe(0);expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  [a,b,doc].forEach(d=>d.destroy());
});
