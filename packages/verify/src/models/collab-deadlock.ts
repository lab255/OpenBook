import type {Model, Transition} from '../explore';

/** Hand-written abstraction with no binding to production code. The real-code
 * schedule exploration, not this model, supplies implementation evidence.
 * One outer transaction and one independently queued checkpoint. PGlite's
 * process mutex is held across the callback; quiesce drains the persist chain. */
interface State {
  outer: number;
  checkpoint: number;
  mutex: 'outer' | 'checkpoint' | null;
}
export function collabDeadlock({fenceOutsideTransaction = false}: {fenceOutsideTransaction?: boolean} = {}): Model<State> {
  return {
    name: `C6(two tasks, one page, outside=${fenceOutsideTransaction})`,
    init: () => [{outer: 0, checkpoint: 0, mutex: null}],
    next: (s) => {
      const out: Transition<State>[] = [];
      const step = (action: string, patch: Partial<State>) => out.push({action, state: {...s, ...patch}});
      if (s.checkpoint === 0 && s.outer < 2) step('checkpoint.begin', {checkpoint: 1});
      if (s.checkpoint === 1 && s.mutex === null) step('checkpoint.acquire', {checkpoint: 2, mutex: 'checkpoint'});
      if (s.checkpoint === 2) step('checkpoint.commit', {checkpoint: 3, mutex: null});
      if (s.outer === 0 && s.mutex === null && (!fenceOutsideTransaction || s.checkpoint === 3))
        step('outer.acquire', {outer: 1, mutex: 'outer'});
      if (s.outer === 1) step('fence.freeze', {outer: 2});
      if (s.outer === 2 && (s.checkpoint === 0 || s.checkpoint === 3))
        step('fence.drained.snapshot.commit', {outer: 3, checkpoint: 3, mutex: null});
      return out;
    },
    terminal: (s) => s.outer === 3 && s.checkpoint === 3,
  };
}
