import {expect, test} from 'vitest';
import * as Y from 'yjs';
import {seedJsonPage} from '../jsonSeed';
import {createDoc, decodeSnapshot, encodeSnapshot, blockText, findBlock, type BlockDocSnapshot} from '../model';
import {emptyPageSnapshot} from '@book.dev/sdk';
import {Awareness} from 'y-protocols/awareness';
import mainSeeds from './fixtures/revision-main-seeds.json';

test('same JSON base seeds byte-identically, object order does not matter, different bases do not collide', async () => {
  const snapshot = {...emptyPageSnapshot(), blockdoc: {blocks: [{id: 'p', type: 'paragraph', text: [{t: 'base'}], props: {b: 2, a: 1}}]}};
  const reordered = {...snapshot, blockdoc: {blocks: [{...snapshot.blockdoc.blocks[0], props: {a: 1, b: 2}}]}};
  const a = await seedJsonPage('p', snapshot, 1), b = await seedJsonPage('p', reordered, 1);
  expect(Y.encodeStateAsUpdate(a)).toEqual(Y.encodeStateAsUpdate(b));
  expect(Y.encodeStateVector(a)).toEqual(Y.encodeStateVector(b));
  const different = await seedJsonPage('p', snapshot, 2);
  const edited = await seedJsonPage('p', {...snapshot, blockdoc: {blocks: [{...snapshot.blockdoc.blocks[0], text: [{t: 'different'}]}]}}, 1);
  expect(Y.encodeStateVector(a)).not.toEqual(Y.encodeStateVector(edited));
  edited.destroy();
  expect(Y.encodeStateVector(a)).not.toEqual(Y.encodeStateVector(different));
  const seedId = [...Y.decodeStateVector(Y.encodeStateVector(a)).keys()][0];
  expect(seedId).toBeGreaterThanOrEqual(2 ** 32); expect(a.clientID).toBeLessThan(2 ** 32);
  const text = blockText(findBlock(a, 'p')!.block)!;
  const undo = new Y.UndoManager(text); const awareness = new Awareness(a);
  const client = a.clientID; text.insert(4, ' typed');
  expect(Y.decodeStateVector(Y.encodeStateVector(a)).get(client)).toBeGreaterThan(0);
  undo.undo(); expect(text.toString()).toBe('base');
  expect(awareness.clientID).toBe(client);
  awareness.destroy(); undo.destroy(); a.destroy(); b.destroy(); different.destroy();
});

test('main two-random-seed race: last replacement loses typing; relay union duplicates blocks', () => {
  // Main's decodeSnapshot fallback and whole-snapshot store replacement are
  // unchanged controls: independent random seeds of the same JSON page.
  expect(mainSeeds.legacyRestore).toBe('pre-restore');
  expect(mainSeeds.legacyWrite).toEqual({text: 'legacy write', exactPriorCaptured: false});
  expect(mainSeeds.main).toBe('a99c1acbf0a8d1f6a4031e47410494e11d35c210');
  expect(mainSeeds.cases).toEqual([
    {relay: false, reverse: false, texts: ['base B'], blocks: 1},
    {relay: false, reverse: true, texts: ['base A'], blocks: 1},
    {relay: true, reverse: false, texts: ['base A', 'base B'], blocks: 2},
    {relay: true, reverse: true, texts: ['base A', 'base B'], blocks: 2},
  ]);
  const seed = createDoc([{id: 'p', type: 'paragraph', text: 'base'}]);
  const json = {...encodeSnapshot(seed), update: undefined} as unknown as BlockDocSnapshot;
  for (const reverse of [false, true]) {
    const a = decodeSnapshot(json), b = decodeSnapshot(json);
    blockText(findBlock(a, 'p')!.block)!.insert(4, ' A');
    blockText(findBlock(b, 'p')!.block)!.insert(4, ' B');
    const captures = [Y.encodeStateAsUpdate(a), Y.encodeStateAsUpdate(b)];
    const reload = new Y.Doc(); Y.applyUpdate(reload, captures[reverse ? 0 : 1]);
    expect(reload.getArray('blocks').length).toBe(1);
    expect(blockText(findBlock(reload, 'p')!.block)!.toString()).toBe(reverse ? 'base A' : 'base B');
    Y.applyUpdate(a, captures[1]);
    expect(a.getArray('blocks').length).toBe(2); // both strings survive only in duplicate blocks
    a.destroy(); b.destroy(); reload.destroy();
  }
  seed.destroy();
});

test('separate module instances seed the full catalogue, generated table ids, aliases and canvas deterministically', async () => {
  const {BLOCK_TYPE_CATALOGUE} = await import('@book.dev/sdk');
  const {materializePageSeed} = await import('@openbook/revision-test');
  const {registerPropsConstructor, registerPropsProjection, docToJSON, makeTable} = await import('../model');
  const {constructCanvasProps, projectCanvas} = await import('../canvas/schema');
  registerPropsConstructor('canvas', constructCanvasProps);
  const unregister = registerPropsProjection('canvas', projectCanvas);
  const modulePath = '../jsonSeed.ts?independent-instance';
  const independent = await import(modulePath) as typeof import('../jsonSeed');
  try {
    for (const entry of BLOCK_TYPE_CATALOGUE) {
      const blocks = [{id: 'duplicate', type: entry.type, ...(entry.nature === 'text' ? {text: [{t: 'text', a: {b: true}}]} : {}),
        ...(entry.nature === 'container' ? {children: [{type: 'paragraph', text: [{t: 'nested'}]}]} : {})},
      {id: 'duplicate', type: 'paragraph', text: [{t: 'alias'}]}];
      if (entry.type === 'table') {
        const strip = (node: import('../model').NewBlock): import('../model').NewBlock => ({...node, id: undefined, children: node.children?.map(strip)});
        blocks[0] = {...strip(makeTable(2, 3)), id: 'duplicate'} as typeof blocks[0];
      }
      const snapshot = {...emptyPageSnapshot(), blockdoc: {blocks}};
      const a = await seedJsonPage('catalogue', snapshot, 3), b = await independent.seedJsonPage('catalogue', snapshot, 3);
      expect(Y.encodeStateAsUpdate(a), entry.type).toEqual(Y.encodeStateAsUpdate(b));
      expect(Y.encodeStateVector(a), entry.type).toEqual(Y.encodeStateVector(b));
      const server = await materializePageSeed('catalogue', snapshot, 3);
      expect((server.blockdoc as BlockDocSnapshot).update, entry.type).toBe(encodeSnapshot(a).update);
      expect(docToJSON(a)).toEqual(docToJSON(b));
      a.destroy(); b.destroy();
    }
    for (const mode of ['constant', 'variable'] as const) {
      const {seed} = await import('../canvas/generatedHarness');
      const canvas = new Y.Doc(); Y.applyUpdate(canvas, seed(mode));
      const snapshot = {...emptyPageSnapshot(), blockdoc: {blocks: docToJSON(canvas)}};
      const a = await seedJsonPage('canvas', snapshot, 1), b = await independent.seedJsonPage('canvas', snapshot, 1);
      expect(Y.encodeStateAsUpdate(a)).toEqual(Y.encodeStateAsUpdate(b));
      expect(docToJSON(a)).toEqual(docToJSON(canvas));
      expect((await materializePageSeed('canvas', snapshot, 1)).blockdoc).toMatchObject({update:encodeSnapshot(a).update});
      a.destroy(); b.destroy(); canvas.destroy();
    }
  } finally { unregister(); }
});

test('an explicitly colliding live ID is reassigned by Yjs; nondeterministic codecs use the fallback', async () => {
  const {registerPropsConstructor} = await import('../model');
  const base = {...emptyPageSnapshot(), blockdoc: {blocks: [{id: 'p', type: 'paragraph', text: [{t: 'base'}]}]}};
  const seeded = await seedJsonPage('collision', base, 1);
  const id = [...Y.decodeStateVector(Y.encodeStateVector(seeded)).keys()][0];
  const user = new Y.Doc(); user.clientID = id;
  Y.applyUpdate(user, Y.encodeStateAsUpdate(seeded));
  expect(user.clientID).not.toBe(id); expect(user.clientID).toBeLessThan(2 ** 32);
  let serial = 0;
  registerPropsConstructor('non-deterministic-test', () => new Y.Map([['random', ++serial]]));
  await expect(seedJsonPage('fallback', {...base, blockdoc: {blocks: [{id: 'x', type: 'non-deterministic-test', props: {value: 1}}]}}, 1)).rejects.toThrow('not deterministic');
  seeded.destroy(); user.destroy();
});


test('JSON string text seeds identically in server and independent client modules',async()=>{
  const {materializePageSeed}=await import('@openbook/revision-test');
  const input={...emptyPageSnapshot(),editor:'blocks',blockdoc:{blocks:[{id:'p',type:'paragraph',text:'plain string'}]}};
  const a=await seedJsonPage('strings',input,1);
  try {expect((await materializePageSeed('strings',input,1)).blockdoc).toMatchObject({update:encodeSnapshot(a).update});expect(blockText(findBlock(a,'p')!.block)!.toString()).toBe('plain string');}
  finally {a.destroy();}
});
