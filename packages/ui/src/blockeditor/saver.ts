import {isLocalEditOrigin} from './localHistoryOrigin';
import * as Y from 'yjs';
import type {Awareness} from 'y-protocols/awareness';
import {electSaver, isElectedSaver} from '@/lib/presence';
import type {AwarenessState} from './awareness';

/**
 * Single-saver election and binary snapshot repair (Collab T3 / C5).
 * The lowest write-capable client persists converged local/relayed edits. Other
 * writers use an 8 s backstop for their own unconfirmed state or an observed
 * regression. Coverage includes delete sets; an awareness vector confirms only
 * structs. Full observations and outgoing captures are the durability evidence.
 *
 * Scheduling, retry policy and the indicator follow the same derived coverage
 * facts. Ordinary work keeps the debounce/backstop policy; rejected pure repairs
 * back off. Teardown performs a final best-effort flush, including after an older
 * in-flight PUT. No browser-exit or unobserved-overwrite guarantee is implied.
 */

/** Debounce window for the elected saver's snapshot save (ms). Exported for tuning. */
export const SAVER_DEBOUNCE_MS = 600;
export const SAVER_REPAIR_RETRY_MAX_MS = 30_000;

/**
 * Grace window before a non-saver falls back to saving its OWN edits when the elected
 * saver hasn't confirmed persisting them (ms). Long relative to the live save+confirm
 * round-trip (≈ debounce + a relay RTT), so it never fires while the relay is healthy,
 * only when convergence has genuinely degraded. Exported for tests/tuning.
 */
export const SAVER_BACKSTOP_MS = 8_000;

export interface SaverConnection {
  /** Whether this client is currently the elected saver (tests / inspection). */
  isSaver(): boolean;
  /** Observe the complete durable snapshot after its server-origin merge, even if a no-op. */
  observeServerSnapshot(snapshot: Uint8Array): void;
  /** Tear down; flushes one final save if this client holds un-persisted edits. */
  disconnect(): void;
}

export interface ConnectSaverOptions {
  /** This client's own write capability — a viewer (`false`) is never elected saver. */
  canWrite: boolean;
  /** Actual loaded binary state; null means a JSON-only page needs a binary seed. */
  initialSnapshot?: Uint8Array | null;
  /**
   * Persist the current doc (the component's projection + `onSave` + no-op skip).
   * Resolves on success, REJECTS on failure — the controller relies on that to keep
   * a failed save "unconfirmed" (so the backstop / next debounce retries it). Called at
   * most once per debounce window, only when elected (or on a backstop / final flush).
   * `repair` bypasses any last-saved snapshot cache: that snapshot may have been overwritten.
   * Call `onCaptured` with the exact binary state projected into the outgoing PUT,
   * before awaiting it. Without a projection adapter, the synchronous doc capture is used.
   */
  save: (options?: {repair: boolean; onCaptured?: (snapshot: Uint8Array) => void}) => Promise<void> | void;
  /** Called when this client gains un-persisted edits (→ a "saving" indicator). */
  onPending?: () => void;
  /** Called when all of this client's edits are durably persisted (→ "saved"). */
  onPersisted?: () => void;
  /** Called when the elected role flips (tests / a "you are the saver" affordance). */
  onRoleChange?: (isSaver: boolean) => void;
  /** Override the debounce window (ms). */
  debounceMs?: number;
  /** Override the backstop window (ms). */
  backstopMs?: number;
}

const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
};

const fromBase64 = (b64: string): Uint8Array => {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

/** Coverage includes delete ranges: a state vector alone cannot acknowledge deletions. */
function contains(have: Y.Snapshot, want: Y.Snapshot): boolean {
  for (const [client, clock] of want.sv) if ((have.sv.get(client) ?? 0) < clock) return false;
  for (const [client, ranges] of want.ds.clients) {
    const available = have.ds.clients.get(client) ?? [];
    let index = 0;
    for (const range of ranges) {
      while (index < available.length && available[index].clock + available[index].len <= range.clock) index++;
      const covering = available[index];
      if (!covering || covering.clock > range.clock || covering.clock + covering.len < range.clock + range.len) return false;
    }
  }
  return true;
}
const empty = (): Y.Snapshot => Y.createSnapshot(Y.createDeleteSet(), new Map());
function summary(update: Uint8Array): Y.Snapshot {
  const decoded = Y.decodeUpdate(update);
  const sv = new Map<number, number>();
  for (const struct of decoded.structs) sv.set(struct.id.client, Math.max(sv.get(struct.id.client) ?? 0, struct.id.clock + struct.length));
  return Y.createSnapshot(decoded.ds, sv);
}
function union(a: Y.Snapshot, b: Y.Snapshot): Y.Snapshot {
  const sv = new Map(a.sv);
  for (const [client, clock] of b.sv) sv.set(client, Math.max(clock, sv.get(client) ?? 0));
  // Yjs merges adjacent ranges by extending their DeleteItem objects. Clone
  // those objects so accumulating evidence cannot mutate an in-flight capture.
  const deletions = [a.ds, b.ds].map(source => {
    const copy = Y.createDeleteSet();
    for (const [client, ranges] of source.clients) copy.clients.set(client, ranges.map(({clock, len}) => ({clock, len})));
    return copy;
  });
  return Y.createSnapshot(Y.mergeDeleteSets(deletions), sv);
}

/** Only state covered by both possible commit orders is acknowledged. */
function intersection(a: Y.Snapshot, b: Y.Snapshot): Y.Snapshot {
  const sv = new Map<number, number>();
  for (const [client, clock] of a.sv) {
    const common = Math.min(clock, b.sv.get(client) ?? 0);
    if (common) sv.set(client, common);
  }
  const ds = Y.createDeleteSet();
  for (const [client, left] of a.ds.clients) {
    const right = b.ds.clients.get(client) ?? [];
    const common: Array<{clock: number; len: number}> = [];
    let j = 0;
    for (const range of left) {
      while (j < right.length && right[j].clock + right[j].len <= range.clock) j++;
      for (let k = j; k < right.length && right[k].clock < range.clock + range.len; k++) {
        const start = Math.max(range.clock, right[k].clock);
        const end = Math.min(range.clock + range.len, right[k].clock + right[k].len);
        if (end > start) common.push({clock: start, len: end - start});
      }
    }
    if (common.length) ds.clients.set(client, common);
  }
  return Y.createSnapshot(ds, sv);
}

type EvidenceChange = 'update' | 'settled';
interface Flight {
  capture: Y.Snapshot;
  observation?: Y.Snapshot;
  promise: Promise<void>;
}
interface Checkpoint {
  current: Y.Snapshot;
  durable: Y.Snapshot;
  repairTarget: Y.Snapshot;
  lastOutgoing?: Y.Snapshot;
  ownChanges: Y.Snapshot;
  freshChanges: Y.Snapshot;
  ages: Array<{change: Y.Snapshot; at: number}>;
  seenConfirmations: Map<number, string>;
  listeners: Set<(reason: EvidenceChange) => void>;
  flight?: Flight;
  departureNeedsFlush?: boolean;
  resumeAt?: number;
  lastFailure?: unknown;
  failures: number;
  retryAt: number;
}
// Awareness/permission effects may re-bind while the previous connection's PUT
// is still in flight. Evidence belongs to the document, not to that effect.
const checkpoints = new WeakMap<Y.Doc, Checkpoint>();

export function connectPageSaver(doc: Y.Doc, awareness: Awareness | null, opts: ConnectSaverOptions): SaverConnection {
  const debounceMs = opts.debounceMs ?? SAVER_DEBOUNCE_MS;
  const backstopMs = opts.backstopMs ?? SAVER_BACKSTOP_MS;
  let disposed = false;
  let saver = false;
  const current = Y.snapshot(doc);
  let stored = checkpoints.get(doc);
  if (!stored) {
    const durable = opts.initialSnapshot === null ? empty() : opts.initialSnapshot ? summary(opts.initialSnapshot) : current;
    const seed = contains(durable, current) ? empty() : current;
    stored = {current, durable, repairTarget: durable, ownChanges: seed, freshChanges: seed,
      ages: contains(durable, current) ? [] : [{change: current, at: Date.now()}],
      seenConfirmations: new Map(), listeners: new Set(), failures: 0, retryAt: 0};
    checkpoints.set(doc, stored);
  } else stored.current = current;
  const checkpoint = stored;
  checkpoint.departureNeedsFlush = false;
  let resumeAt = checkpoint.resumeAt;
  checkpoint.resumeAt = undefined;
  let lastBusy = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let deadline = 0;

  // Evidence changes in one place; scheduling and the indicator follow it.
  const derive = () => ({
    missing: !contains(checkpoint.durable, checkpoint.current),
    own: !contains(checkpoint.durable, checkpoint.ownChanges),
    fresh: !contains(checkpoint.durable, checkpoint.freshChanges),
    repair: !contains(checkpoint.durable, checkpoint.repairTarget),
  });
  let state = derive();
  const mayWrite = () => opts.canWrite; // #467: add suspension here, including teardown.
  const needsSave = (teardown = false) => state.missing && (saver || state.own || (teardown
    ? checkpoint.ages.some(item => Date.now() - item.at >= backstopMs)
    : state.repair));
  const refreshStatus = () => {
    if (disposed || !opts.canWrite) return;
    // Obligation is separate from permission to dispatch, so suspension can keep
    // showing pending without issuing PUTs.
    const busy = checkpoint.flight != null || needsSave();
    if (busy !== lastBusy) { lastBusy = busy; (busy ? opts.onPending : opts.onPersisted)?.(); }
  };
  const publishEvidence = (reason: EvidenceChange = 'update') => {
    checkpoint.ages = checkpoint.ages.filter(item => !contains(checkpoint.durable, item.change));
    if (contains(checkpoint.durable, checkpoint.ownChanges)) checkpoint.ownChanges = empty();
    if (contains(checkpoint.durable, checkpoint.freshChanges)) checkpoint.freshChanges = empty();
    state = derive();
    checkpoint.listeners.forEach(listener => listener(reason));
  };
  const acknowledge = (snapshot: Y.Snapshot) => {
    checkpoint.durable = snapshot;
    checkpoint.repairTarget = union(checkpoint.repairTarget, snapshot);
    publishEvidence();
  };
  const cancel = () => { if (timer) clearTimeout(timer); timer = null; deadline = 0; };
  const schedule = (restart = false) => {
    if (disposed || !mayWrite() || !needsSave()) { refreshStatus(); return; }
    const due = Math.max(Math.min(Date.now() + (saver ? debounceMs : backstopMs), resumeAt ?? Infinity), state.fresh ? 0 : checkpoint.retryAt);
    resumeAt = undefined;
    if (timer && !restart && deadline <= due) return;
    cancel(); deadline = due;
    timer = setTimeout(() => { timer = null; deadline = 0; void dispatch(); }, Math.max(0, due - Date.now()));
    refreshStatus();
  };
  // #467 can await this shared promise for a bounded flush and classify lastFailure.
  // Bypassing retry delay is deliberately separate from teardown and write access.
  const dispatch = ({teardown = false, bypassCooldown = false}: {teardown?: boolean; bypassCooldown?: boolean} = {}): Promise<void> | undefined => {
    state = derive();
    if (!mayWrite() || (disposed && !teardown) || !((teardown && checkpoint.departureNeedsFlush && state.missing) || needsSave(teardown))) return;
    if (checkpoint.flight) return checkpoint.flight.promise;
    if (!bypassCooldown && !state.fresh && Date.now() < checkpoint.retryAt) { schedule(); return; }
    const repairing = state.repair;
    const dispatched = checkpoint.current;
    const flight: Flight = {capture: dispatched, promise: Promise.resolve()};
    checkpoint.lastOutgoing = dispatched;
    checkpoint.flight = flight;
    flight.promise = Promise.resolve().then(() => opts.save({repair: repairing, onCaptured: update => {
      flight.capture = checkpoint.current === dispatched ? dispatched : summary(update);
      checkpoint.lastOutgoing = flight.capture;
    }}))
      .then(() => {
        // The response does not establish commit order relative to an observed
        // peer write. Keep only coverage common to both possible orders.
        const covered = flight.observation ? intersection(flight.capture, flight.observation) : flight.capture;
        acknowledge(covered);
        checkpoint.failures = 0; checkpoint.retryAt = 0; checkpoint.lastFailure = undefined;
        if (saver && awareness && !disposed) {
          try { awareness.setLocalStateField('saved', toBase64(Y.encodeStateVector(covered.sv))); }
          catch { /* awareness may have disconnected */ }
        }
      })
      .catch(error => {
        checkpoint.lastFailure = error;
        state = derive();
        if (repairing && !state.fresh) {
          checkpoint.failures++;
          checkpoint.retryAt = Date.now() + Math.min(SAVER_REPAIR_RETRY_MAX_MS, 1200 * 2 ** Math.min(checkpoint.failures - 1, 5));
        }
      })
      .finally(() => {
        checkpoint.flight = undefined;
        publishEvidence('settled');
        if (disposed && !teardown && checkpoint.listeners.size === 0) void dispatch({teardown: true, bypassCooldown: true});
      });
    if (!saver && !teardown) schedule();
    refreshStatus();
    return flight.promise;
  };
  const onEvidence = (reason: EvidenceChange) => {
    if (disposed || !opts.canWrite) return;
    state = derive();
    if (reason === 'settled') schedule(saver);
    refreshStatus();
  };
  const onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (disposed || !opts.canWrite) return;
    checkpoint.current = Y.snapshot(doc);
    if (origin === 'server') { state = derive(); return; }
    const change = summary(update);
    checkpoint.ages.push({change, at: Date.now()});
    checkpoint.freshChanges = union(checkpoint.freshChanges, change);
    if (isLocalEditOrigin(doc, origin) || origin == null || (origin instanceof Y.UndoManager && origin.doc === doc)) {
      checkpoint.ownChanges = union(checkpoint.ownChanges, change);
    }
    publishEvidence();
    checkpoint.failures = 0; checkpoint.retryAt = 0;
    schedule(saver);
  };
  const recompute = (initial = false) => {
    if (disposed) return;
    const states = (awareness?.getStates() ?? new Map()) as Map<number, AwarenessState>;
    const next = isElectedSaver(states, {localClientId: doc.clientID, localCanWrite: opts.canWrite});
    const changed = next !== saver;
    saver = next;
    if (changed) { cancel(); opts.onRoleChange?.(saver); }
    if (!saver && opts.canWrite) {
      const id = electSaver(states, {localClientId: doc.clientID, localCanWrite: opts.canWrite});
      const encoded = id == null ? undefined : states.get(id)?.saved;
      if (id != null && encoded && checkpoint.seenConfirmations.get(id) !== encoded) {
        try {
          checkpoint.seenConfirmations.set(id, encoded);
          acknowledge(union(checkpoint.durable, Y.createSnapshot(Y.createDeleteSet(), Y.decodeStateVector(fromBase64(encoded)))));
        } catch { /* malformed advisory vector */ }
      }
      if (!needsSave()) cancel();
    }
    // Loading a JSON-only base follows main: no connect-time PUT/debounce.
    // Its seed flushes on re-bind/teardown, or the non-saver backstop.
    if (!(initial && saver && resumeAt === undefined)) {
      if (changed && !initial && needsSave()) void dispatch();
      else schedule();
    }
    refreshStatus();
  };
  const onAwareness = () => recompute();
  checkpoint.listeners.add(onEvidence);
  if (awareness) {
    try { awareness.setLocalStateField('canWrite', opts.canWrite); }
    catch { /* awareness may be closing during effect setup */ }
    awareness.on('change', onAwareness);
  }
  doc.on('update', onDocUpdate);
  recompute(true);
  return {
    isSaver: () => saver,
    observeServerSnapshot(update) {
      if (disposed || !opts.canWrite) return;
      checkpoint.current = Y.snapshot(doc);
      const observed = summary(update);
      if (!checkpoint.lastOutgoing || !Y.equalSnapshots(checkpoint.lastOutgoing, observed)) {
        checkpoint.repairTarget = union(checkpoint.repairTarget, checkpoint.current);
        if (checkpoint.flight) checkpoint.flight.observation = observed;
      }
      checkpoint.ages.push({change: checkpoint.current, at: Date.now()});
      acknowledge(observed);
      if (!state.missing) cancel();
      else schedule();
      refreshStatus();
    },
    disconnect() {
      if (disposed) return;
      state = derive();
      checkpoint.departureNeedsFlush = needsSave(true);
      disposed = true;
      doc.off('update', onDocUpdate);
      awareness?.off('change', onAwareness);
      checkpoint.listeners.delete(onEvidence);
      checkpoint.resumeAt = deadline || undefined;
      cancel();
      void dispatch({teardown: true, bypassCooldown: true});
    },
  };
}
