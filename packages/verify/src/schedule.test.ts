import {describe, expect, test} from 'vitest';
import {exploreSchedules, formatSchedule, type Pause} from './schedule';

/** A promise-chain mutex, the same shape as the server's PGlite mutex. */
class Mutex {
  private tail: Promise<void> = Promise.resolve();
  async run<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

interface Cell {
  value: number;
  mutex: Mutex;
}

const increment = async (cell: Cell, pause: Pause): Promise<void> => {
  await pause('read');
  const read = cell.value;
  await pause('write');
  cell.value = read + 1;
};

describe('exploreSchedules', () => {
  test('finds the lost update in an unlocked read-modify-write', async () => {
    const result = await exploreSchedules<Cell>({
      setup: () => ({value: 0, mutex: new Mutex()}),
      tasks: [increment, increment],
      check: (cell) => expect(cell.value).toBe(2),
    });
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]!.kind).toBe('error');
    // A step labelled `@read` is the task leaving its `read` pause, i.e. doing
    // the read. Both reads happen before either write.
    expect(formatSchedule(result.failures[0]!.schedule)).toBe(
      'T0@start → T0@read → T1@start → T1@read → T0@write → T1@write',
    );
  });

  test('runs every interleaving and passes when the section is locked', async () => {
    const result = await exploreSchedules<Cell>({
      setup: () => ({value: 0, mutex: new Mutex()}),
      tasks: [
        (cell, pause) => cell.mutex.run(() => increment(cell, pause)),
        (cell, pause) => cell.mutex.run(() => increment(cell, pause)),
      ],
      check: (cell) => expect(cell.value).toBe(2),
    });
    expect(result.failures).toEqual([]);
    expect(result.complete).toBe(true);
    expect(result.schedules).toBeGreaterThan(1);
  });

  test('counts the interleavings of two independent two-step tasks exactly', async () => {
    const seen = new Set<string>();
    const result = await exploreSchedules<string[]>({
      setup: () => [],
      tasks: [0, 1].map((id) => async (log: string[], pause: Pause) => {
        await pause('a');
        log.push(`${id}a`);
        await pause('b');
        log.push(`${id}b`);
      }),
      check: (log) => {
        seen.add(log.join(' '));
      },
    });
    expect(result.complete).toBe(true);
    // Interleavings of two ordered pairs: C(4,2) = 6 distinct outcomes.
    expect(seen.size).toBe(6);
  });

  test('reports a deadlock when tasks wait on each other', async () => {
    const result = await exploreSchedules<{a: Mutex; b: Mutex}>(
      {
        setup: () => ({a: new Mutex(), b: new Mutex()}),
        tasks: [
          ({a, b}, pause) => a.run(async () => { await pause('holding a'); await b.run(async () => {}); }),
          ({a, b}, pause) => b.run(async () => { await pause('holding b'); await a.run(async () => {}); }),
        ],
      },
      {settleMs: 10},
    );
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]!.kind).toBe('deadlock');
    expect(result.failures[0]!.blocked?.map((b) => b.task).sort()).toEqual([0, 1]);
  });

  test('the schedule fuse makes the result explicitly non-exhaustive', async () => {
    const result = await exploreSchedules<Cell>(
      {setup: () => ({value: 0, mutex: new Mutex()}), tasks: [increment, increment, increment]},
      {maxSchedules: 5},
    );
    expect(result.schedules).toBe(5);
    expect(result.complete).toBe(false);
  });
});
