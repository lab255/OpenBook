import {expect, test} from 'vitest';
import * as Y from 'yjs';
import {snapshotTableView, type PageSnapshot} from '@book.dev/sdk';
import {type BlockJSON, findBlock, tableColumns, tableMoveColumn, tableMergeCells, tablePasteGrid, blocksToHtml, blocksToMarkdown, projectBlocksForExport, readCanvas, readViewerCanvas, props, createShape} from '@book.dev/ui/verification';
import {docToBlocksJSON, encodeServerBlockDoc} from './collabPersist';
import {createSeededDoc, binaryReload, docToJSON, migrateLegacyBlocks} from '@book.dev/ui/verification';
import {create, operations, type Op} from '@book.dev/ui/verification';
import {assertSame, assertStructure, replay, schedules} from '@book.dev/ui/verification';

import {normalizeTableChildren} from './testUtils/tableProjection';

const tableOps = new Set<Op>(['row', 'column', 'rowMove']);

test('C1/C2 server parity on every non-table operation pair, including server binary reload', () => {
  let count = 0;
  const alphabet = (Object.keys(operations) as Op[]).filter(op => !tableOps.has(op));
  for (const a of alphabet) for (const b of alphabet) for (const schedule of schedules([[a], [b]])) {
    replay({schedule, replicas: 2, create, local: (doc, op, r) => { operations[op](doc, r); },
      check: docs => {
        for (const doc of docs) {
          assertStructure(docToJSON(doc));
          assertSame(docToBlocksJSON(doc), docToJSON(doc), 'C1 server projection');
          const fresh = binaryReload(encodeServerBlockDoc(doc));
          try { assertSame(docToJSON(fresh), docToJSON(doc), 'C2 server binary reload'); }
          finally { fresh.destroy(); }
        }
      }});
    count++;
  }
  expect(count).toBe(486);
});

test('KNOWN VIOLATION C1-TABLE-PROJECTION server uses physical rather than rendered table order', () => {
  // Minimal trace: seed 2×2 table, move its first row to the end, persist.
  const doc = create(0);
  try {
    assertSame(docToBlocksJSON(doc), docToJSON(doc), 'initial parity');
    operations.rowMove(doc);
    expect(docToBlocksJSON(doc), 'C1-TABLE-PROJECTION disappeared: remove registry row and promote invariant').not.toEqual(docToJSON(doc));
    expect(() => assertSame(docToBlocksJSON(doc), docToJSON(doc), 'C1 server projection')).toThrow(/C1 server projection/);
    const fresh = binaryReload(encodeServerBlockDoc(doc));
    try {
      expect(docToJSON(fresh)).toEqual(docToJSON(doc));
      expect(encodeServerBlockDoc(doc).blocks).not.toEqual(docToJSON(fresh));
    } finally { fresh.destroy(); }
  } finally { doc.destroy(); }
});

test('KNOWN VIOLATION C1-TABLE-PROJECTION all table-containing operation pairs retain the same server/client discrepancy after reload', () => {
  let count = 0;
  const alphabet = Object.keys(operations) as Op[];
  for (const a of alphabet) for (const b of alphabet) {
    if (!tableOps.has(a) && !tableOps.has(b)) continue;
    for (const schedule of schedules([[a], [b]])) {
      replay({schedule, replicas: 2, create, local: (doc, op, r) => { operations[op](doc, r); },
        check: docs => {
          for (const doc of docs) {
            const fresh = binaryReload(encodeServerBlockDoc(doc));
            try {
              expect(docToBlocksJSON(fresh)).toEqual(docToBlocksJSON(doc));
              expect(docToJSON(fresh)).toEqual(docToJSON(doc));
              assertSame(normalizeTableChildren(docToBlocksJSON(doc)), docToJSON(doc), 'C1 only table-child ordering may differ');
            } finally { fresh.destroy(); }
          }
        }});
      count++;
    }
  }
  expect(count, 'all table-containing pairs exercised').toBe(378);
});

test.each(['constant', 'variable'] as const)('KNOWN VIOLATION C1-CANVAS-PROJECTION %s pressure JSON readers', async pressureMode => {
  const {seed} = await import('@book.dev/ui/verification');
  const {projectCanvas} = await import('@book.dev/ui/verification');
  const {registerPropsProjection} = await import('@book.dev/ui/verification');
  const unregister = registerPropsProjection('canvas', projectCanvas);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, seed());
  const shapes = props(doc).get('shapes') as Y.Map<Y.Map<unknown>>;
  shapes.set('s', createShape({id: 's', kind: 'stroke', pressureMode, pointArity: pressureMode === 'variable' ? 3 : 2, points: pressureMode === 'variable' ? [1, 2, 51, 3, 4, 204] : [1, 2, 3, 4]}));
  try {
    // Compare the actual JSON wire encoding, not live nested Y.Map objects.
    const stored = JSON.parse(JSON.stringify(encodeServerBlockDoc(doc)));
    expect(stored.blocks[0].props.shapes.s.pointArity).toBeUndefined();
    expect(docToJSON(doc)[0].props?.shapes).toMatchObject({s: {pointArity: pressureMode === 'variable' ? 3 : 2}});
    for (const reader of [readCanvas, readViewerCanvas]) {
      const serverScene = reader(stored.blocks[0].props);
      const clientScene = reader(docToJSON(doc)[0].props);
      expect(clientScene.shapes.map(shape => shape.id)).toContain('s');
      if (pressureMode === 'variable') {
        expect(serverScene.shapes.map(shape => shape.id), 'pressure stroke must remain dropped until C1-CANVAS-PROJECTION is fixed').not.toContain('s');
        expect(serverScene.diagnostics).toContain('Quarantined shape s: pointArity disagrees with pressureMode');
      } else {
        expect(serverScene.shapes).toEqual(clientScene.shapes);
      }
    }
    expect(stored.blocks, 'C1-CANVAS-PROJECTION disappeared: remove registry row and promote invariant').not.toEqual(docToJSON(doc));
    const fresh = binaryReload(stored);
    try {
      assertSame(docToJSON(fresh), docToJSON(doc), 'C2 canvas server binary reload');
    } finally {
      fresh.destroy();
    }
  } finally {
    doc.destroy();
    unregister();
  }
});

test('C1/C2 racing seed and legacy migration schedules also match the server', () => {
  for (const legacy of [false, true]) {
    const blocks = legacy
      ? migrateLegacyBlocks([{type: 'paragraph', data: {text: 'legacy'}}])
      : [{type: 'paragraph' as const, text: 'seed'}];
    for (const schedule of schedules([['seed'], ['seed']])) {
      replay({schedule: {...schedule, reloadPoints: [4]}, replicas: 2,
        create: r => {
          const doc = new Y.Doc();
          doc.clientID = r + 10;
          return doc;
        },
        local: doc => {
          const seeded = createSeededDoc(blocks);
          Y.applyUpdate(doc, Y.encodeStateAsUpdate(seeded));
          seeded.destroy();
        },
        check: docs => {
          for (const doc of docs) {
            assertStructure(docToJSON(doc));
            assertSame(docToBlocksJSON(doc), docToJSON(doc), 'C1 seeded server projection');
            const fresh = binaryReload(encodeServerBlockDoc(doc));
            try {
              assertSame(docToJSON(fresh), docToJSON(doc), 'C2 seeded server binary reload');
            } finally {
              fresh.destroy();
            }
          }
        }});
    }
  }
});

test('KNOWN VIOLATION C1-TABLE-PROJECTION row/column moves and merge consumers', () => {
  const doc = create(0);
  const page = (blocks: BlockJSON[]): PageSnapshot => ({editor: 'blocks', blockdoc: {blocks}} as PageSnapshot);
  try {
    tablePasteGrid(doc, 'table', {row: 0, col: 0}, [['Header A', 'Header B'], ['Body A', 'Body B']]);
    operations.rowMove(doc);
    const client = docToJSON(doc);
    const server = docToBlocksJSON(doc);
    expect(blocksToHtml(server)).toContain('<th>Header A</th>');
    expect(blocksToHtml(client)).toContain('<th>Body A</th>');
    expect(blocksToMarkdown(server)).toContain('| Header A | Header B |');
    expect(blocksToMarkdown(client)).toContain('| Body A | Body B |');
    const legacy = (blocks: BlockJSON[]) => projectBlocksForExport(blocks).blocks.find(block => block.type === 'table')!.data;
    expect(legacy(server).content).toEqual([['Header A', 'Header B'], ['Body A', 'Body B']]);
    expect(legacy(client).content).toEqual([['Body A', 'Body B'], ['Header A', 'Header B']]);
    // MCP inspect_table uses this SDK reader, which re-sorts ord/col bindings.
    expect(snapshotTableView(page(server), 'table')!.cells).toEqual(snapshotTableView(page(client), 'table')!.cells);
    const column = tableColumns(findBlock(doc, 'table')!.block)[0].id;
    tableMoveColumn(doc, 'table', column, 1);
    expect(docToBlocksJSON(doc)).not.toEqual(docToJSON(doc));
    expect(normalizeTableChildren(docToBlocksJSON(doc))).toEqual(docToJSON(doc));
    tableMergeCells(doc, 'table', {top: 0, left: 0, bottom: 0, right: 1});
    expect(normalizeTableChildren(docToBlocksJSON(doc))).toEqual(docToJSON(doc));
    const corrupted = structuredClone(docToBlocksJSON(doc));
    corrupted[0].text = [{t: 'unrelated drift'}];
    expect(() => assertSame(normalizeTableChildren(corrupted), docToJSON(doc), 'C1 unrelated projection drift')).toThrow(/unrelated projection drift/);
    const cellDrift = structuredClone(docToBlocksJSON(doc));
    cellDrift.find(block => block.type === 'table')!.children![0].children![0].text = [{t: 'cell drift'}];
    expect(normalizeTableChildren(cellDrift)).not.toEqual(docToJSON(doc));
    const fresh = binaryReload(encodeServerBlockDoc(doc));
    try { expect(docToJSON(fresh)).toEqual(docToJSON(doc)); }
    finally { fresh.destroy(); }
  } finally { doc.destroy(); }
});
