import {expect, test} from 'vitest';
import * as Y from 'yjs';
import {docToBlocksJSON, encodeServerBlockDoc} from './collabPersist';
import {createSeededDoc, decodeSnapshot, docToJSON, migrateLegacyBlocks} from '../../ui/src/blockeditor/model';
import {create, operations, type Op} from '../../ui/src/blockeditor/__tests__/blockFixtures';
import {assertSame, replay, schedules} from '../../ui/src/blockeditor/__tests__/replicaHarness';

const tableOps = new Set<Op>(['row', 'column', 'rowMove']);

test('C1/C2 server parity on every non-table operation pair, including server binary reload', () => {
  let count = 0;
  const alphabet = (Object.keys(operations) as Op[]).filter(op => !tableOps.has(op));
  for (const a of alphabet) for (const b of alphabet) for (const schedule of schedules([[a], [b]])) {
    replay({schedule, replicas: 2, create, local: (doc, op, r) => { operations[op](doc, r); },
      check: docs => {
        for (const doc of docs) {
          assertSame(docToBlocksJSON(doc), docToJSON(doc), 'C1 server projection');
          const fresh = decodeSnapshot(encodeServerBlockDoc(doc));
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
    const fresh = decodeSnapshot(encodeServerBlockDoc(doc));
    try {
      expect(docToJSON(fresh)).toEqual(docToJSON(doc));
      expect(encodeServerBlockDoc(doc).blocks).not.toEqual(docToJSON(fresh));
    } finally { fresh.destroy(); }
  } finally { doc.destroy(); }
});

test('KNOWN VIOLATION C1-TABLE-PROJECTION all table-containing operation pairs retain the same server/client discrepancy after reload', () => {
  let mismatch = 0;
  const alphabet = Object.keys(operations) as Op[];
  for (const a of alphabet) for (const b of alphabet) {
    if (!tableOps.has(a) && !tableOps.has(b)) continue;
    for (const schedule of schedules([[a], [b]])) {
      replay({schedule, replicas: 2, create, local: (doc, op, r) => { operations[op](doc, r); },
        check: docs => {
          for (const doc of docs) {
            const fresh = decodeSnapshot(encodeServerBlockDoc(doc));
            try {
              expect(docToBlocksJSON(fresh)).toEqual(docToBlocksJSON(doc));
              expect(docToJSON(fresh)).toEqual(docToJSON(doc));
              if (JSON.stringify(docToBlocksJSON(doc)) !== JSON.stringify(docToJSON(doc))) mismatch++;
            } finally { fresh.destroy(); }
          }
        }});
    }
  }
  expect(mismatch, 'C1-TABLE-PROJECTION disappeared: remove registry row and promote invariant').toBeGreaterThan(0);
});

test('KNOWN VIOLATION C1-CANVAS-PROJECTION server omits the client pointArity projection tag', async () => {
  const {seed} = await import('../../ui/src/blockeditor/canvas/generatedHarness');
  const {projectCanvas} = await import('../../ui/src/blockeditor/canvas/schema');
  const {registerPropsProjection} = await import('../../ui/src/blockeditor/model');
  const unregister = registerPropsProjection('canvas', projectCanvas);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, seed());
  try {
    // Compare the actual JSON wire encoding, not live nested Y.Map objects.
    const stored = JSON.parse(JSON.stringify(encodeServerBlockDoc(doc)));
    expect(stored.blocks[0].props.shapes.s.pointArity).toBeUndefined();
    expect(docToJSON(doc)[0].props?.shapes).toMatchObject({s: {pointArity: 2}});
    expect(stored.blocks, 'C1-CANVAS-PROJECTION disappeared: remove registry row and promote invariant').not.toEqual(docToJSON(doc));
    const fresh = decodeSnapshot(stored);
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
            assertSame(docToBlocksJSON(doc), docToJSON(doc), 'C1 seeded server projection');
            const fresh = decodeSnapshot(encodeServerBlockDoc(doc));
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
