import * as Y from 'yjs';
import {expect, test} from 'vitest';
import {createSeededDoc, docToJSON, findBlock, moveBlock, type BlockJSON, type BlockMap, type NewBlock, type InlineAttrs} from '../model';
const workerProcess = (globalThis as unknown as {process: {
  cpuUsage(previous?: {user: number; system: number}): {user: number; system: number};
  stdout: {write(value: string): void};
}}).process;
const shape: NewBlock[] = Array.from({length: 500}, (_, i) => ({id: `t${i}`, type: 'togglelist', children: Array.from({length: 9}, (_, j) => ({id: `p${i}-${j}`, type: 'paragraph', text: 'text'}))}));

// Main's raw operations, restricted to this paragraph/toggle fixture. Keeping
// the reference in the worker measures the same machine/load; CPU time excludes
// descheduling by parallel test files. The production code is never mocked.
function* mainWalk(list: Y.Array<BlockMap>): Generator<{block: BlockMap; parent: Y.Array<BlockMap>; index: number}> {
  for (let i = 0; i < list.length; i++) {
    const block = list.get(i);
    yield {block, parent: list, index: i};
    const children = block.get('children') as Y.Array<BlockMap> | undefined;
    if (children) yield* mainWalk(children);
  }
}
function mainFind(doc: Y.Doc, id: string) {
  for (const entry of mainWalk(doc.getArray('blocks'))) if (entry.block.get('id') === id) return entry;
  return null;
}
function mainBlockJSON(block: BlockMap): BlockJSON {
  const json: BlockJSON = {id: block.get('id') as string, type: block.get('type') as BlockJSON['type']};
  const text = block.get('text') as Y.Text | undefined;
  if (text) json.text = (text.toDelta() as {insert: string; attributes?: InlineAttrs}[]).map(op => ({t: op.insert as string, ...(op.attributes && Object.keys(op.attributes).length ? {a: op.attributes} : {})}));
  const props = block.get('props') as Y.Map<unknown> | undefined;
  if (props?.size) json.props = Object.fromEntries(props.entries());
  const children = block.get('children') as Y.Array<BlockMap> | undefined;
  if (children) json.children = children.map(mainBlockJSON);
  return json;
}
function mainMoveLastLeaf(doc: Y.Doc): void {
  doc.transact(() => {
    const found = mainFind(doc, 'p499-8')!;
    const json = mainBlockJSON(found.block);
    const clone = new Y.Map<unknown>();
    clone.set('id', json.id); clone.set('type', json.type);
    const text = new Y.Text();
    let at = 0;
    for (const run of json.text ?? []) { text.insert(at, run.t, run.a ?? {}); at += run.t.length; }
    clone.set('text', text);
    found.parent.delete(found.index, 1);
    doc.getArray<BlockMap>('blocks').insert(0, [clone]);
    // Main's prune pass visits every block. This fixture has no columns to prune.
    for (const {block} of mainWalk(doc.getArray('blocks'))) {
      const type = block.get('type');
      if (type === 'column' || type === 'columns') throw new Error('benchmark fixture outside reference scope');
    }
  }, 'local');
}

test.each([1, 200])('R3 nested 5000-block operations with %i client IDs stay within three times main', clients => {
  const seed = createSeededDoc(shape);
  for (let i = 0; i < clients; i++) { seed.clientID = 1000 + i; seed.getMap('client-history').set(String(i), i); }
  const bytes = Y.encodeStateAsUpdate(seed); seed.destroy();
  const operations: Array<[(doc: Y.Doc) => unknown, (doc: Y.Doc) => unknown]> = [
    [doc => mainFind(doc, 'p499-8'), doc => findBlock(doc, 'p499-8')],
    [doc => doc.getArray<BlockMap>('blocks').map(mainBlockJSON), doc => docToJSON(doc)],
    [mainMoveLastLeaf, doc => moveBlock(doc, 'p499-8', null, 0)],
  ];
  // Warm both implementations before taking 24 samples; the 3x limit is unchanged.
  const measurements: number[][] = [];
  for (const [baseline, current] of operations) {
    const samples: number[][] = [[], []];
    for (let i = 0; i < 36; i++) {
      for (const which of i % 2 ? [1, 0] : [0, 1]) {
        const doc = new Y.Doc(); Y.applyUpdate(doc, bytes);
        const start = workerProcess.cpuUsage();
        (which ? current : baseline)(doc);
        const elapsed = workerProcess.cpuUsage(start);
        if (i >= 12) samples[which].push((elapsed.user + elapsed.system) / 1000);
        doc.destroy();
      }
    }
    const medians = samples.map(values => values.sort((a, b) => a - b)[12]);
    measurements.push(medians);

  }
  workerProcess.stdout.write(`5000 blocks [main,current] CPU ms (find/JSON/move): ${JSON.stringify(measurements)}\n`);
  for (const medians of measurements) expect(medians[1], `main/current CPU ms ${JSON.stringify(medians)}`).toBeLessThan(medians[0] * 3);
}, 30_000);
