import {expect, test} from 'vitest';
import {blockText, findBlock} from '../model';
import {create, operations, type Op} from './blockFixtures';
import {replay, schedules} from './replicaHarness';

test('C1/C2 three replicas, two writers insert at the same character offset: all 80 schedules', () => {
  const all = schedules<Op>([['text'], ['text'], []]);
  expect(all).toHaveLength(80);
  for (const schedule of all) {
    replay({schedule, replicas: 3, create,
      local: (doc, op, r) => { operations[op](doc, r); },
      check: docs => docs.forEach(doc => expect(blockText(findBlock(doc, 'a')!.block)!.toString()).toBe('a!!bc')),
    });
  }
});
