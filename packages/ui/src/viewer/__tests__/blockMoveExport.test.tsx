import * as Y from 'yjs';
import {cleanup, render} from '@testing-library/react';
import {afterEach, expect, it} from 'vitest';
import {readIsland, type PageSnapshot} from '@book.dev/sdk';
import {createSeededDoc, decodeSnapshot, encodeSnapshot, moveBlock, rootBlocks, type BlockDocSnapshot} from '@/blockeditor/model';
import {toHtml} from '@/export/toHtml';
import {ViewerApp} from '../ViewerApp';
import type {IslandPageJson} from '../types';

afterEach(cleanup);

it.each([false, true])('C1-MOVE export preserves both distinctly identified copies (raw duplicates: %s)', raw => {
  const a = createSeededDoc([
    {id: 'moving', type: 'togglelist', text: 'Moved heading', children: [
      {id: 'child', type: 'paragraph', text: 'Preserved child'},
    ]},
    {id: 'tail', type: 'paragraph', text: 'Tail'},
  ]);
  const b = new Y.Doc();
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  a.clientID = 10;
  b.clientID = 20;
  try {
    // Disconnected peers move the same container before either update arrives.
    moveBlock(a, 'moving', null, 2);
    moveBlock(b, 'moving', null, 0);
    const updates = [a, b].map(doc => Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(a, updates[1], 'net');
    Y.applyUpdate(b, updates[0], 'net');
    const snapshot: PageSnapshot = {
      editor: 'blocks', blockdoc: raw ? {v: 1, update: btoa(String.fromCharCode(...Y.encodeStateAsUpdate(a))), blocks: []} : encodeSnapshot(a), editorjs: {blocks: []}, values: [], names: [],
    };
    const html = toHtml(snapshot, 'Conflict export', '', undefined, {id: 'exported'});
    const island = readIsland<IslandPageJson>(html)!;
    if (raw) expect(island.data).not.toEqual(snapshot); // Rebuild unresolved binary with both copies.
    else expect(island.data).toEqual(snapshot); // Unique IDs: preserve the island bytes.
    const exported = island.data.blockdoc as BlockDocSnapshot;
    expect(exported.blocks.filter(block => block.id === 'moving')).toHaveLength(1);
    const fresh = decodeSnapshot(exported);
    try {
      // Viewer hydration prefers these binary bytes; unique JSON alone is insufficient.
      expect(rootBlocks(fresh).toArray().filter(block => block.get('id') === 'moving')).toHaveLength(1);
    } finally { fresh.destroy(); }
    const {container} = render(<ViewerApp source={island} />);
    expect(container.querySelectorAll('[data-block-row="moving"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-block-row="child"]')).toHaveLength(1);
    expect(container.textContent?.match(/Preserved child/g)).toHaveLength(2);
  } finally { a.destroy(); b.destroy(); }
});
