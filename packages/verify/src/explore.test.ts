import {describe, expect, test} from 'vitest';
import {assertHolds, assertViolates, canonicalKey, explore, type Model} from './explore';

/**
 * Two writers each do read → write(read + 1) on a shared counter. With
 * `locked`, the read and write are one atomic step; without, they interleave.
 */
interface CounterState {
  readonly value: number;
  /** Per writer: null = not started, number = value read, 'done'. */
  readonly writers: ReadonlyArray<number | null | 'done'>;
}

const counterModel = (writers: number, atomic: boolean): Model<CounterState> => ({
  name: `counter(writers=${writers}, atomic=${atomic})`,
  init: () => [{value: 0, writers: Array.from({length: writers}, () => null)}],
  next: (s) =>
    s.writers.flatMap((w, i) => {
      const set = (v: number | 'done', value = s.value): CounterState => ({
        value,
        writers: s.writers.map((x, j) => (j === i ? v : x)),
      });
      if (w === 'done') return [];
      if (atomic) return [{action: `w${i}.increment`, state: set('done', s.value + 1)}];
      if (w === null) return [{action: `w${i}.read`, state: set(s.value)}];
      return [{action: `w${i}.write`, state: set('done', w + 1)}];
    }),
  invariants: {
    noLostUpdate: (s) => !s.writers.every((w) => w === 'done') || s.value === s.writers.length,
  },
  terminal: (s) => s.writers.every((w) => w === 'done'),
});

describe('explore', () => {
  test('an atomic increment never loses an update', () => {
    const result = explore(counterModel(3, true));
    assertHolds(result);
    // 2^3 subsets of finished writers.
    expect(result.states).toBe(8);
    expect(result.complete).toBe(true);
  });

  test('a split read/write loses an update, and the counterexample is a shortest one', () => {
    const result = explore(counterModel(2, false));
    const violation = assertViolates(result, 'noLostUpdate');
    // Both read before either writes: 4 steps, no shorter schedule can lose one.
    expect(violation.trace.map((step) => step.action)).toEqual([null, 'w0.read', 'w1.read', 'w0.write', 'w1.write']);
    expect(() => assertHolds(result)).toThrow(/noLostUpdate/);
  });

  test('a successor-free state that is not terminal is reported as a deadlock', () => {
    // Two processes take two locks in opposite orders.
    type Locks = {readonly held: readonly [number | null, number | null]; readonly pc: readonly [number, number]};
    const order = [
      [0, 1],
      [1, 0],
    ] as const;
    const model: Model<Locks> = {
      name: 'lock-order',
      init: () => [{held: [null, null], pc: [0, 0]}],
      next: (s) =>
        [0, 1].flatMap((p) => {
          const pc = s.pc[p]!;
          if (pc === 2) {
            // Release both and finish.
            return [
              {
                action: `p${p}.release`,
                state: {
                  held: s.held.map((h) => (h === p ? null : h)) as unknown as Locks['held'],
                  pc: s.pc.map((x, i) => (i === p ? 3 : x)) as unknown as Locks['pc'],
                },
              },
            ];
          }
          if (pc === 3) return [];
          const lock = order[p]![pc]!;
          if (s.held[lock] !== null) return [];
          return [
            {
              action: `p${p}.acquire(${lock})`,
              state: {
                held: s.held.map((h, i) => (i === lock ? p : h)) as unknown as Locks['held'],
                pc: s.pc.map((x, i) => (i === p ? pc + 1 : x)) as unknown as Locks['pc'],
              },
            },
          ];
        }),
      terminal: (s) => s.pc.every((pc) => pc === 3),
    };
    const result = explore(model);
    const deadlock = assertViolates(result, 'deadlock');
    expect(deadlock.kind).toBe('deadlock');
    expect(deadlock.trace).toHaveLength(3);
  });

  test('the state fuse makes the result explicitly non-exhaustive', () => {
    const unbounded: Model<number> = {name: 'nat', init: () => [0], next: (n) => [{action: 'succ', state: n + 1}]};
    const result = explore(unbounded, {maxStates: 100});
    expect(result.complete).toBe(false);
    expect(result.states).toBe(100);
    expect(() => assertHolds(result)).toThrow(/not exhaustive/);
  });

  test('transition invariants are checked on every step, including into seen states', () => {
    const model: Model<number> = {
      name: 'mod3',
      init: () => [0],
      next: (n) => [{action: 'inc', state: (n + 1) % 3}],
      transitionInvariants: {monotonic: (before, _action, after) => after > before},
    };
    const violation = assertViolates(explore(model), 'monotonic');
    expect(violation.trace.map((step) => step.state)).toEqual([0, 1, 2, 0]);
  });

  test('state identity ignores key order and container insertion order', () => {
    expect(canonicalKey({a: 1, b: new Set([2, 1])})).toBe(canonicalKey({b: new Set([1, 2]), a: 1}));
    expect(canonicalKey(new Map([['x', 1], ['y', 2]]))).toBe(canonicalKey(new Map([['y', 2], ['x', 1]])));
    expect(canonicalKey({a: undefined})).toBe(canonicalKey({}));
    expect(canonicalKey([1, 2])).not.toBe(canonicalKey([2, 1]));
  });

  test('the state-set digest is independent of exploration order', () => {
    const forward = explore(counterModel(3, false));
    const reversed = explore({...counterModel(3, false), next: (s) => [...counterModel(3, false).next(s)].reverse()});
    expect(reversed.states).toBe(forward.states);
    expect(reversed.stateSetDigest).toBe(forward.stateSetDigest);
  });
});
