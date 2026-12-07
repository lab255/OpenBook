import type {Model, Transition} from '../explore';

interface Client {
  live: boolean;
  ops: number;
  dirty: boolean;
  saving: number | null;
  confirmed: number;
  phase: number;
  view: number;
}
interface State {
  clients: Client[];
  durable: number;
  stale: number | null;
  rest: number;
}
/** Legacy unfixed saver, retained ONLY for the original mutation/control.
 * Bounded awareness slice: 2–3 clients, one op each, one
 * debounce or backstop/save/confirmation per client and one concurrent REST snapshot. Bits
 * represent grow-only operation IDs, not document content. Leave uses the real
 * dirty/unconfirmed final-flush rule. Views independently start solo or fully populated and may be stale. Each client
 * joins/leaves once. This excludes relay delivery and repeated election changes;
 * it is a durability counterexample slice, not a complete election proof. */
interface ElectionOptions {
  mergeWrites?: boolean;
  clients?: number;
}

export function collabElection({mergeWrites = false, clients = 2}: ElectionOptions = {}): Model<State> {
  return {
    name: `C5(${clients} clients, ${clients} ops, one REST writer, merge=${mergeWrites})`,
    init: () => Array.from({length: 1 << clients}, (_, views) => ({
      clients: Array.from({length: clients}, (_, i) => ({
        live: false,
        ops: 0,
        dirty: false,
        saving: null,
        confirmed: 0,
        phase: -1,
        view: views & (1 << i) ? (1 << clients) - 1 : 1 << i,
      })),
      durable: 0,
      stale: null,
      rest: 0,
    })),
    next(s) {
      const out: Transition<State>[] = [];
      const step = (action: string, patch: Partial<State>) => out.push({action, state: {...s, ...patch}});
      s.clients.forEach((c, i) => {
        const change = (action: string, patch: Partial<Client>, durable = s.durable) => step(`c${i}.${action}`, {
          durable,
          clients: s.clients.map((v, j) => i === j ? {...v, ...patch} : v),
        });
        if (c.phase === -1) change('join', {live: true, phase: 0});
        if (c.phase === 0) change('edit', {ops: 1 << i, dirty: true, phase: 1});
        if (c.phase === 1) {
          const lowerWriterVisible = (c.view & ((1 << i) - 1)) !== 0;
          const timer = lowerWriterVisible ? 'backstop.capture' : 'debounce.capture';
          change(timer, {saving: c.ops, dirty: false, phase: 2});
        }
        if (c.phase === 2) change('commit', {phase: 3}, mergeWrites ? s.durable | c.saving! : c.saving!);
        if (c.phase === 3) change('confirm', {confirmed: c.saving!, saving: null, phase: 4});
        if (c.phase === 4) {
          const needsFinalSave = c.dirty || !(c.confirmed & (1 << i));
          change('leave', {live: false, phase: 5}, needsFinalSave ? s.durable | c.ops : s.durable);
        }
      });
      if (s.rest === 0) step('REST.capture', {stale: s.durable, rest: 1});
      if (s.rest === 1) step('REST.commit.server-merge-no-dirty', {durable: mergeWrites ? s.durable | s.stale! : s.stale!, rest: 2});
      return out;
    },
    invariants: {
      C5: s => s.clients.every((c, i) => {
        const op = 1 << i;
        if (c.phase <= 0 || (s.durable & op)) return true;
        return s.clients.some(v =>
          v.live && !!(v.ops & op) && (v.dirty || v.saving !== null || !(v.confirmed & op)),
        );
      }),
    },
    terminal: s => s.rest === 2 && s.clients.every(c => c.phase === 5),
  };
}

interface RepairClient {
  live: boolean;
  ops: number;
  dirty: boolean;
  captured: number | null;
  committed: boolean;
  pending: number | null;
}
export interface RepairState {
  clients: RepairClient[];
  durable: number;
  lateEdited: boolean;
}
export const coversLiveHolders = (s: RepairState): boolean =>
  s.clients.every(c => !c.live || (c.ops & ~s.durable) === 0);

/** All clients start live with one authored op, isolated relay/awareness. One
 * further c1 edit and its optional disconnect model R1. PUT capture, commit,
 * response, and latest-snapshot observation are separate. Each self-echo can be
 * lost or delayed until response; peers observe each commit before the next commit.
 * A newer peer notification supersedes a delayed self-echo (ordered event stream). No clocks,
 * errors, deletion semantics or arbitrary disconnect histories are modeled here.
 */
export function collabRepair({clients = 2, recheckCompletion = true}: {
  clients?: number;
  recheckCompletion?: boolean;
} = {}): Model<RepairState> {
  return {
    name: `C5 repair(${clients} clients, late edit, lossy self-echo, recheck=${recheckCompletion})`,
    key: s => JSON.stringify(s),
    init: () => [{
      clients: Array.from({length: clients}, (_, i) => ({
        live: true, ops: 1 << i, dirty: true, captured: null, committed: false, pending: null,
      })),
      durable: 0,
      lateEdited: false,
    }],
    next(s) {
      const out: Transition<RepairState>[] = [];
      const change = (id: number, action: string, patch: Partial<RepairClient>, statePatch: Partial<RepairState> = {}) => {
        out.push({action: `c${id}.${action}`, state: {...s, ...statePatch,
          clients: s.clients.map((c, i) => i === id ? {...c, ...patch} : c)}});
      };
      s.clients.forEach((c, id) => {
        if (c.live && c.dirty && c.captured === null)
          change(id, 'capture', {captured: c.ops, dirty: false});
        if (c.captured !== null && !c.committed) {
          for (const echo of [false, true]) {
            out.push({action: `c${id}.commit.${echo ? 'delayEcho' : 'dropEcho'}`, state: {...s,
              durable: c.captured,
              clients: s.clients.map((peer, j) => j === id ? {...peer,
                committed: true, pending: peer.live && echo ? c.captured : null,
              } : peer.live ? {...peer,
                ops: peer.ops | c.captured!, dirty: (peer.ops & ~c.captured!) !== 0, pending: null,
              } : peer),
            }});
          }
        }
        if (c.captured !== null && c.committed) {
          change(id, 'confirm', {
            dirty: c.dirty || (recheckCompletion && (c.ops & ~c.captured) !== 0),
            captured: null, committed: false, pending: null,
          });
        }
        if (c.live && c.pending !== null) {
          change(id, 'observe', {
            ops: c.ops | c.pending, dirty: (c.ops & ~c.pending) !== 0, pending: null,
          });
        }
        if (id === 1 && c.live && c.captured === null && !s.lateEdited)
          change(id, 'edit', {ops: c.ops | (1 << clients), dirty: true}, {lateEdited: true});
        if (id === 1 && c.live && c.captured === null && s.lateEdited)
          change(id, 'leave', {live: false, pending: null, captured: c.dirty ? c.ops : null, dirty: false});
      });
      return out;
    },
    invariants: {
      C5quiescent: s => coversLiveHolders(s) || s.clients.some(c =>
        (c.live && (c.dirty || c.pending !== null)) || c.captured !== null),
    },
  };
}
