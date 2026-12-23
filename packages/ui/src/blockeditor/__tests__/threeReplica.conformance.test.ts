import {expect, test} from 'vitest';
import {blockText, createSeededDoc, findBlock} from '../model';
import {operations, type Op} from './blockFixtures';
import {replay, schedules} from './replicaHarness';

const all = schedules<Op>([['text'], ['text'], []]);

test.each(Array.from({length: 8}, (_, i) => i * 10))(
  'C1/C2 three replicas, two writers insert at the same character offset: ten schedules starting at %i',
  start => {
    expect(all).toHaveLength(80);
    for (const schedule of all.slice(start, start + 10)) {
      replay({schedule, replicas: 3,
        // Only the paragraph participates in this text schedule. The full
        // table/toggle fixture is exercised by the structural schedules.
        create: replica => {
          const doc = createSeededDoc([{id: 'a', type: 'paragraph', text: 'abc'}]);
          doc.clientID = replica + 10;
          return doc;
        },
        local: (doc, op, r) => { operations[op](doc, r); },
        check: docs => docs.forEach(doc => expect(blockText(findBlock(doc, 'a')!.block)!.toString()).toBe('a!!bc')),
      });
    }
  },
);
