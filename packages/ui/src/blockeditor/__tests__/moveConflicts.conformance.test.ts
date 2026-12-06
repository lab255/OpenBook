import * as Y from 'yjs';
import {expect, test} from 'vitest';
import {exploreSchedules} from '@book.dev/verify';
import {blockId, blockText, createSeededDoc, docToJSON, encodeSnapshot, findBlock, moveBlock, moveBlocks, nestInToggle, removeBlock, rootBlocks, dropBeside, walkBlocks} from '../model';
import {assertNoHiddenLiveIds, assertSame, binaryReload, duplicateIds} from './replicaHarness';

const create = (id: number): Y.Doc => {
  const doc = createSeededDoc([
    {id: 'toggle', type: 'togglelist', children: [
      {id: 'child', type: 'paragraph', text: 'child'},
      {id: 'later', type: 'paragraph', text: 'later'},
    ]},
    {id: 'a', type: 'paragraph', text: 'abc'},
    {id: 'b', type: 'paragraph', text: 'def'},
  ]);
  doc.clientID = id;
  return doc;
};
type Edit = (doc: Y.Doc) => void;
const edits: Record<string, Edit> = {
  move: doc => moveBlock(doc, 'a', null, 3),
  multi: doc => moveBlocks(doc, ['a', 'b'], null, 0),
  indent: doc => { nestInToggle(doc, 'a'); },
  outdent: doc => { nestInToggle(doc, 'child', true); },
  later: doc => moveBlock(doc, 'later', null, 3),
  side: doc => dropBeside(doc, 'b', 'a', 'right'),
  delete: doc => removeBlock(doc, 'a'),
  text: doc => { blockText(findBlock(doc, 'a')!.block)!.insert(1, '!'); },
};

/** Two disconnected/poll-delayed replicas; all six local/delivery orders.
 * No wall-clock overlap or UI drag gesture is required to produce the race. */
async function race(a: Edit, b: Edit, inspect: (doc: Y.Doc, offline: boolean) => void): Promise<void> {
  const result = await exploreSchedules<{docs: Y.Doc[]; editsBeforeDelivery: number; firstDelivery: boolean}>({
    setup: () => ({docs: [create(10), create(20)], editsBeforeDelivery: 0, firstDelivery: false}),
    tasks: [a, b].map((edit, replica) => async (context, pause) => {
      edit(context.docs[replica]);
      context.docs.forEach(assertNoHiddenLiveIds);
      if (!context.firstDelivery) context.editsBeforeDelivery++;
      const update = Y.encodeStateAsUpdate(context.docs[replica]);
      await pause('reconnect/poll-delivery');
      context.firstDelivery = true;
      Y.applyUpdate(context.docs[1 - replica], update, 'net');
      context.docs.forEach(assertNoHiddenLiveIds);
    }),
    check: context => {
      assertSame(docToJSON(context.docs[0]), docToJSON(context.docs[1]), 'C1 convergence');
      for (const doc of context.docs) {
        const fresh = binaryReload(encodeSnapshot(doc));
        try { assertSame(docToJSON(fresh), docToJSON(doc), 'C2 binary reload'); assertNoHiddenLiveIds(fresh); }
        finally { fresh.destroy(); }
      }
      inspect(context.docs[0], context.editsBeforeDelivery === 2);
    },
    teardown: context => context.docs.forEach(doc => doc.destroy()),
  });
  expect(result.complete).toBe(true);
  expect(result.failures).toEqual([]);
  expect(result.schedules).toBe(6);
}

test.each([
  {a: 'move', b: 'move', duplicates: {a: 2}},
  {a: 'multi', b: 'multi', duplicates: {a: 2, b: 2}},
  {a: 'indent', b: 'indent', duplicates: {a: 2}},
  {a: 'outdent', b: 'outdent', duplicates: {child: 2, later: 2}},
  {a: 'outdent', b: 'later', duplicates: {later: 2}},
  {a: 'side', b: 'side', duplicates: {a: 2, b: 2}},
])('C1-MOVE $a/$b offline and poll-delayed edits retain unique identities', async ({a, b, duplicates}) => {
  let failures = 0;
  await race(edits[a], edits[b], (doc, offline) => {
    expect(duplicateIds(docToJSON(doc))).toEqual({});
    if (offline) {
      failures++;
      for (const id of Object.keys(duplicates)) {
        const original = findBlock(doc, id)!.block;
        const matching = [...walkBlocks(rootBlocks(doc))].filter(({block}) => blockText(block)?.toString() === blockText(original)?.toString());
        expect(matching).toHaveLength(2);
      }
    }
  });
  expect(failures).toBe(4);
});

test.each(['move', 'indent'])('KNOWN VIOLATION C1-MOVE-RESURRECT delete versus $s of the same block loses deletion', async move => {
  let resurrected = 0;
  await race(edits.delete, edits[move], (doc, offline) => {
    const copies = [...walkBlocks(rootBlocks(doc))].filter(({block}) => blockId(block) === 'a');
    expect(copies.length, 'C1-MOVE-RESURRECT disappeared: remove registry row and promote invariant').toBe(offline ? 1 : 0);
    if (offline) resurrected++;
  });
  expect(resurrected).toBe(4);
});

test('characterisation: delete versus same-target text deletes the block', async () => {
  // A delivered delete can make the subsequent typing target absent.
  const text: Edit = doc => {
    const found = findBlock(doc, 'a');
    if (found) blockText(found.block)!.insert(1, '!');
  };
  await race(edits.delete, text, doc => expect(findBlock(doc, 'a')).toBeNull());
});

test('characterisation: concurrent typing lost by moveBlocks is the documented accepted trade-off', async () => {
  await race(edits.text, doc => moveBlocks(doc, ['a'], null, 3), (doc, offline) => {
    expect(blockText(findBlock(doc, 'a')!.block)!.toString()).toBe(offline ? 'abc' : 'a!bc');
  });
});

test('C1-MOVE id-addressed deletion removes only the edited copy and preserves its sibling', async () => {
  await race(edits.move, edits.move, (doc, offline) => {
    if (!offline) return;
    const copies = [...walkBlocks(rootBlocks(doc))].filter(({block}) => blockId(block) === 'a');
    expect(findBlock(doc, 'a')!.block).toBe(copies[0].block);
    expect(copies).toHaveLength(1);
    const other = [...walkBlocks(rootBlocks(doc))].find(({block}) => block !== copies[0].block && blockText(block)?.toString() === 'abc')!.block;
    const otherId = blockId(other);
    blockText(copies[0].block)!.insert(0, 'edited:');
    removeBlock(doc, 'a');
    expect(findBlock(doc, 'a')?.block).toBe(other);
    expect([...walkBlocks(rootBlocks(doc))].some(({block}) => block === copies[0].block)).toBe(false);
    expect(findBlock(doc, otherId)?.block).toBe(other);
    expect(blockText(other)!.toString()).toBe('abc');
    expect(duplicateIds(docToJSON(doc))).toEqual({});
  });
});


test.each([['move','move'],['multi','multi'],['indent','indent'],['outdent','outdent'],['outdent','later'],['side','side']])('R2 three disconnected replicas %s/%s retain all move copies after reload', (a, b) => {
  const docs = [10,20,30].map(create);
  try {
    [a,b,a].forEach((op, peer) => edits[op](docs[peer]));
    const updates = docs.map(doc => Y.encodeStateAsUpdate(doc));
    for (const doc of docs) for (const update of updates) Y.applyUpdate(doc, update);
    for (let round = 0; round < 3; round++) {
      docs.forEach(assertNoHiddenLiveIds);
      const repairs = docs.map(doc => Y.encodeStateAsUpdate(doc));
      for (const doc of docs) for (const repair of repairs) Y.applyUpdate(doc, repair);
    }
    for (const doc of docs) {
      expect(duplicateIds(docToJSON(doc))).toEqual({});
      expect(docToJSON(doc)).toEqual(docToJSON(docs[0]));
      const fresh = binaryReload(encodeSnapshot(doc));
      try { assertNoHiddenLiveIds(fresh); expect(docToJSON(fresh)).toEqual(docToJSON(doc)); }
      finally { fresh.destroy(); }
    }
  } finally { docs.forEach(doc => doc.destroy()); }
});
