import {expect,test} from 'vitest';
import * as Y from 'yjs';
import {replaceText} from '../model';
import {diffText} from '../richtext';

for(const method of ['replaceText','diffText'] as const)test(`H1 ${method} preserves code points in minimal text splices`,()=>{
  const texts=['x😀😁y','x😁y','👩‍🚀 é','👨‍👩‍👧‍👦 😀','a𐐀𐐁b','a𐐁b','é👩🏽‍💻','è👩🏾‍💻'];
  for(const before of texts)for(const after of texts){
    const doc=new Y.Doc(),text=doc.getText('text');text.insert(0,before);
    if(method==='replaceText')replaceText(text,after);
    else {const diff=diffText(before,after);if(diff){text.delete(diff.start,diff.deleteLen);text.insert(diff.start,diff.insert);}}
    expect(text.toString(),JSON.stringify({before,after})).toBe(after);
    const reload=new Y.Doc();Y.applyUpdate(reload,Y.encodeStateAsUpdate(doc));
    expect(reload.getText('text').toString()).toBe(after);reload.destroy();doc.destroy();
  }
});

test('H1 extracted main corrupts emoji in ordinary replaceText and IME diff paths',async()=>{
  const {replaceText:oldReplace}=await import('virtual:revision-main-ui-model');
  const {diffText:oldDiff}=await import('virtual:revision-main-ui-richtext');
  for(const method of ['replace','diff']){
    const doc=new Y.Doc(),text=doc.getText('text');text.insert(0,'x😀😁y');
    if(method==='replace')oldReplace(text,'x😁y');else{const d=oldDiff(text.toString(),'x😁y')!;text.delete(d.start,d.deleteLen);text.insert(d.start,d.insert);}
    expect(text.toString()).not.toBe('x😁y');expect(text.toString()).toContain('\uFFFD');doc.destroy();
  }
});
