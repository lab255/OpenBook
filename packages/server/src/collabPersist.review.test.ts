import {afterEach, expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {PageRevisionConflictError, type StoredPage} from '@book.dev/sdk';
import {ServerAuthoritativePersister, encodeServerBlockDoc} from './collabPersist';
import {revisionDoc} from './testUtils/pageRevisionScenarios';
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});

test('R10 rejected checkpoints back off to a 30 second cap',async()=>{
  vi.useFakeTimers();vi.setSystemTime(0);vi.spyOn(console,'error').mockImplementation(()=>{});
  const doc=revisionDoc(),base=Y.encodeStateAsUpdate(doc),times:number[]=[];
  const persister=new ServerAuthoritativePersister({loadBase:async()=>base,saveDoc:async()=>{times.push(Date.now());throw new Error('offline');}});
  try {
    (doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0,'typed');
    await persister.ingest('page',Y.encodeStateAsUpdate(doc),'author');
    await vi.advanceTimersByTimeAsync(100_000);
    expect(times).toEqual([600,1800,4200,9000,18600,37800,67800,97800]);
  }finally{persister.forget('page');await persister.close();doc.destroy();}
});

test('R10 foreign checkpoint adopts durable replacement and drops the old cache without claiming its capture saved',async()=>{
  vi.useFakeTimers();vi.spyOn(console,'error').mockImplementation(()=>{});
  const old=revisionDoc(),replacement=revisionDoc(),base=Y.encodeStateAsUpdate(old);
  const page={id:'page',rev:4,data:{blockdoc:encodeServerBlockDoc(replacement)}} as StoredPage;
  const save=vi.fn(async()=>{throw new PageRevisionConflictError(page,'foreign-history');});
  const persister=new ServerAuthoritativePersister({loadBase:async()=>base,saveDoc:save});
  try {
    (old.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0,'old typing');
    await persister.ingest('page',Y.encodeStateAsUpdate(old),'author');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(1);expect(persister.size()).toBe(0);expect(persister.savedStateVector('page')).toBeNull();
  }finally{persister.forget('page');await persister.close();old.destroy();replacement.destroy();}
});


test('R3 cached checkpoint carries its loaded revision and advances only after acceptance',async()=>{
  vi.useFakeTimers();
  const doc=revisionDoc(),base=Y.encodeStateAsUpdate(doc);
  const revisions:unknown[]=[];
  const persister=new ServerAuthoritativePersister({
    loadBase:async()=>({update:base,rev:7}),
    saveDoc:async(_id,blockdoc,_authors,expectedRev)=>{
      revisions.push(expectedRev);
      return {id:'page',rev:8+revisions.length-1,data:{blockdoc}} as StoredPage;
    },
  });
  try {
    const text=doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text;
    text.insert(0,'first');await persister.ingest('page',Y.encodeStateAsUpdate(doc),'author');
    await vi.advanceTimersByTimeAsync(600);
    text.insert(0,'second');await persister.ingest('page',Y.encodeStateAsUpdate(doc),'author');
    await vi.advanceTimersByTimeAsync(600);
    expect(revisions).toEqual([7,8]);
  }finally{persister.forget('page');await persister.close();doc.destroy();}
});
