import {expect, test} from 'vitest';
import {replicaSchedules, type ReplicaSchedule} from './replicas';

function checkDeliveryOrder(schedule: ReplicaSchedule<string>): void {
  const emitted = new Set<string>();
  for (const step of schedule.steps) {
    if (step.kind === 'local') emitted.add(`${step.replica}/${step.index}`);
    else expect(emitted.has(`${step.from}/${step.index}`), 'delivery before emission').toBe(true);
  }
}

test('two replicas, one op each, four steps: all six delivery schedules', () => {
  const result = replicaSchedules({replicas: 2, operations: [['a'], ['b']], maxSteps: 4});
  expect(result.complete).toBe(true);
  expect([result.states, result.transitions, result.schedules.length]).toEqual([19, 18, 6]);
  for (const schedule of result.schedules) {
    expect(schedule.reloadPoints).toEqual([0, 1, 2, 3, 4]);
    checkDeliveryOrder(schedule);
  }
  // Mutation: reversing a valid schedule must expose delivery-before-emission.
  const reversed = [...result.schedules[0]!.steps].reverse();
  expect(() => checkDeliveryOrder({steps: reversed, reloadPoints: [], finished: true})).toThrow(/delivery before emission/);
});

test('bounded prefixes are complete, but a schedule fuse is not', () => {
  const bounded = replicaSchedules({replicas: 3, operations: [['a'], [], []], maxSteps: 3});
  expect(bounded.complete).toBe(true);
  expect([bounded.states, bounded.transitions, bounded.schedules.length]).toEqual([6, 5, 2]);
  const fused = replicaSchedules({replicas: 2, operations: [['a'], ['b']], maxSteps: 4, maxSchedules: 1});
  expect(fused.complete).toBe(false);
});

// Counts are prefix-tree nodes/edges, not deduplicated Yjs states.
test.each([
  {lengths: [2, 2], states: 1851, transitions: 1850, schedules: 630},
  {lengths: [2, 1], states: 137, transitions: 136, schedules: 45},
  {lengths: [3, 0], states: 47, transitions: 46, schedules: 15},
  {lengths: [3, 1], states: 1238, transitions: 1237, schedules: 420},
])('canvas bounds $lengths are exhaustive with recorded counts', ({lengths, states, transitions, schedules}) => {
  const operations = lengths.map(length => Array.from({length}, (_, i) => i));
  const result = replicaSchedules({replicas: 2, operations, maxSteps: operations.flat().length * 2});
  expect(result.complete).toBe(true);
  expect([result.states, result.transitions, result.schedules.length]).toEqual([states, transitions, schedules]);
});

test('three replicas, two writers, six events: 80 schedules', () => {
  const result = replicaSchedules({replicas: 3, operations: [['text'], ['format'], []], maxSteps: 6});
  expect(result.complete).toBe(true);
  expect([result.states, result.transitions, result.schedules.length]).toEqual([225, 224, 80]);
});

test('a complete bounded search explicitly marks unfinished prefixes', () => {
  const result = replicaSchedules({replicas: 2, operations: [['a'], ['b']], maxSteps: 2});
  expect(result.complete).toBe(true);
  expect([result.states, result.transitions, result.schedules.length]).toEqual([7, 6, 4]);
  expect(result.schedules.every(schedule => !schedule.finished)).toBe(true);
});
