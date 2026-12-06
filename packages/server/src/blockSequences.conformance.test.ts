import {expect, test} from 'vitest';
import {binaryReload, blockPrograms, tablePrograms, createExtended, extendedOperations, docToJSON, replay, schedules} from '@book.dev/ui/verification';
import {docToBlocksJSON, encodeServerBlockDoc} from './collabPersist';
import {normalizeTableChildren} from './testUtils/tableProjection';

test('C1/C2 extended block and legacy-table programs retain only the known table-child discrepancy', () => {
  let count = 0;
  // Same two-operation programs as the UI matrix; all 630 schedules per program.
  for (const program of [...blockPrograms, ...tablePrograms]) {
    for (const schedule of schedules(program)) {
      replay({schedule: {...schedule, reloadPoints: [0, schedule.steps.length]}, replicas: 2, create: createExtended,
        local: (doc, op, replica) => { extendedOperations[op](doc, replica); },
        check: docs => {
          for (const doc of docs) {
            expect(normalizeTableChildren(docToBlocksJSON(doc))).toEqual(docToJSON(doc));
            const fresh = binaryReload(encodeServerBlockDoc(doc));
            try {
              expect(docToJSON(fresh)).toEqual(docToJSON(doc));
            } finally {
              fresh.destroy();
            }
          }
        }});
      count++;
    }
  }
  expect(count).toBe(3780);
}, 60_000);
