import {expect, test} from 'vitest';
import * as Y from 'yjs';
import {exploreSchedules} from '@book.dev/verify';
import {createSeededDoc, decodeSnapshot, encodeSnapshot, docToJSON, migrateLegacyBlocks} from '../model';
import {create, operations, type Op} from './blockFixtures';
import {assertSame, assertStructure, replay, schedules} from './replicaHarness';

// CI: every ordered pair (12² × 6 = 864 schedules). Default: every
// operation against itself or a text edit (23 × 6 = 138 schedules).
test('C1/C2 two replicas, one operation each, complete schedules and prefix reloads', () => {
  const large = (globalThis as {process?: {env: Record<string, string | undefined>}}).process?.env.OPENBOOK_VERIFY_LARGE === '1';
  const start = performance.now();
  let count = 0;
  let duplicateSchedules = 0;
  for (const a of Object.keys(operations) as Op[]) for (const b of Object.keys(operations) as Op[]) {
    if (!large && b !== a && b !== 'text') continue;
    for (const schedule of schedules([[a], [b]])) {
      replay({schedule, replicas: 2, create, local: (doc, op, r) => { operations[op](doc, r); },
        check: docs => {
          for (const doc of docs) {
            try { assertStructure(docToJSON(doc)); }
            catch (error) {
              expect(String(error)).toMatch(/C1 duplicate id/);
              expect(['move', 'nest', 'unnest', 'columns']).toContain(a);
              expect(['move', 'nest', 'unnest', 'columns']).toContain(b);
              duplicateSchedules++;
            }
          }
        }});
      count++;
    }
  }
  expect(count).toBe(large ? 864 : 138);
  console.info(`C1/C2: ${count} schedules, ${duplicateSchedules} replica projections with known duplicate ids, ${Math.round(performance.now() - start)}ms`);
}, 60_000);

test('C1 structure on non-moving edits; 3 replicas with one writer, two delivery orders', () => {
  for (const op of ['insert', 'delete', 'text', 'format', 'props', 'row', 'column', 'rowMove'] as Op[]) {
    for (const schedule of schedules([[op], [], []])) {
      replay({schedule, replicas: 3, create, local: (doc, action, r) => { operations[action](doc, r); },
        check: docs => docs.forEach(doc => assertStructure(docToJSON(doc)))});
    }
  }
});

test('C1/C2 three replicas, two concurrent writers, all 80 schedules', () => {
  const all = schedules<Op>([['text'], ['format'], []]);
  expect(all).toHaveLength(80);
  for (const schedule of all) {
    replay({schedule, replicas: 3, create,
      local: (doc, op, r) => { operations[op](doc, r); },
      check: docs => docs.forEach(doc => assertStructure(docToJSON(doc)))});
  }
});

test('C1/C2 racing deterministic seeds and legacy migrations: six schedules each', () => {
  for (const legacy of [false, true]) {
    const blocks = legacy ? migrateLegacyBlocks([{type: 'paragraph', data: {text: 'legacy'}}, {type: 'table', data: {content: [['a', 'b']]}}]) : [{type: 'paragraph' as const, text: 'seed'}];
    for (const schedule of schedules([['seed'], ['seed']])) {
      // Initial empty docs are intentional; decodeSnapshot repairs empty docs.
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
            expect(docToJSON(doc)).toHaveLength(blocks.length);
            assertStructure(docToJSON(doc));
          }
        }});
    }
  }
});

test('KNOWN VIOLATION C1-MOVE concurrent moves duplicate a stable block id', async () => {
  let violations = 0;
  let shortest = Infinity;
  const result = await exploreSchedules<{docs: Y.Doc[]; events: string[]}>({
    setup: () => ({docs: [create(0), create(1)], events: [] as string[]}),
    tasks: [0, 1].map(replica => async ({docs, events}, pause) => {
      operations.move(docs[replica]);
      const update = Y.encodeStateAsUpdate(docs[replica]);
      events.push(`move:${replica}`);
      await pause('deliver');
      Y.applyUpdate(docs[1 - replica], update, 'net');
      events.push(`deliver:${replica}`);
      if (docToJSON(docs[1 - replica]).filter(block => block.id === 'a').length === 2) {
        shortest = Math.min(shortest, events.length);
      }
    }),
    check: ({docs}) => {
      assertSame(docToJSON(docs[0]), docToJSON(docs[1]), 'C1 convergence despite duplicate ids');
      for (const doc of docs) {
        const fresh = decodeSnapshot(encodeSnapshot(doc));
        try {
          assertSame(docToJSON(fresh), docToJSON(doc), 'C2 reload despite duplicate ids');
        } finally {
          fresh.destroy();
        }
      }
      if (docToJSON(docs[0]).filter(block => block.id === 'a').length === 2) {
        expect(() => assertStructure(docToJSON(docs[0]))).toThrow(/duplicate id a/);
        violations++;
      }
    },
    teardown: ({docs}) => docs.forEach(doc => doc.destroy()),
  });
  expect(result.complete).toBe(true);
  expect(result.failures).toEqual([]);
  expect(result.schedules).toBe(6);
  expect(shortest).toBe(3);
  expect(violations, 'C1-MOVE disappeared: remove registry row and promote to invariant').toBe(4);
});

test('mutation probes: C1 divergence/duplicate/orphan/shape and C2 lost persisted edit', () => {
  const doc = create(0);
  const stored = encodeSnapshot(doc);
  operations.text(doc);
  const stale = decodeSnapshot(stored);
  try {
    // Fault: drop the edit's network update / persist the pre-edit snapshot.
    expect(() => assertSame(docToJSON(stale), docToJSON(doc), 'C1 dropped update')).toThrow(/C1/);
    expect(() => assertSame(docToJSON(stale), docToJSON(doc), 'C2 stale persistence')).toThrow(/C2/);
  } finally {
    stale.destroy();
    doc.destroy();
  }
  expect(() => assertStructure([{id: 'a', type: 'paragraph'}, {id: 'a', type: 'paragraph'}])).toThrow(/duplicate/);
  expect(() => assertStructure([{id: 'a', type: 'cell'}])).toThrow(/orphan/);
  expect(() => assertStructure([{id: 'a', type: 'table', children: [{id: 'b', type: 'paragraph'}]}])).toThrow(/table shape/);
});
