import type {Model, Transition} from '../explore';

export interface Request {
  slot: number;
  fingerprint: number;
}
interface Row {
  fingerprint: number;
  response: number;
}
export interface LedgerState {
  // 0 ready, 1 claimed, 2 executed, 3 captured, 4 finished, 5 conflict lookup.
  pc: number[];
  active: number | null; // PGlite transaction mutex
  retries: number[];
  rows: (Row | null)[];
  owners: (number | null)[];
  effects: number[]; // committed effects in the current retention generation
  total: number[];
  collected: boolean[];
  observation: {kind: string; expected: number; actual: number} | null;
}
export type LedgerFault = 'duplicate' | 'replay' | 'fingerprint' | 'abort' | 'gc' | 'probe';
export const atMostOnce = (effects: readonly number[]): boolean => effects.every(n => n <= 1);
const observationMatches = (s: LedgerState, kind: string): boolean =>
  s.observation?.kind !== kind || s.observation.actual === s.observation.expected;
export const ledgerPredicates = {
  once: (s: LedgerState): boolean => atMostOnce(s.effects),
  replay: (s: LedgerState): boolean => observationMatches(s, 'replay'),
  fingerprint: (s: LedgerState): boolean => observationMatches(s, 'reject'),
  abort: (s: LedgerState): boolean => observationMatches(s, 'abort'),
  gc: (s: LedgerState): boolean => observationMatches(s, 'gc'),
  probe: (s: LedgerState): boolean => observationMatches(s, 'probe'),
};

/** Slots abstract the composite (actor_scope, idempotency_key).
 * READ COMMITTED unique-key waits are disabled transitions. PGlite additionally
 * excludes transactions on other slots. Crash rolls back at every owned phase.
 * Conflict lookup is a separate statement: GC can remove its row, causing the
 * store's bounded invisible-claim retry. One GC per slot represents expiry,
 * NOT an eternal deduplication guarantee. Private effects are represented by pc;
 * only commit increments the observable effects counter.
 */
export function ledgerModel({requests, backend, fault}: {
  requests: Request[];
  backend: 'PGlite' | 'READ COMMITTED';
  fault?: LedgerFault;
}): Model<LedgerState> {
  const serialized = backend === 'PGlite';
  const slots = Math.max(...requests.map(r => r.slot)) + 1;
  return {
    name: `ledger(${backend},${JSON.stringify(requests)},${fault ?? 'sound'})`,
    init: () => [{
      pc: requests.map(() => 0),
      active: null,
      retries: requests.map(() => 0),
      rows: Array(slots).fill(null),
      owners: Array(slots).fill(null),
      effects: Array(slots).fill(0),
      total: Array(slots).fill(0),
      collected: Array(slots).fill(false),
      observation: null,
    }],
    next: s => {
      const edges: Transition<LedgerState>[] = [];
      const add = (action: string, update: (t: LedgerState) => void): void => {
        const t = structuredClone(s);
        t.observation = null;
        update(t);
        edges.push({action, state: t});
      };
      requests.forEach((r, i) => {
        const pc = s.pc[i]!;
        const row = s.rows[r.slot];
        if (pc === 0) {
          if (s.owners[r.slot] !== null || (serialized && s.active !== null)) return;
          if (row) {
            add(`${i}.conflict`, t => {
              t.pc[i] = 5;
              if (serialized) t.active = i;
            });
          } else {
            add(`${i}.claim`, t => {
              t.pc[i] = 1;
              t.owners[r.slot] = i;
              if (serialized) t.active = i;
            });
          }
        } else if (pc === 5) {
          if (row) {
            const same = row.fingerprint === r.fingerprint;
            add(`${i}.${same ? 'replay' : 'reject'}`, t => {
              t.pc[i] = 4;
              if (serialized) t.active = null;
              t.observation = same
                ? {kind: 'replay', expected: row.response, actual: fault === 'replay' ? -1 : row.response}
                : {kind: 'reject', expected: 409, actual: fault === 'fingerprint' ? 201 : 409};
              if (fault === 'duplicate') {
                t.effects[r.slot]!++;
                t.total[r.slot]!++;
              }
            });
          } else {
            add(`${i}.invisible-retry`, t => {
              t.retries[i]!++;
              t.pc[i] = t.retries[i]! < 2 ? 0 : 4;
              if (serialized) t.active = null;
            });
          }
        } else if (pc < 4) {
          add(`${i}.${['', 'execute', 'capture', 'commit'][pc]}`, t => {
            t.pc[i] = pc + 1;
            if (pc === 3) {
              t.rows[r.slot] = {fingerprint: r.fingerprint, response: i};
              t.effects[r.slot]!++;
              t.total[r.slot]!++;
              t.owners[r.slot] = null;
              if (serialized) t.active = null;
            }
          });
          for (const reason of ['non-2xx', 'crash']) {
            add(`${i}.${reason}`, t => {
              t.pc[i] = 4;
              t.owners[r.slot] = null;
              if (serialized) t.active = null;
              if (fault === 'abort') t.rows[r.slot] = {fingerprint: r.fingerprint, response: i};
              t.observation = {kind: 'abort', expected: 0, actual: t.rows[r.slot] === null ? 0 : 1};
            });
          }
        }
        // Destroy preflight sees only committed rows and never claims a key.
        if (!serialized || s.active === null) {
          add(`${i}.probe`, t => {
            const expected = row ? (row.fingerprint === r.fingerprint ? row.response : -2) : -1;
            const actual = fault === 'probe' && s.owners[r.slot] !== null ? s.owners[r.slot]! : expected;
            t.observation = {kind: 'probe', expected, actual};
          });
        }
      });
      s.rows.forEach((row, slot) => {
        if (s.collected[slot] || (serialized && s.active !== null && fault !== 'gc')) return;
        if (row || (fault === 'gc' && s.owners[slot] !== null)) {
          add(`${slot}.expire+gc`, t => {
            t.rows[slot] = null;
            t.collected[slot] = true;
            t.effects[slot] = 0;
            if (fault === 'gc') t.owners[slot] = null;
            t.observation = {kind: 'gc', expected: s.owners[slot] ?? -1, actual: t.owners[slot] ?? -1};
          });
        }
      });
      return edges;
    },
    invariants: ledgerPredicates,
  };
}

// Atomic API projection used to replay every trace, including retries after
// failure and after expiry. Phases above check the transactional assumption.
export type LedgerAction = 'write0' | 'write1' | 'fail' | 'crash' | 'gc' | 'probe0' | 'probe1';
export interface LedgerApiState {
  depth: number;
  fingerprint: number | null;
  effects: number;
}
export const ledgerActions: LedgerAction[] = ['write0', 'write1', 'fail', 'crash', 'gc', 'probe0', 'probe1'];
export function ledgerApiModel({maxDepth = 3}: {maxDepth?: number} = {}): Model<LedgerApiState> {
  return {
    name: `ledger-api(depth=${maxDepth})`,
    init: () => [{depth: 0, fingerprint: null, effects: 0}],
    next: s => s.depth === maxDepth ? [] : ledgerActions.map(action => {
      const t = {...s, depth: s.depth + 1};
      if (action === 'gc') t.fingerprint = null;
      if (action.startsWith('write') && s.fingerprint === null) {
        t.fingerprint = Number(action.slice(-1));
        t.effects++;
      }
      return {action, state: t};
    }),
    terminal: s => s.depth === maxDepth,
  };
}
