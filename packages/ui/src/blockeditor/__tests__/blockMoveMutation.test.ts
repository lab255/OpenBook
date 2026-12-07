import {expect, test, vi} from 'vitest';
import {docToJSON} from '../model';
import {create, operations, type Op} from './blockFixtures';
import {assertStructure, duplicateIds, replay, schedules} from './replicaHarness';

// Actual old production behaviour: disable only the resolved identity view.
// The unchanged op-pair matrix must still detect the original duplicate counts.
vi.mock('@book.dev/sdk', async original => ({
  ...await original<typeof import('@book.dev/sdk')>(),
  liveBlockIdentities: (doc: import('yjs').Doc) => {
    type Block = import('yjs').Map<unknown>;
    type List = import('yjs').Array<Block>;
    const node = (id: string): Block | undefined => {
      const walk = (list: List): Block | undefined => {
        for (const block of list.toArray()) {
          if (block.get('id') === id) return block;
          const children = block.get('children') as List | undefined;
          const found = children && walk(children);
          if (found) return found;
        }
        return undefined;
      };
      return walk(doc.getArray('blocks'));
    };
    return {
      alias: () => undefined, node, has: () => true, hasLayout: true,
      id: (block: Block) => block.get('id'),
      parent: (block: Block) => block.parent,
      blocks: (list: List) => list.toArray(),
      copies: (block: Block) => [block], changed: false, repair: () => 0,
    };
  },
}));

// CI: every ordered pair (12² × 6 = 864 schedules). Default: every
// operation against itself or a text edit (23 × 6 = 138 schedules).
test('mutation: disabling identity repair restores the exact C1-MOVE duplicate histogram', () => {
  const large = (globalThis as {process?: {env: Record<string, string | undefined>}}).process?.env.OPENBOOK_VERIFY_LARGE === '1';
  const start = performance.now();
  let count = 0;
  const duplicatePairs: Record<string, Record<string, number>> = {
    'move/move': {a: 2}, 'move/nest': {a: 2}, 'nest/move': {a: 2}, 'nest/nest': {a: 2},
    'move/columns': {a: 2}, 'columns/move': {a: 2}, 'nest/columns': {a: 2}, 'columns/nest': {a: 2},
    'unnest/unnest': {child: 2}, 'columns/columns': {a: 2, b: 2},
  };
  for (const a of Object.keys(operations) as Op[]) for (const b of Object.keys(operations) as Op[]) {
    if (!large && b !== a && b !== 'text') continue;
    const histogram: Record<string, number> = {};
    for (const schedule of schedules([[a], [b]])) {
      replay({schedule, replicas: 2, create, local: (doc, op, r) => { operations[op](doc, r); },
        check: docs => {
          const duplicates = duplicateIds(docToJSON(docs[0]));
          if (Object.keys(duplicates).length) expect(() => assertStructure(docToJSON(docs[0]))).toThrow(/duplicate/);
          const key = JSON.stringify(duplicates);
          histogram[key] = (histogram[key] ?? 0) + 1;
          for (const doc of docs) assertStructure(docToJSON(doc), duplicates);
        }});
      count++;
    }
    const duplicate = duplicatePairs[`${a}/${b}`];
    expect(histogram, `C1-MOVE exact outcomes for ${a}/${b}`).toEqual(duplicate
      ? {'{}': 2, [JSON.stringify(duplicate)]: 4}
      : {'{}': 6});
  }
  expect(count).toBe(large ? 864 : 138);
  console.info(`C1/C2: ${count} schedules, exact per-pair duplicate histograms, ${Math.round(performance.now() - start)}ms`);
}, 60_000);
