/**
 * Systematic schedule exploration for real asynchronous code.
 *
 * Where `explore` checks a model, this runs the actual implementation under
 * every interleaving of a small set of concurrent tasks. Each task receives a
 * `pause(label)` function and awaits it at the points where another task may
 * be scheduled in between (typically injected by wrapping a dependency such as
 * the database handle, so production code needs no changes).
 *
 * The explorer is stateless: it re-runs the scenario from `setup` once per
 * schedule, steering each run with a recorded list of choices, and backtracks
 * depth-first until every schedule has been run.
 *
 * A task that is released but neither reaches its next pause nor finishes
 * within `settleMs` is treated as blocked on another task (for example on a
 * lock). If every unfinished task is blocked, the schedule is a deadlock.
 */

export type Pause = (label: string) => Promise<void>;

export interface Scenario<C> {
  /** Fresh context for one schedule. */
  readonly setup: () => C | Promise<C>;
  /** The concurrent tasks. Order defines task ids in reported schedules. */
  readonly tasks: ReadonlyArray<(context: C, pause: Pause) => Promise<void>>;
  /** Runs after all tasks finish. Throw to fail the schedule. */
  readonly check?: (context: C) => void | Promise<void>;
  readonly teardown?: (context: C) => void | Promise<void>;
}

export interface ScheduleOptions {
  /** Fuse on the number of schedules. Default 10,000. */
  readonly maxSchedules?: number;
  /** How long a released task may run before it counts as blocked. Default 25 ms. */
  readonly settleMs?: number;
  /** Stop at the first failing schedule. Default true. */
  readonly stopOnFailure?: boolean;
}

export interface ScheduleStep {
  readonly task: number;
  /** The pause label the task was released from; `'start'` for its first run. */
  readonly from: string;
}

export interface ScheduleFailure {
  readonly kind: 'error' | 'deadlock';
  readonly schedule: readonly ScheduleStep[];
  readonly error?: unknown;
  /** For deadlocks: the label each stuck task was last released from. */
  readonly blocked?: ReadonlyArray<{task: number; after: string}>;
}

export interface ScheduleResult {
  readonly schedules: number;
  /** False when `maxSchedules` stopped the search early. */
  readonly complete: boolean;
  readonly failures: readonly ScheduleFailure[];
}

type TaskStatus = 'parked' | 'running' | 'blocked' | 'done' | 'failed';

interface TaskState {
  status: TaskStatus;
  label: string;
  release: (() => void) | null;
  /** Resolves each time the task parks, finishes or fails. */
  settled: Promise<void>;
  notify: () => void;
  error?: unknown;
}

const delay = (ms: number): Promise<'timeout'> => new Promise((resolve) => setTimeout(() => resolve('timeout'), ms));

async function runOne<C>(
  scenario: Scenario<C>,
  prefix: readonly number[],
  settleMs: number,
): Promise<{choices: number[]; widths: number[]; failure: ScheduleFailure | null}> {
  const context = await scenario.setup();
  const schedule: ScheduleStep[] = [];
  const choices: number[] = [];
  const widths: number[] = [];
  let failure: ScheduleFailure | null = null;
  // Once set, pauses stop parking so unfinished tasks can run out before teardown.
  let draining = false;

  const states: TaskState[] = scenario.tasks.map(() => {
    const state: TaskState = {status: 'parked', label: 'start', release: null, settled: Promise.resolve(), notify: () => {}};
    return state;
  });
  const arm = (state: TaskState): void => {
    state.settled = new Promise<void>((resolve) => {
      state.notify = resolve;
    });
  };

  const runs = scenario.tasks.map((task, id) => {
    const state = states[id]!;
    const pause: Pause = (label) =>
      new Promise<void>((resolve) => {
        if (draining) {
          resolve();
          return;
        }
        state.status = 'parked';
        state.label = label;
        state.release = resolve;
        state.notify();
      });
    const started = new Promise<void>((resolve) => {
      state.release = resolve;
    });
    return started
      .then(() => task(context, pause))
      .then(
        () => {
          state.status = 'done';
          state.notify();
        },
        (error: unknown) => {
          state.status = 'failed';
          state.error = error;
          state.notify();
        },
      );
  });

  try {
    for (;;) {
      const failed = states.findIndex((s) => s.status === 'failed');
      if (failed !== -1) {
        failure = {kind: 'error', schedule: [...schedule], error: states[failed]!.error};
        break;
      }
      const enabled = states.flatMap((s, id) => (s.status === 'parked' ? [id] : []));
      if (enabled.length === 0) {
        const stuck = states.flatMap((s, id) => (s.status === 'blocked' ? [{task: id, after: s.label}] : []));
        if (stuck.length === 0) break;
        // Blocked tasks may only be waiting on real I/O. Give them one more
        // window before calling it a deadlock.
        const woke = await Promise.race([Promise.race(stuck.map((b) => states[b.task]!.settled)).then(() => 'woke' as const), delay(settleMs * 4)]);
        if (woke === 'woke') continue;
        failure = {kind: 'deadlock', schedule: [...schedule], blocked: stuck};
        break;
      }
      const step = choices.length;
      const pick = step < prefix.length ? prefix[step]! : 0;
      if (pick >= enabled.length) {
        throw new Error(`schedule replay diverged at step ${step}: choice ${pick} of ${enabled.length} enabled tasks`);
      }
      choices.push(pick);
      widths.push(enabled.length);
      const id = enabled[pick]!;
      const state = states[id]!;
      schedule.push({task: id, from: state.label});
      const release = state.release!;
      state.release = null;
      state.status = 'running';
      arm(state);
      release();
      const outcome = await Promise.race([state.settled.then(() => 'settled' as const), delay(settleMs)]);
      if (outcome === 'timeout' && state.status === 'running') state.status = 'blocked';
      // A task that was blocked may have progressed while this one ran.
      await Promise.resolve();
    }
    if (!failure) {
      await Promise.all(runs);
      try {
        await scenario.check?.(context);
      } catch (error) {
        failure = {kind: 'error', schedule: [...schedule], error};
      }
    }
  } finally {
    // Let unfinished tasks run out so teardown is not left with dangling work.
    // Deadlocked tasks never finish, so the wait is bounded.
    draining = true;
    for (const state of states) state.release?.();
    await Promise.race([Promise.allSettled(runs), delay(settleMs * 8)]);
    await scenario.teardown?.(context);
  }
  return {choices, widths, failure};
}

/**
 * Run `scenario` under every interleaving of its tasks' pause points.
 */
export async function exploreSchedules<C>(scenario: Scenario<C>, options: ScheduleOptions = {}): Promise<ScheduleResult> {
  const maxSchedules = options.maxSchedules ?? 10_000;
  const settleMs = options.settleMs ?? 25;
  const stopOnFailure = options.stopOnFailure ?? true;
  const failures: ScheduleFailure[] = [];
  let schedules = 0;
  let prefix: number[] = [];

  for (;;) {
    if (schedules >= maxSchedules) return {schedules, complete: false, failures};
    const {choices, widths, failure} = await runOne(scenario, prefix, settleMs);
    schedules++;
    if (failure) {
      failures.push(failure);
      if (stopOnFailure) return {schedules, complete: false, failures};
    }
    // Depth-first backtrack: advance the deepest choice that has an untried sibling.
    let depth = choices.length - 1;
    while (depth >= 0 && choices[depth]! + 1 >= widths[depth]!) depth--;
    if (depth < 0) return {schedules, complete: true, failures};
    prefix = [...choices.slice(0, depth), choices[depth]! + 1];
  }
}

export function formatSchedule(schedule: readonly ScheduleStep[]): string {
  return schedule.map((step) => `T${step.task}@${step.from}`).join(' → ');
}
