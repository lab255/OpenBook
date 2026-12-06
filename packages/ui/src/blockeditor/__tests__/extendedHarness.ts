import {expect} from 'vitest';
import {docToJSON, findBlock, tableColumns} from '../model';
import {assertStructure, replay, schedules} from './replicaHarness';
import {createExtended, extendedOperations, type ExtendedOp} from './extendedFixtures';

export function runPrograms(programs: ExtendedOp[][][], table: boolean): void {
  const large = (globalThis as {process?: {env: Record<string, string | undefined>}}).process?.env.OPENBOOK_VERIFY_LARGE === '1';
  let count = 0;
  const applied = new Set<ExtendedOp>();
  for (const full of programs) {
    const program = large ? full : full.map(ops => ops.slice(0, 1));
    for (const schedule of schedules(program)) {
      replay({schedule: {...schedule, reloadPoints: [0, schedule.steps.length]}, replicas: 2,
        create: replica => {
          const doc = createExtended(replica);
          expect(tableColumns(findBlock(doc, 'table')!.block)).toEqual([]);
          return doc;
        },
        local: (doc, op, replica) => {
          const before = JSON.stringify(docToJSON(doc));
          extendedOperations[op](doc, replica);
          if (JSON.stringify(docToJSON(doc)) !== before) applied.add(op);
        },
        check: docs => docs.forEach(doc => assertStructure(docToJSON(doc))),
      });
      count++;
    }
  }
  expect(count).toBe(programs.length * (large ? 630 : 6));
  // Every selected operator must actually mutate at least one executed schedule.
  const expected = programs.flatMap(program => program.flatMap(ops => large ? ops : ops.slice(0, 1)));
  for (const op of expected) expect(applied.has(op), `non-vacuous ${op}`).toBe(true);
  console.info(`${table ? 'legacy-table' : 'block'} sequences: ${count} complete schedules`);
}
