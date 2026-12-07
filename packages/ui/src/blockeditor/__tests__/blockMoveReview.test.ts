import {replay, replayWithRepair, schedules} from './replicaHarness';
import * as Y from 'yjs';
import {expect, test, describe, afterAll} from 'vitest';
import {createSeededDoc as rawCreateSeededDoc, setIdentityRepairWritable, rootBlocks, moveBlock, insertBlock, findBlock, blockChildren, docToJSON, encodeSnapshot, decodeSnapshot, removeBlock} from '../model';

describe.each([false,true])('R6 review scenarios repair=%s',writable=>{
  let writes=0;const monitored=new WeakSet<Y.Doc>();
  const monitor=(doc:Y.Doc)=>{if(monitored.has(doc))return;monitored.add(doc);setIdentityRepairWritable(doc,writable);doc.on('update',(_u:Uint8Array,origin:unknown)=>{if(origin==='block-identity')writes++;});};
  const createSeededDoc=(...args:Parameters<typeof rawCreateSeededDoc>)=>{const doc=rawCreateSeededDoc(...args);monitor(doc);return doc;};
  afterAll(()=>{if(writable)expect(writes).toBeGreaterThan(0);else expect(writes).toBe(0);(globalThis as unknown as {process:{stdout:{write(s:string):void}}}).process.stdout.write(`C1_REVIEW_REPAIR writable=${writable} writes=${writes}\n`);});

  const seed = () => createSeededDoc([
    {id: 'T', type: 'togglelist', children: [{id: 'x', type: 'paragraph', text: 'original'}]},
    {id: 'y', type: 'paragraph', text: 'unique'},
    {id: 'z', type: 'paragraph'}, {id: 'end', type: 'paragraph'},
  ]);
  const ids = (blocks: ReturnType<typeof docToJSON>): string[] => blocks.flatMap(b => [b.id, ...ids(b.children ?? [])]);
  async function exchange(a: Y.Doc, b: Y.Doc) {
    [a,b].forEach(monitor);
    for(let turn=0;turn<4;turn++){[a,b].forEach(docToJSON);await Promise.resolve();await Promise.resolve();const aa=Y.encodeStateAsUpdate(a),bb=Y.encodeStateAsUpdate(b);Y.applyUpdate(a,bb,'net');Y.applyUpdate(b,aa,'net');}
  }
  for (const edit of ['move', 'insert'] as const) test(`Q1 losing container preserves unique ${edit} child on peers and reload`, async () => {
    const a = seed(), b = seed(); a.clientID = 10; b.clientID = 20;
    moveBlock(a, 'T', null, 4);
    if (edit === 'move') moveBlock(a, 'y', 'T', 0);
    else insertBlock(a, blockChildren(findBlock(a, 'T')!.block)!, 0, {id: 'new', type: 'paragraph', text: 'new'});
    moveBlock(b, 'T', null, 2);
    await exchange(a, b);
    const fresh = decodeSnapshot(encodeSnapshot(a));
    for (const doc of [a, b, fresh]) {
      expect(ids(docToJSON(doc))).toContain(edit === 'move' ? 'y' : 'new');
      expect(findBlock(doc, edit === 'move' ? 'y' : 'new')).not.toBeNull();
      expect(docToJSON(doc)).toEqual(docToJSON(a));
    }
    [a, b, fresh].forEach(d => d.destroy());
  });
  test('Q3 ambiguous legacy copies remain distinct and deleting one preserves the other', async () => {
    const a = createSeededDoc([{id: 'same', type: 'paragraph', text: 'one'}, {id: 'same', type: 'paragraph', text: 'two'}]);
    for (const block of rootBlocks(a)) block.delete('_openbookMoveOrigin');
    expect(docToJSON(a)).toHaveLength(2);
    expect(new Set(ids(docToJSON(a))).size).toBe(2);
    const fresh = decodeSnapshot(encodeSnapshot(a));
    expect(docToJSON(fresh)).toEqual(docToJSON(a));
    removeBlock(a, docToJSON(a)[0].id);
    expect(docToJSON(a)).toHaveLength(1);
    expect(rootBlocks(a).length).toBe(1);
    a.destroy(); fresh.destroy();
  });

  test('Q3 mixed-version unmarked moves and diverged legacy containers never hide content', async () => {
    const {blockText} = await import('../model');
    const a = seed(), old = seed(); a.clientID = 10; old.clientID = 20;
    moveBlock(a, 'T', null, 4);
    // Exact old clone/delete/insert operation: private move provenance is absent.
    const found = findBlock(old, 'T')!;
    const copy = found.block.clone();
    found.parent.delete(found.index, 1);
    rootBlocks(old).push([copy]);
    const strip = (list: Y.Array<import('../model').BlockMap>): void => {
      for (const block of list) { block.delete('_openbookMoveOrigin'); const children = blockChildren(block); if (children) strip(children); }
    };
    strip(rootBlocks(old));
  blockText(findBlock(old, 'x')!.block)!.insert(0, 'old peer:');
  await exchange(a, old);
  const fresh = decodeSnapshot(encodeSnapshot(a));
  for (const doc of [a, old, fresh]) {
    const blocks = docToJSON(doc);
    expect(blocks.filter(b => b.type === 'togglelist')).toHaveLength(2);
    expect(new Set(ids(blocks)).size).toBe(ids(blocks).length);
    expect(JSON.stringify(blocks)).toContain('old peer:');
    expect(blocks).toEqual(docToJSON(a));
  }
  [a, old, fresh].forEach(d => d.destroy());
  });

  test('R2 either peer undo restores its origin while retaining the other move copy', async () => {
    for (const peer of [0, 1]) {
      const docs = [seed(), seed()]; docs[0].clientID = 10; docs[1].clientID = 20;
      const history = docs.map(d => new Y.UndoManager(rootBlocks(d), {trackedOrigins: new Set(['local']), captureTimeout: 0}));
      moveBlock(docs[0], 'T', null, 4); moveBlock(docs[1], 'T', null, 2); await exchange(...docs as [Y.Doc, Y.Doc]);
      expect(docToJSON(docs[0]).filter(b => b.type === 'togglelist')).toHaveLength(2);
      history[peer].undo(); await exchange(...docs as [Y.Doc, Y.Doc]);
      expect(docToJSON(docs[0])[0].type).toBe('togglelist');
      expect(docToJSON(docs[0]).filter(b => b.type === 'togglelist')).toHaveLength(2);
      expect(new Set(ids(docToJSON(docs[0]))).size).toBe(ids(docToJSON(docs[0])).length);
      history.forEach(h => h.destroy()); docs.forEach(d => d.destroy());
    }
  });

  test('R2 Backspace does not merge a first child into a different move copy', async () => {
    const {mergeWithPrevious, blockPlainText} = await import('../model');
    const a = seed(), b = seed(); a.clientID = 10; b.clientID = 20;
    moveBlock(a, 'T', null, 4); moveBlock(a, 'y', 'T', 0);
    moveBlock(b, 'T', null, 2); await exchange(a, b);
    expect(mergeWithPrevious(a, 'y')).toBeNull();
    expect(blockPlainText(findBlock(a, 'x')!.block)).toBe('original');
    expect(findBlock(a, 'y')).not.toBeNull();
    await exchange(a, b); expect(docToJSON(a)).toEqual(docToJSON(b));
    a.destroy(); b.destroy();
  });

  test('Q3 pre-fix damaged containers with diverged content stay visible and independently deletable', async () => {
    const doc = createSeededDoc(['one', 'two'].map(text => ({id: 'T', type: 'togglelist', text, children: [{id: 'x', type: 'paragraph', text}]})));
    const strip = (list: ReturnType<typeof rootBlocks>): void => {
      for (const b of list) { b.delete('_openbookMoveOrigin'); const children = blockChildren(b); if (children) strip(children); }
    };
    strip(rootBlocks(doc));
    const before = docToJSON(doc);
    expect(before).toHaveLength(2);
    const fresh = decodeSnapshot(encodeSnapshot(doc));
    expect(docToJSON(fresh)).toEqual(before);
    removeBlock(doc, before[0].id);
    expect(docToJSON(doc)).toHaveLength(1);
    expect(docToJSON(doc)[0].text).toEqual(before[1].text);
    expect(docToJSON(doc)[0].children?.[0].text).toEqual(before[1].children?.[0].text);
    doc.destroy(); fresh.destroy();
  });

  test('Q3 moving an already re-identified copy keeps its distinct logical identity', async () => {
    const doc = createSeededDoc([{id: 'same', type: 'paragraph', text: 'one'}, {id: 'same', type: 'paragraph', text: 'two'}, {id: 'tail', type: 'paragraph'}]);
    const before = docToJSON(doc);
    const renamed = before.find(b => b.id.startsWith('~'))!;
    moveBlock(doc, renamed.id, null, 3);
    expect(findBlock(doc, renamed.id)).not.toBeNull();
    expect(docToJSON(doc).find(b => b.id === renamed.id)?.text).toEqual(renamed.text);
    expect(docToJSON(doc)).toHaveLength(3);
    doc.destroy();
  });

  test('R2 undo of a legacy move restores the source without deleting the other copy', async () => {
    const initial = seed();
    const strip = (list: ReturnType<typeof rootBlocks>): void => {
      for (const b of list) { b.delete('_openbookMoveOrigin'); const children = blockChildren(b); if (children) strip(children); }
    };
    strip(rootBlocks(initial));
    const docs = [10, 20].map(client => { const d = new Y.Doc(); Y.applyUpdate(d, Y.encodeStateAsUpdate(initial)); d.clientID = client; return d; });
    const history = new Y.UndoManager(rootBlocks(docs[0]), {trackedOrigins: new Set(['local']), captureTimeout: 0});
    moveBlock(docs[0], 'T', null, 4); moveBlock(docs[1], 'T', null, 2); await exchange(...docs as [Y.Doc, Y.Doc]);
    docToJSON(docs[0]); history.undo(); await exchange(...docs as [Y.Doc, Y.Doc]);
    expect(docToJSON(docs[0])[0].type).toBe('togglelist');
    expect(docToJSON(docs[0]).filter(b => b.type === 'togglelist')).toHaveLength(2);
    const fresh = decodeSnapshot(encodeSnapshot(docs[0])); expect(docToJSON(fresh)).toEqual(docToJSON(docs[0]));
    history.destroy(); initial.destroy(); docs.forEach(d => d.destroy()); fresh.destroy();
  });

  test('Q3 deterministic seed bytes remain compatible with the unmarked pre-fix format', async () => {
    const legacy = new Y.Doc(); legacy.clientID = 1;
    const block = new Y.Map<unknown>(); block.set('id', 'a'); block.set('type', 'paragraph');
    const text = new Y.Text(); text.insert(0, 'text'); block.set('text', text);
    rootBlocks(legacy).push([block]);
    const current = createSeededDoc([{id: 'a', type: 'paragraph', text: 'text'}]);
    expect(Y.encodeStateAsUpdate(current)).toEqual(Y.encodeStateAsUpdate(legacy));
    current.destroy(); legacy.destroy();
  });

  for (const edit of ['move', 'insert'] as const) test(`Q1 all 45 ${edit} schedules expose every raw live ID, with offline child preservation`, async () => {
    const all = schedules([['moveParent', 'editChild'], ['moveParent']]);
    expect(all).toHaveLength(45);
    for (const schedule of all) await (writable ? replayWithRepair : replay)({prepare:docs=>docs.forEach(monitor),
      schedule, replicas: 2, checkRawLiveIds: true,
      create: replica => { const doc = seed(); doc.clientID = 10 + replica; return doc; },
      local: (doc, op, replica) => {
        if (op === 'moveParent') moveBlock(doc, 'T', null, replica === 0 ? 4 : 2);
        else if (edit === 'move') moveBlock(doc, 'y', 'T', 0);
        else insertBlock(doc, blockChildren(findBlock(doc, 'T')!.block)!, 0, {id: 'new', type: 'paragraph', text: 'new'});
      },
      check: docs => {
      // A later move that already observed the first move can delete the raw
      // source before a concurrent child insertion arrives (also on main).
      // The disconnected conflict fixed here retains both source containers.
        const firstDelivery = schedule.steps.findIndex(step => step.kind === 'deliver');
        if (firstDelivery >= 3) docs.forEach(doc => expect(findBlock(doc, edit === 'move' ? 'y' : 'new')).not.toBeNull());
      },
    });
  });

  test('Q3 identity tuple delimiters cannot conflate unrelated replicated IDs', async () => {
    const doc = createSeededDoc([{id: 'a\0b', type: 'paragraph'}, {id: 'a', type: 'paragraph'}, {id: 'a', type: 'paragraph'}]);
    rootBlocks(doc).get(0).set('_openbookMoveOrigin', 'c');
    rootBlocks(doc).get(1).set('_openbookMoveOrigin', 'b\0c');
    rootBlocks(doc).get(2).set('_openbookMoveOrigin', 'z');
    expect(docToJSON(doc)).toHaveLength(3);
    doc.destroy();
  });
  test('Q3 arbitrary replicated origin strings cannot break alias projection', async () => {
    const doc = createSeededDoc([{id: 'a', type: 'paragraph'}, {id: 'a', type: 'paragraph'}]);
    rootBlocks(doc).get(0).set('_openbookMoveOrigin', '\ud800');
    rootBlocks(doc).get(1).set('_openbookMoveOrigin', 'ordinary');
    expect(docToJSON(doc)).toHaveLength(2);
    doc.destroy();
  });

  test('Q1 rescued children remain addressable by outdent through their logical parent', async () => {
    const {nestInToggle, parentBlockOf} = await import('../model');
    const a = seed(), b = seed(); a.clientID = 10; b.clientID = 20;
    moveBlock(a, 'T', null, 4); moveBlock(a, 'y', 'T', 0);
    moveBlock(b, 'T', null, 2); await exchange(a, b);
    expect(parentBlockOf(a, findBlock(a, 'y')!.parent)).toBe(findBlock(a, 'T')!.block);
    expect(nestInToggle(a, 'y', true)).toBe(true);
    expect(docToJSON(a).some(block => block.id === 'y')).toBe(true);
    await exchange(a, b); expect(docToJSON(a)).toEqual(docToJSON(b));
    const fresh = decodeSnapshot(encodeSnapshot(a)); expect(docToJSON(fresh)).toEqual(docToJSON(a));
    a.destroy(); b.destroy(); fresh.destroy();
  });

  test('Q5 deleting a row after concurrent table moves consumes its observed copies', async () => {
    const {makeTable, tableGrid, tableDeleteRow} = await import('../model');
    const initial = createSeededDoc([{...makeTable(2, 2), id: 'table'}, {id: 'tail', type: 'paragraph'}]);
    const docs = [10, 20].map(client => { const doc = new Y.Doc(); Y.applyUpdate(doc, Y.encodeStateAsUpdate(initial)); doc.clientID = client; return doc; });
    moveBlock(docs[0], 'table', null, 2); moveBlock(docs[1], 'table', null, 0); await exchange(...docs as [Y.Doc, Y.Doc]);
    tableDeleteRow(docs[0], 'table', 0);
    expect(tableGrid(findBlock(docs[0], 'table')!.block).rows).toHaveLength(1);
    await exchange(...docs as [Y.Doc, Y.Doc]);
    const fresh = decodeSnapshot(encodeSnapshot(docs[0]));
    for (const doc of [docs[1], fresh]) expect(docToJSON(doc)).toEqual(docToJSON(docs[0]));
    initial.destroy(); docs.forEach(d => d.destroy()); fresh.destroy();
  });


  test('R2 Backspace edits the adjacent empty copy and preserves the other copy children', async () => {
    const {mergeWithPrevious} = await import('../model');
    const base = () => createSeededDoc([{id: 'T', type: 'togglelist', children: []}, {id: 'y', type: 'paragraph'}, {id: 'z', type: 'paragraph'}]);
    const a = base(), b = base(); a.clientID = 10; b.clientID = 20;
    moveBlock(a, 'T', null, 3); moveBlock(a, 'y', 'T', 0);
    moveBlock(b, 'T', null, 1); await exchange(a, b);
    const adjacent = docToJSON(a).find(block => block.type === 'togglelist' && block.id !== 'T')!;
    expect(mergeWithPrevious(a, 'z')).toEqual({id: adjacent.id, offset: 0});
    expect(docToJSON(a).find(block => block.id === 'T')!.children!.map(block => block.id)).toEqual(['y']);
    a.destroy(); b.destroy();
  });

  test('Q5 replacing a meeting summary removes rescued old children', async () => {
    const {materializeMeetingSummary} = await import('../meetingSummaryBlocks');
    const base = () => createSeededDoc([{id: 'M', type: 'meeting', children: [{id: 'S', type: 'meetingsummary', children: []}]}, {id: 'y', type: 'paragraph', text: 'old'}, {id: 'z', type: 'paragraph'}]);
    const a = base(), b = base(); a.clientID = 10; b.clientID = 20;
    moveBlock(a, 'M', null, 3); moveBlock(a, 'y', 'S', 0);
    moveBlock(b, 'M', null, 1); await exchange(a, b);
    materializeMeetingSummary(a, findBlock(a, 'M')!.block, [{id: 'new', type: 'paragraph', text: 'replacement'}]);
    await exchange(a, b);
    const fresh = decodeSnapshot(encodeSnapshot(a));
    for (const doc of [a, b, fresh]) {
      expect(ids(docToJSON(doc))).not.toContain('y');
      expect(ids(docToJSON(doc))).toContain('new');
      expect(docToJSON(doc)).toEqual(docToJSON(a));
    }
    [a, b, fresh].forEach(doc => doc.destroy());
  });

});
