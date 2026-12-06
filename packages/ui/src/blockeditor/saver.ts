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

export function connectPageSaver(doc: Y.Doc, awareness: Awareness | null, opts: ConnectSaverOptions): SaverConnection {
  const debounceMs = opts.debounceMs ?? SAVER_DEBOUNCE_MS;
  const backstopMs = opts.backstopMs ?? SAVER_BACKSTOP_MS;
  let disposed = false;
  let saver = false;
  const seenConfirmations = new Map<number, string>();
  let current = Y.snapshot(doc);
  let durable = current;
  let repairTarget = current;
  let lastOutgoing: Y.Snapshot | undefined;
  let ownChanges = empty();
  let freshChanges = empty();
  let saving = false;
  let lastBusy = false;
  let failures = 0;
  let retryAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let deadline = 0;

  // All decisions derive from these coverage facts. The other state is evidence
  // (acknowledged snapshots, authored changes) or execution (timer/in-flight PUT).
  const derive = () => ({
    missing: !contains(durable, current),
    own: !contains(durable, ownChanges),
    fresh: !contains(durable, freshChanges),
    repair: !contains(durable, repairTarget),
  });
  let state = derive();
  const eligible = () => {
    return opts.canWrite && state.missing && (saver || state.own || state.repair);
  };
  const refreshStatus = () => {
    const busy = saving || eligible();
    if (busy !== lastBusy) { lastBusy = busy; (busy ? opts.onPending : opts.onPersisted)?.(); }
  };
  const cancel = () => { if (timer) clearTimeout(timer); timer = null; deadline = 0; };
  const acknowledge = (snapshot: Y.Snapshot) => {
    durable = snapshot;
    repairTarget = union(repairTarget, snapshot);
    if (contains(durable, ownChanges)) ownChanges = empty();
    if (contains(durable, freshChanges)) freshChanges = empty();
    state = derive();
  };
  const schedule = (restart = false) => {
    if (disposed || !eligible()) { refreshStatus(); return; }
    const due = Math.max(Date.now() + (saver ? debounceMs : backstopMs), state.fresh ? 0 : retryAt);
    if (timer && !restart && deadline <= due) return;
    cancel();
    deadline = due;
    timer = setTimeout(() => { timer = null; deadline = 0; dispatch(); }, Math.max(0, due - Date.now()));
    refreshStatus();
  };
  // Shared flush seam for teardown and a future explicit flush/suspension API.
  const dispatch = (final = false): void => {
    if (!opts.canWrite || saving || (!final && disposed)) return;
    if (!state.missing || (!final && !eligible())) return;
    if (!final && !state.fresh && Date.now() < retryAt) { schedule(); return; }
    const repairing = state.repair;
    const dispatched = current;
    let capture = dispatched;
    lastOutgoing = capture;
    saving = true;
    void Promise.resolve().then(() => opts.save({repair: repairing, onCaptured: update => {
      // The adapter projects this doc. With no intervening update the existing
      // summary is exact; only asynchronous changed captures need decoding.
      capture = current === dispatched ? dispatched : summary(update);
      lastOutgoing = capture;
    }}))
      .then(() => {
        acknowledge(capture);
        failures = 0; retryAt = 0;
        if (saver && awareness && !disposed) {
          try { awareness.setLocalStateField('saved', toBase64(Y.encodeStateVector(capture.sv))); }
          catch { /* awareness may have disconnected */ }
        }
      })
      .catch(() => {
        if (repairing && !state.fresh) {
          failures++;
          retryAt = Date.now() + Math.min(SAVER_REPAIR_RETRY_MAX_MS, 1200 * 2 ** Math.min(failures - 1, 5));
        }
      })
      .finally(() => {
        saving = false;
        if (disposed) {
          if (!final && state.missing) dispatch(true);
          return;
        }
        schedule(saver);
        refreshStatus();
      });
    // Preserve the existing non-saver cadence while an attempt is in flight.
    if (!saver && !final) schedule();
    refreshStatus();
  };
  const onDocUpdate = (update: Uint8Array, origin: unknown) => {
    current = Y.snapshot(doc);
    if (origin === 'server') { state = derive(); return; }
    const change = summary(update);
    freshChanges = union(freshChanges, change);
    if (isLocalEditOrigin(doc, origin) || origin == null || (origin instanceof Y.UndoManager && origin.doc === doc)) {
      ownChanges = union(ownChanges, change);
    }
    state = derive();
    failures = 0; retryAt = 0;
    schedule(saver);
    refreshStatus();
  };
  const recompute = () => {
    if (disposed) return;
    const states = (awareness?.getStates() ?? new Map()) as Map<number, AwarenessState>;
    const next = isElectedSaver(states, {localClientId: doc.clientID, localCanWrite: opts.canWrite});
    const changed = next !== saver;
    saver = next;
    if (changed) { cancel(); opts.onRoleChange?.(saver); }
    if (!saver) {
      const id = electSaver(states, {localClientId: doc.clientID, localCanWrite: opts.canWrite});
      const encoded = id == null ? undefined : states.get(id)?.saved;
      // A cursor update repeats the same advisory vector. Reusing it after a
      // regressed full snapshot would falsely acknowledge the erased state.
      if (id != null && encoded && seenConfirmations.get(id) !== encoded) {
        try {
          seenConfirmations.set(id, encoded);
          // Awareness confirms structs only. Never invent a deletion acknowledgement.
          acknowledge(union(durable, Y.createSnapshot(Y.createDeleteSet(), Y.decodeStateVector(fromBase64(encoded)))));
        } catch { /* malformed advisory vector */ }
      }
      if (!eligible()) cancel();
    }
    if (changed && eligible()) dispatch();
    else schedule();
    refreshStatus();
  };
  if (awareness) {
    awareness.setLocalStateField('canWrite', opts.canWrite);
    awareness.on('change', recompute);
  }
  doc.on('update', onDocUpdate);
  recompute();
  return {
    isSaver: () => saver,
    observeServerSnapshot(update) {
      if (disposed || !opts.canWrite) return;
      current = Y.snapshot(doc);
      const observed = summary(update);
      // An explicit peer observation makes missing held state our responsibility,
      // including peer edits that were never confirmed. An echo of our own
      // capture must not adopt fresh peer work that arrived during that PUT.
      if (!lastOutgoing || !Y.equalSnapshots(lastOutgoing, observed)) repairTarget = union(repairTarget, current);
      acknowledge(observed);
      if (!state.missing) cancel();
      else schedule(); // an echo never postpones an existing deadline
      refreshStatus();
    },
    disconnect() {
      if (disposed) return;
      disposed = true;
      doc.off('update', onDocUpdate);
      awareness?.off('change', recompute);
      cancel();
      dispatch(true);
    },
  };
}
