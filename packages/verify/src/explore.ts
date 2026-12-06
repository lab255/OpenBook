/**
 * Explicit-state model checker.
 *
 * A model is a transition system written as plain TypeScript: a set of initial
 * states and a `next` function that returns every enabled transition. `explore`
 * walks the reachable state graph breadth-first, so the first counterexample it
 * reports for any property is a shortest one.
 *
 * It checks three kinds of property:
 *  - state invariants (must hold in every reachable state),
 *  - transition invariants (must hold across every reachable step),
 *  - deadlock freedom (a state with no enabled transition must be `terminal`).
 *
 * The search is exhaustive for the bounds the model itself encodes (number of
 * actors, values, crashes). `maxStates` is only a fuse: when it trips, the
 * result says `complete: false` and no claim of exhaustiveness may be made.
 */

export interface Transition<S> {
  /** Human-readable label; appears in counterexample traces. */
  readonly action: string;
  readonly state: S;
}

export interface Model<S> {
  readonly name: string;
  readonly init: () => readonly S[];
  /** Every enabled transition out of `state`. Must be deterministic. */
  readonly next: (state: S) => readonly Transition<S>[];
  /** Safety properties over single states. */
  readonly invariants?: Readonly<Record<string, (state: S) => boolean>>;
  /** Safety properties over single steps. */
  readonly transitionInvariants?: Readonly<Record<string, (before: S, action: string, after: S) => boolean>>;
  /**
   * States allowed to have no successors. When omitted, deadlock is not
   * checked. When given, any other successor-free state is a deadlock.
   */
  readonly terminal?: (state: S) => boolean;
  /** Canonical identity of a state. Defaults to {@link canonicalKey}. */
  readonly key?: (state: S) => string;
}

export interface TraceStep<S> {
  /** `null` for the initial state. */
  readonly action: string | null;
  readonly state: S;
}

export interface Violation<S> {
  readonly kind: 'invariant' | 'transition' | 'deadlock';
  /** The violated property's name, or `'deadlock'`. */
  readonly property: string;
  /** Shortest path from an initial state to the violation. */
  readonly trace: readonly TraceStep<S>[];
}

export interface ExploreOptions {
  /** Fuse on distinct states. Default 1,000,000. */
  readonly maxStates?: number;
  /** Stop after this many violations per property. Default 1. */
  readonly maxViolationsPerProperty?: number;
}

export interface ExploreResult<S> {
  readonly model: string;
  /** Distinct reachable states visited. */
  readonly states: number;
  /** Transitions taken, including those into already-seen states. */
  readonly transitions: number;
  /** Longest shortest-path distance from an initial state. */
  readonly depth: number;
  /** False when `maxStates` stopped the search early. */
  readonly complete: boolean;
  readonly violations: readonly Violation<S>[];
  /**
   * Order-independent fingerprint of the reachable state set. Two encodings of
   * the same model (for example this one and a Lean one) must agree on it.
   */
  readonly stateSetDigest: string;
}

/**
 * JSON with object keys sorted and Sets/Maps normalised, so structurally equal
 * states get equal keys regardless of insertion order.
 */
export function canonicalKey(value: unknown): string {
  return JSON.stringify(normalise(value));
}

function normalise(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'bigint') return {$bigint: value.toString()};
    if (value === undefined) return {$undefined: true};
    return value;
  }
  if (Array.isArray(value)) return value.map(normalise);
  if (value instanceof Set) {
    return {$set: [...value].map(normalise).map((v) => JSON.stringify(v)).sort()};
  }
  if (value instanceof Map) {
    return {
      $map: [...value]
        .map(([k, v]) => [JSON.stringify(normalise(k)), normalise(v)] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    };
  }
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(value as Record<string, unknown>).sort()) {
    const v = (value as Record<string, unknown>)[k];
    if (v !== undefined) out[k] = normalise(v);
  }
  return out;
}

/** FNV-1a, 64-bit, as two 32-bit halves. Enough to compare state sets. */
function fnv1a64(text: string): bigint {
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash;
}

interface Node<S> {
  readonly state: S;
  readonly parent: number;
  readonly action: string | null;
  readonly depth: number;
}

export function explore<S>(model: Model<S>, options: ExploreOptions = {}): ExploreResult<S> {
  const maxStates = options.maxStates ?? 1_000_000;
  const maxPerProperty = options.maxViolationsPerProperty ?? 1;
  const keyOf = model.key ?? canonicalKey;
  const invariants = Object.entries(model.invariants ?? {});
  const transitionInvariants = Object.entries(model.transitionInvariants ?? {});

  const nodes: Node<S>[] = [];
  const seen = new Map<string, number>();
  const violations: Violation<S>[] = [];
  const violationCount = new Map<string, number>();
  let digest = 0n;
  let transitions = 0;
  let depth = 0;
  let complete = true;

  const traceTo = (index: number): TraceStep<S>[] => {
    const steps: TraceStep<S>[] = [];
    for (let i = index; i !== -1; i = nodes[i]!.parent) {
      steps.push({action: nodes[i]!.action, state: nodes[i]!.state});
    }
    return steps.reverse();
  };

  const report = (kind: Violation<S>['kind'], property: string, trace: TraceStep<S>[]): void => {
    const count = violationCount.get(property) ?? 0;
    if (count >= maxPerProperty) return;
    violationCount.set(property, count + 1);
    violations.push({kind, property, trace});
  };

  /** Returns the node index, or -1 when the fuse refused a new state. */
  const admit = (state: S, parent: number, action: string | null): number => {
    const key = keyOf(state);
    const existing = seen.get(key);
    if (existing !== undefined) return existing;
    if (nodes.length >= maxStates) {
      complete = false;
      return -1;
    }
    const index = nodes.length;
    const nodeDepth = parent === -1 ? 0 : nodes[parent]!.depth + 1;
    nodes.push({state, parent, action, depth: nodeDepth});
    seen.set(key, index);
    digest ^= fnv1a64(key);
    if (nodeDepth > depth) depth = nodeDepth;
    for (const [name, holds] of invariants) {
      if (!holds(state)) report('invariant', name, traceTo(index));
    }
    return index;
  };

  for (const state of model.init()) admit(state, -1, null);

  for (let head = 0; head < nodes.length; head++) {
    const current = nodes[head]!;
    const successors = model.next(current.state);
    if (successors.length === 0 && model.terminal && !model.terminal(current.state)) {
      report('deadlock', 'deadlock', traceTo(head));
    }
    for (const {action, state} of successors) {
      transitions++;
      for (const [name, holds] of transitionInvariants) {
        if (!holds(current.state, action, state)) {
          report('transition', name, [...traceTo(head), {action, state}]);
        }
      }
      admit(state, head, action);
    }
  }

  return {
    model: model.name,
    states: nodes.length,
    transitions,
    depth,
    complete,
    violations,
    stateSetDigest: digest.toString(16).padStart(16, '0'),
  };
}

/** One line per step: the action taken and the state it produced. */
export function formatTrace<S>(trace: readonly TraceStep<S>[], show: (state: S) => string = canonicalKey): string {
  return trace.map((step, i) => `${String(i).padStart(3)}  ${step.action ?? '(init)'}\n     ${show(step.state)}`).join('\n');
}

/**
 * Assert that a model has no violations and was explored exhaustively.
 * Throws with the shortest counterexample otherwise.
 */
export function assertHolds<S>(result: ExploreResult<S>, show?: (state: S) => string): void {
  if (!result.complete) {
    throw new Error(
      `${result.model}: search hit the state fuse at ${result.states} states; ` +
        'the result is not exhaustive. Tighten the model bounds or raise maxStates.',
    );
  }
  const first = result.violations[0];
  if (first) {
    throw new Error(
      `${result.model}: ${first.kind} "${first.property}" violated after ${first.trace.length - 1} steps\n` +
        formatTrace(first.trace, show),
    );
  }
}

/**
 * Assert that a model DOES violate `property`, and return the shortest
 * counterexample. Used to pin a known defect: the test stays green only while
 * the counterexample exists, and the returned trace drives a reproduction
 * against the real implementation.
 */
export function assertViolates<S>(result: ExploreResult<S>, property: string): Violation<S> {
  const found = result.violations.find((v) => v.property === property);
  if (!found) {
    throw new Error(
      `${result.model}: expected a counterexample to "${property}" but the property holds ` +
        `(${result.states} states, complete=${result.complete}). If the defect was fixed, ` +
        'move this entry out of the known-violations registry.',
    );
  }
  return found;
}
