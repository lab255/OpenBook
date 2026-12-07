import * as Y from 'yjs';
import {expect, test} from 'vitest';
import {blockChildren, createSeededDoc, decodeSnapshot, docToJSON, encodeSnapshot, findBlock, moveBlock, moveBlocks, removeBlock, rootBlocks, visibleBlocks, blockId} from '../model';
import {blocksToHtml, blocksToMarkdown} from '../exportBlocks';
import {assertStructure, binaryReload} from './replicaHarness';

const seed = () => createSeededDoc([
  {id: 'group', type: 'togglelist', text: 'heading', children: [
    {id: 'child', type: 'paragraph', text: 'rich child'},
    {id: 'inner', type: 'togglelist', children: [{id: 'leaf', type: 'paragraph', text: 'leaf'}]},
  ]},
  {id: 'target', type: 'togglelist', children: []},
  {id: 'tail', type: 'paragraph', text: 'tail'},
]);
const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

/** Deliver states captured before delivery, so each peer resolves independently.
 * Repeated exchange must reach quiescence without emitting repair updates. */
function exchange(docs: Y.Doc[], order = docs.map((_, i) => i)): void {
  const updates = docs.map(doc => Y.encodeStateAsUpdate(doc));
  for (const sender of order) for (const receiver of order) {
    if (sender !== receiver) Y.applyUpdate(docs[receiver], updates[sender], 'net');
  }
}
function assertReplicas(docs: Y.Doc[]): void {
  const expected = docToJSON(docs[0]);
  for (const doc of docs) {
    expect(docToJSON(doc)).toEqual(expected);
    assertStructure(docToJSON(doc));
    const fresh = binaryReload(encodeSnapshot(doc));
    try { expect(docToJSON(fresh)).toEqual(expected); }
    finally { fresh.destroy(); }
  }
}

test('C1-MOVE three disconnected container moves preserve the surviving subtree under every delivery order', () => {
  for (const order of orders) {
    const docs = [10, 20, 30].map(client => { const doc = seed(); doc.clientID = client; return doc; });
    const content = docToJSON(docs[0])[0];
    try {
      moveBlock(docs[0], 'group', null, 3);
      moveBlock(docs[1], 'group', 'target', 0);
      moveBlock(docs[2], 'group', null, 1);
      exchange(docs, order);
      exchange(docs, [...order].reverse());
      assertReplicas(docs);
      for (const doc of docs) {
        expect(docToJSON(doc).find(block => block.id === 'group')).toEqual(content);
        expect(findBlock(doc, 'leaf')).not.toBeNull();
        expect(blockChildren(findBlock(doc, 'group')!.block)!.length).toBe(2);
      }
      // Repeated delivery must be quiescent: repairs cannot ping-pong.
      exchange(docs, order); // Deliver the bounded identity writes produced by materialization.
      let emissions = 0;
      docs.forEach(doc => doc.on('update', () => { emissions++; }));
      exchange(docs, order);
      expect(emissions).toBe(0);
    } finally { docs.forEach(doc => doc.destroy()); }
  }
});

test('C1-MOVE independent undo and redo after repaired moves cannot resurrect duplicate subtrees', () => {
  for (const reverse of [false, true]) {
    const docs = [10, 20].map(client => { const doc = seed(); doc.clientID = client; return doc; });
    const histories = docs.map(doc => new Y.UndoManager(rootBlocks(doc), {trackedOrigins: new Set(['local']), captureTimeout: 0}));
    try {
      moveBlock(docs[0], 'group', null, 3);
      moveBlock(docs[1], 'group', 'target', 0);
      exchange(docs);
      assertReplicas(docs);
      for (const action of ['undo', 'redo'] as const) {
        const order = reverse ? [1, 0] : [0, 1];
        for (const peer of order) histories[peer][action]();
        exchange(docs, order);
        exchange(docs);
        assertReplicas(docs);
        for (const doc of docs) expect(findBlock(doc, 'group')).not.toBeNull();
      }
    } finally {
      histories.forEach(history => history.destroy());
      docs.forEach(doc => doc.destroy());
    }
  }
});

test('C1-MOVE decode repairs previously persisted conflicting bytes without a JSON fallback', () => {
  const docs = [10, 20].map(client => { const doc = seed(); doc.clientID = client; return doc; });
  const raw = new Y.Doc();
  try {
    moveBlock(docs[0], 'group', null, 3);
    moveBlock(docs[1], 'group', 'target', 0);
    docs.forEach(doc => Y.applyUpdate(raw, Y.encodeStateAsUpdate(doc)));
    const bytes = Y.encodeStateAsUpdate(raw);
    const update = btoa(String.fromCharCode(...bytes));
    const fresh = decodeSnapshot({v: 1, update, blocks: []});
    try {
      assertStructure(docToJSON(fresh));
      expect(findBlock(fresh, 'group')).not.toBeNull();
      expect(findBlock(fresh, 'leaf')).not.toBeNull();
      const reloaded = binaryReload(encodeSnapshot(fresh));
      try { expect(docToJSON(reloaded)).toEqual(docToJSON(fresh)); }
      finally { reloaded.destroy(); }
    } finally { fresh.destroy(); }
  } finally { raw.destroy(); docs.forEach(doc => doc.destroy()); }
});

test('C1-MOVE a child moved concurrently inside competing parent copies is not deleted with the losing parent', () => {
  const a = seed(); a.clientID = 10;
  const b = seed(); b.clientID = 20;
  const c = new Y.Doc(); c.clientID = 30;
  try {
    moveBlock(a, 'group', null, 3);
    Y.applyUpdate(c, Y.encodeStateAsUpdate(a));
    moveBlock(b, 'group', null, 3);
    // C edits A's parent copy while B moves the same child out of B's copy.
    moveBlock(c, 'child', 'group', 2);
    moveBlock(b, 'child', null, 0);
    exchange([b, c]);
    exchange([b, c]);
    assertReplicas([b, c]);
    for (const doc of [b, c]) {
      expect(findBlock(doc, 'group')).not.toBeNull();
      expect(findBlock(doc, 'child')).not.toBeNull();
    }
  } finally { a.destroy(); b.destroy(); c.destroy(); }
});


test('C1-MOVE identity-only repair exposes both copies; later moves and deletes target only one', async () => {
  const docs = [10, 20].map(client => { const doc = seed(); doc.clientID = client; return doc; });
  try {
    moveBlock(docs[0], 'group', null, 3);
    moveBlock(docs[1], 'group', null, 1);
    exchange(docs);
    docs.forEach(docToJSON);
    await Promise.resolve();
    exchange(docs);
    for (const doc of docs) {
      docToJSON(doc);
      expect(rootBlocks(doc).toArray().filter(block => block.get('type') === 'togglelist')).toHaveLength(3);
      expect(visibleBlocks(rootBlocks(doc)).filter(block => blockId(block) === 'group')).toHaveLength(1);
      const before = Y.encodeStateAsUpdate(doc);
      expect(blocksToHtml(docToJSON(doc)).match(/rich child/g)).toHaveLength(2);
      expect(blocksToMarkdown(docToJSON(doc)).match(/rich child/g)).toHaveLength(2);
      expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    }
    // Move the original-ID copy; its independently identified sibling stays put.
    moveBlocks(docs[0], ['group', 'tail'], 'target', 0);
    exchange(docs);
    assertReplicas(docs);
    expect(findBlock(docs[0], 'group')!.parent).toBe(blockChildren(findBlock(docs[0], 'target')!.block));
    const history = new Y.UndoManager(rootBlocks(docs[0]), {trackedOrigins: new Set(['local']), captureTimeout: 0});
    try {
      removeBlock(docs[0], 'group');
      exchange(docs);
      expect(findBlock(docs[0], 'group')!.parent).toBe(rootBlocks(docs[0]));
      expect(docToJSON(docs[0]).filter(b => b.type === 'togglelist')).toHaveLength(2);
      history.undo();
      exchange(docs);
      assertReplicas(docs);
      expect(findBlock(docs[0], 'child')).not.toBeNull();
      history.redo();
      exchange(docs);
      assertReplicas(docs);
      expect(findBlock(docs[0], 'group')!.parent).toBe(rootBlocks(docs[0]));
      expect(docToJSON(docs[0]).filter(b => b.type === 'togglelist')).toHaveLength(2);
    } finally { history.destroy(); }
  } finally { docs.forEach(doc => doc.destroy()); }
});
