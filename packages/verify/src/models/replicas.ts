/** Dependency-free delivery model. Each local op emits one message to each
 * other replica. Messages may overtake; per-replica local order is preserved.
 * Reload points are observational forks at every prefix (including initial and
 * final); they do not replace a live session or claim to persist undo history.
 * No retransmission, packet loss, or transport timing is modelled. */
export type ReplicaStep<Op> =
  | {kind: 'local'; replica: number; index: number; op: Op}
  | {kind: 'deliver'; from: number; to: number; index: number};

export interface ReplicaSchedule<Op> {
  steps: readonly ReplicaStep<Op>[];
  reloadPoints: readonly number[];
  /** False for a bounded prefix that still has local work or messages. */
  finished: boolean;
}

export function replicaSchedules<Op>(options: {
  replicas: number;
  operations: readonly (readonly Op[])[];
  maxSteps: number;
  maxSchedules?: number;
}): {complete: boolean; states: number; transitions: number; schedules: ReplicaSchedule<Op>[]} {
  const {replicas, operations, maxSteps, maxSchedules = 100_000} = options;
  if (!Number.isInteger(replicas) || replicas < 1 || operations.length !== replicas || !Number.isInteger(maxSteps) || maxSteps < 0 || !Number.isInteger(maxSchedules) || maxSchedules < 1) {
    throw new RangeError('Invalid replica bounds');
  }
  const schedules: ReplicaSchedule<Op>[] = [];
  let states = 0;
  let transitions = 0;
  let complete = true;
  const visit = (positions: number[], pending: Extract<ReplicaStep<Op>, {kind: 'deliver'}>[], steps: ReplicaStep<Op>[]): void => {
    if (schedules.length >= maxSchedules) {
      complete = false;
      return;
    }
    states++;
    const done = positions.every((n, r) => n === operations[r]!.length) && pending.length === 0;
    if (done || steps.length === maxSteps) {
      schedules.push({steps, finished: done, reloadPoints: Array.from({length: steps.length + 1}, (_, i) => i)});
      return;
    }
    for (let replica = 0; replica < replicas; replica++) {
      const index = positions[replica]!;
      if (index === operations[replica]!.length) continue;
      const next = [...positions];
      next[replica] = index + 1;
      const messages = Array.from({length: replicas}, (_, to) => to).filter(to => to !== replica)
        .map(to => ({kind: 'deliver' as const, from: replica, to, index}));
      transitions++;
      visit(next, [...pending, ...messages], [...steps, {kind: 'local', replica, index, op: operations[replica]![index]!}]);
    }
    for (let i = 0; i < pending.length; i++) {
      transitions++;
      visit(positions, pending.filter((_, j) => i !== j), [...steps, pending[i]!]);
    }
  };
  visit(Array(replicas).fill(0), [], []);
  return {complete, states, transitions, schedules};
}
