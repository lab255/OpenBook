import {isPageTrashedError, PageTrashedError, PageRevisionConflictError} from '@book.dev/sdk';
import {ANSWER_EXPECTED_MS, SAVE_FLUSH_TIMEOUT_MS, TRASH_PROBE_MS, waitForSave} from '@/lib/saveDeadline';
import {isLocalEditOrigin} from './localHistoryOrigin';
import * as Y from 'yjs';
import type {Awareness} from 'y-protocols/awareness';
import {electSaver, isElectedSaver} from '@/lib/presence';
import type {AwarenessState} from './awareness';

/**
 * Single-saver election and binary snapshot repair (Collab T3 / C5).
 * The lowest write-capable client persists converged local/relayed edits. Other
 * writers use an 8 s backstop for any unconfirmed state. Coverage includes delete
 * sets; vectors certify structs and local
 * deletions co-delivered with them, never deletion-only frames. Full observations
 * and outgoing captures provide the remaining durability evidence.
 *
 * Scheduling, retry policy and the indicator follow the same derived coverage
 * facts. Ordinary work keeps the debounce/backstop policy; rejected pure repairs
 * back off. Teardown performs a final best-effort flush, in parallel with an older
 * in-flight PUT, never after departure. No browser-exit or unobserved-overwrite
 * guarantee is implied.
 */

/** Debounce window for the elected saver's snapshot save (ms). Exported for tuning. */
export const SAVER_DEBOUNCE_MS = 600;
export const SAVER_REPAIR_RETRY_MAX_MS = 30_000;

/**
 * Grace window before a non-saver falls back to saving held edits when the elected
 * saver hasn't confirmed persisting them (ms). Long relative to the live save+confirm
 * round-trip (≈ debounce + a relay RTT), so it never fires while the relay is healthy,
 * only when convergence has genuinely degraded. Exported for tests/tuning.
 */
export const SAVER_BACKSTOP_MS = 8_000;

/** Three stale-base attempts exhausted; retry only after a new edit. */
export class SaveRetryLimitError extends Error {}

/** `since`: from where on each author's part of the document is unsaved. `deleted`: what was taken
 *  out of it, as author, start and length. */
export interface UnsavedEdits { since: Map<number, number>; deleted: Array<[client: number, clock: number, length: number]> }

export interface SaverConnection {
  /** Whether this client is currently the elected saver (tests / inspection). */
  isSaver(): boolean;
  /** Current durable evidence, including peer confirmations, for replacement adoption. */
  hasUnsavedOwnChanges(): boolean;
  /** Any unpersisted state, including relayed peers and deletion-only changes. */
  hasUnsavedChanges(): boolean;
  /** Work done here that the server hasn't confirmed. Opening a page is not work, and
   *  neither is what a peer typed: they save that themselves. */
  hasUnsavedEdits(): boolean;
  /** Those edits, also after `disconnect` and while writing isn't possible. Null: there are none. */
  unsavedEdits(): UnsavedEdits | null;
  /** The last save failed, or nobody has confirmed those edits for a while. */
  isStuck(): boolean;
  suspendConflict(error: PageRevisionConflictError): void;
  /** Observe the complete durable snapshot after its server-origin merge, even if a no-op. */
  observeServerSnapshot(snapshot: Uint8Array): void;
  /** Tear down; flushes one final save if this client holds un-persisted edits. */
  flush(): Promise<void>;
  resume(): void;
  /** The browser is about to drop this page: send what is unsaved now, without waiting. */
  leave(): void;
  releaseInitialEdits(): void;
  /** Every save on its way has arrived or failed, also the last one after `disconnect`. */
  settled(): Promise<void>;
  disconnect(): void;
}

export interface ConnectSaverOptions {
  /** This client's own write capability — a viewer (`false`) is never elected saver. */
  canWrite: boolean;
  /** Actual loaded binary state; null means a JSON-only page needs a binary seed. */
  initialSnapshot?: Uint8Array | null;
  /** Pristine local state after decoding/seeding, before editor or relay changes. */
  loadedSnapshot?: Y.Snapshot;
  /** Hold missed pre-bind changes until permission resolves; later user edits retain ordinary policy. */
  initialEditsWritable?: boolean;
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
  /** Sends only what the server lacks, to be merged there. It is small enough for the browser
   *  to deliver after the page is gone, and can't overwrite what others saved meanwhile. */
  sendMissing?: (update: string) => void;
  /** Called when this client gains un-persisted edits (→ a "saving" indicator). */
  onPending?: () => void;
  onFailed?: () => void;
  /** Called when all of this client's edits are durably persisted (→ "saved"). */
  onPersisted?: () => void;
  onTrashed?: () => void;
  onConflict?: () => void;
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
type Range = {clock: number; len: number};
/** The parts of `want` that `have` lacks. */
const uncovered = (have: Range[], want: Range[]): Range[] => want.flatMap(({clock, len}) => {
  const parts: Range[] = [];
  let at = clock;
  for (const known of have) {
    if (known.clock + known.len <= at || known.clock >= clock + len) continue;
    if (known.clock > at) parts.push({clock: at, len: known.clock - at});
    at = known.clock + known.len;
  }
  return at < clock + len ? [...parts, {clock: at, len: clock + len - at}] : parts;
});
const empty = (): Y.Snapshot => Y.createSnapshot(Y.createDeleteSet(), new Map());
function summary(update: Uint8Array, incremental = false): Y.Snapshot {
  const decoded = Y.decodeUpdate(update);
  const sv = new Map<number, number>();
  for (const struct of decoded.structs) {
    const clock = sv.get(struct.id.client) ?? 0;
    // Full updates may encode pending structs beyond a lost relay frame. A gap
    // or Skip cannot certify the absent prefix. Deltas only describe obligations.
    if (incremental || (!(struct instanceof Y.Skip) && struct.id.clock <= clock)) {
      sv.set(struct.id.client, Math.max(clock, struct.id.clock + struct.length));
    }
  }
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

type EvidenceChange = 'update' | 'settled' | 'rebound-settled';
interface Flight {
  capture: Y.Snapshot;
  observation?: Y.Snapshot;
  promise: Promise<void>;
  startedAt: number;
  ownerDisposed: () => boolean;
}
interface Checkpoint {
  current: Y.Snapshot;
  durable: Y.Snapshot;
  repairTarget: Y.Snapshot;
  lastOutgoing?: Y.Snapshot;
  ownChanges: Y.Snapshot;
  edits: Y.Snapshot;
  editedAt: number;
  ownDeleteProofs: Array<{clock: number; deletions: Y.Snapshot['ds']}>;
  freshChanges: Y.Snapshot;
  ages: Array<{change: Y.Snapshot; at: number}>;
  seenConfirmations: Map<number, string>;
  confirmationLimits: Map<number, {ceiling: number; held: number}>;
  canWrite: boolean;
  /** The server has a history of this page that a change can be merged into. */
  mergeable: boolean;
  listeners: Set<(reason: EvidenceChange) => void>;
  flights: Set<Flight>;
  resumeAt?: number;
  lastFailure?: unknown;
  failures: number;
  retryAt: number;
  initialEditsHeld?: boolean;
  retryExhausted?: boolean;
  conflict?: PageRevisionConflictError;
  trashed?: boolean;
  trashProbeAt?: number;
  trashEpoch?: number;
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
  let editedBeforeFirstBind = false;
  if (!stored) {
    let durable = opts.loadedSnapshot ?? current;
    let needsSeed = opts.initialSnapshot === null;
    try { durable = opts.initialSnapshot === null ? empty() : opts.initialSnapshot ? summary(opts.initialSnapshot) : (opts.loadedSnapshot ?? current); }
    catch { durable = empty(); needsSeed = true; } // JSON fallback was decoded from unreadable binary.
    const loaded = opts.loadedSnapshot ?? (needsSeed ? current : durable);
    editedBeforeFirstBind = !contains(loaded, current);
    const seed = contains(durable, current) ? empty() : current;
    stored = {current, durable, repairTarget: durable, ownChanges: seed, edits: editedBeforeFirstBind ? seed : empty(), editedAt: Date.now(), ownDeleteProofs: [], freshChanges: needsSeed && !editedBeforeFirstBind ? empty() : seed,
      ages: contains(durable, current) ? [] : [{change: current, at: Date.now()}],
      seenConfirmations: new Map(), confirmationLimits: new Map(), canWrite: opts.canWrite, mergeable: !!opts.initialSnapshot && !needsSeed, listeners: new Set(), flights: new Set(), failures: 0, retryAt: 0};
    stored.initialEditsHeld = editedBeforeFirstBind && opts.initialEditsWritable === false;
    checkpoints.set(doc, stored);
  } else stored.current = current;
  const checkpoint = stored;
  const releasedInitialEdits = checkpoint.initialEditsHeld && opts.initialEditsWritable !== false;
  if (releasedInitialEdits) checkpoint.initialEditsHeld = false;
  const gainedWrite = opts.canWrite && !checkpoint.canWrite;
  checkpoint.canWrite = opts.canWrite;
  let resumeAt = checkpoint.resumeAt;
  checkpoint.resumeAt = undefined;
  let lastBusy = false;
  let notifiedTrashEpoch: number | undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let deadline = 0;
  let trashTimer: ReturnType<typeof setTimeout> | null = null;

  // Evidence changes in one place; scheduling and the indicator follow it.
  const derive = () => ({
    missing: opts.canWrite && !contains(checkpoint.durable, checkpoint.current),
    own: opts.canWrite && !contains(checkpoint.durable, checkpoint.ownChanges),
    fresh: opts.canWrite && !contains(checkpoint.durable, checkpoint.freshChanges),
    repair: opts.canWrite && !contains(checkpoint.durable, checkpoint.repairTarget),
  });
  let state = derive();
  const mayWrite = (probe = false, teardown = false) => opts.canWrite && (!checkpoint.initialEditsHeld || teardown) && !checkpoint.retryExhausted && !checkpoint.conflict && (!checkpoint.trashed || probe);
  const needsSave = (teardown = false) => state.missing && (!teardown || saver || state.own
    || checkpoint.ages.some(item => Date.now() - item.at >= backstopMs));
  const refreshStatus = () => {
    if (disposed || !opts.canWrite) return;
    if (checkpoint.conflict && !state.missing) {
      checkpoint.conflict = undefined;
      checkpoint.lastFailure = undefined;
      lastBusy = true; // notify the shell that a previously refused state is now covered
    }
    if (checkpoint.retryExhausted && !state.missing) { checkpoint.retryExhausted = false; lastBusy = true; }
    if (checkpoint.retryExhausted) { opts.onFailed?.(); return; }
    if (checkpoint.conflict) { opts.onConflict?.(); return; }
    if (checkpoint.trashed) {
      if (notifiedTrashEpoch !== checkpoint.trashEpoch) { notifiedTrashEpoch = checkpoint.trashEpoch; opts.onTrashed?.(); }
      return;
    }
    // Obligation is separate from permission to dispatch, so suspension can keep
    // showing pending without issuing PUTs.
    const busy = checkpoint.flights.size > 0 || (!checkpoint.initialEditsHeld && state.missing && (saver || state.own || state.repair));
    if (busy !== lastBusy) { lastBusy = busy; (busy ? opts.onPending : opts.onPersisted)?.(); }
  };
  const publishEvidence = (reason: EvidenceChange = 'update') => {
    checkpoint.ages = checkpoint.ages.filter(item => !contains(checkpoint.durable, item.change));
    if (contains(checkpoint.durable, checkpoint.freshChanges)) checkpoint.freshChanges = empty();
    state = derive();
    checkpoint.listeners.forEach(listener => listener(reason));
  };
  const acknowledge = (snapshot: Y.Snapshot) => {
    checkpoint.durable = snapshot;
    for (const [client, limit] of checkpoint.confirmationLimits) {
      if ((snapshot.sv.get(client) ?? 0) >= limit.held) checkpoint.confirmationLimits.delete(client);
    }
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
  const probeTrash = () => {
    if (disposed || !opts.canWrite || !checkpoint.trashed || !derive().missing) {
      if (trashTimer) clearTimeout(trashTimer);
      trashTimer = null;
      return;
    }
    if (trashTimer) return;
    trashTimer = setTimeout(() => {
      trashTimer = null;
      // Advance even if this probe coalesces with an active PUT. Re-arm only
      // after it settles, never a zero-delay loop around an early return.
      checkpoint.trashProbeAt = Date.now() + TRASH_PROBE_MS;
      void Promise.resolve(dispatch({probe: true, bypassCooldown: true})).finally(probeTrash);
    }, Math.max(0, (checkpoint.trashProbeAt ?? 0) - Date.now()));
  };
  // A bounded pre-trash flush can await the document's active promises.
  // Bypassing retry delay is deliberately separate from teardown and write access.
  const dispatch = ({teardown = false, bypassCooldown = false, probe = false}: {teardown?: boolean; bypassCooldown?: boolean; probe?: boolean} = {}): Promise<void> | undefined => {
    state = derive();
    if (!mayWrite(teardown || probe, teardown) || (disposed && !teardown) || !(teardown && checkpoint.trashed ? state.missing : needsSave(teardown))) return;
    for (const active of checkpoint.flights) {
      // A new binding owns its own debounce; teardown sends newer state now.
      // Only connected work coalesces captures; departure must survive a rejected flight.
      if (!teardown && (contains(active.capture, checkpoint.current) || !active.ownerDisposed())) return active.promise;
    }
    if (!bypassCooldown && !state.fresh && Date.now() < checkpoint.retryAt) { schedule(); return; }
    if (teardown) checkpoint.resumeAt = undefined;
    if (probe) checkpoint.trashProbeAt = Date.now() + TRASH_PROBE_MS;
    const trashEpoch = checkpoint.trashEpoch;
    const repairing = state.repair;
    const dispatched = checkpoint.current;
    const flight: Flight = {capture: dispatched, promise: Promise.resolve(), startedAt: Date.now(), ownerDisposed: () => disposed};
    checkpoint.lastOutgoing = dispatched;
    checkpoint.flights.add(flight);
    flight.promise = Promise.resolve().then(() => {
      // A replacement can suspend this history after dispatch but before this
      // microtask. Never start a PUT on the newly superseded document.
      if (checkpoint.conflict) throw checkpoint.conflict;
      return opts.save({repair: repairing, onCaptured: update => {
        flight.capture = checkpoint.current === dispatched ? dispatched : summary(update);
        checkpoint.lastOutgoing = flight.capture;
      }}); })
      .then(() => {
        // The response does not establish commit order relative to an observed
        // peer write. Keep only coverage common to both possible orders.
        const covered = flight.observation ? intersection(flight.capture, flight.observation) : flight.capture;
        if (checkpoint.trashEpoch === trashEpoch) {
          checkpoint.trashed = false;
          if (trashTimer) clearTimeout(trashTimer);
          trashTimer = null;
        }
        checkpoint.mergeable = true;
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
        if (error instanceof SaveRetryLimitError) { checkpoint.retryExhausted = true; cancel(); refreshStatus(); return; }
        if (error instanceof PageRevisionConflictError && error.reason !== 'stale-base') {
          checkpoint.conflict = error; cancel(); refreshStatus(); return;
        }
        if (isPageTrashedError(error)) {
          checkpoint.trashed = true;
          checkpoint.trashEpoch = (checkpoint.trashEpoch ?? 0) + 1;
          checkpoint.trashProbeAt = Date.now() + TRASH_PROBE_MS;
          checkpoint.failures = 0; checkpoint.retryAt = 0;
          cancel();
          if (trashTimer) clearTimeout(trashTimer);
          trashTimer = null;
          refreshStatus();
          return; // Neither repair nor seed-only backoff applies to trash.
        }
        if (probe && checkpoint.trashEpoch === trashEpoch) {
          // A transport failure cannot confirm trash. Leave suspension and let
          // the unchanged ordinary retry policy below decide the next attempt.
          checkpoint.trashed = false;
          lastBusy = false; // Publish pending again to replace the trash label.
        }
        // Seed-only flushes have no user work behind them, just like repairs.
        if (!state.fresh) {
          checkpoint.failures++;
          checkpoint.retryAt = Date.now() + Math.min(SAVER_REPAIR_RETRY_MAX_MS, 1200 * 2 ** Math.min(checkpoint.failures - 1, 5));
        }
      })
      .finally(() => {
        checkpoint.flights.delete(flight);
        publishEvidence(disposed ? 'rebound-settled' : 'settled');
      });
    if (!saver && !teardown) schedule();
    refreshStatus();
    return flight.promise;
  };
  const onEvidence = (reason: EvidenceChange) => {
    if (disposed || !opts.canWrite) return;
    state = derive();
    probeTrash();
    if (reason !== 'update') schedule(reason === 'settled' && saver);
    refreshStatus();
  };
  const onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (disposed || !opts.canWrite) return;
    checkpoint.current = Y.snapshot(doc);
    if (origin === 'server') { state = derive(); return; }
    checkpoint.retryExhausted = false;
    const change = summary(update, true);
    checkpoint.ages.push({change, at: Date.now()});
    checkpoint.freshChanges = union(checkpoint.freshChanges, change);
    if (isLocalEditOrigin(doc, origin) || origin == null || (origin instanceof Y.UndoManager && origin.doc === doc)) {
      checkpoint.initialEditsHeld = false;
      checkpoint.ownChanges = union(checkpoint.ownChanges, change);
      checkpoint.edits = union(checkpoint.edits, change);
      checkpoint.editedAt = Date.now();
      const clock = change.sv.get(doc.clientID);
      if (clock && change.ds.clients.size) checkpoint.ownDeleteProofs.push({clock, deletions: change.ds});
    }
    // Typed by the same person in another tab, which saves it. Until it has, it is unsaved here too.
    else if (origin === 'bc-remote') checkpoint.edits = union(checkpoint.edits, change);
    publishEvidence();
    checkpoint.failures = 0; checkpoint.retryAt = 0;
    if (checkpoint.trashed) probeTrash();
    else schedule(saver);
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
          const confirmed = Y.decodeStateVector(fromBase64(encoded));
          for (const [client, {ceiling, held}] of checkpoint.confirmationLimits) {
            // Only our own clock above the locally observed bound proves the
            // confirming write happened after that observation. A remote clock
            // may already have existed elsewhere, so it cannot release this guard.
            if (client === doc.clientID && (confirmed.get(client) ?? 0) > held) continue;
            if (confirmed.has(client)) confirmed.set(client, Math.min(ceiling, confirmed.get(client)!));
          }
          let evidence = Y.createSnapshot(Y.createDeleteSet(), confirmed);
          // A new local struct and a deletion emitted in the SAME original
          // transaction travel together. A deletion-only frame has no such proof.
          for (const proof of checkpoint.ownDeleteProofs) {
            if ((confirmed.get(doc.clientID) ?? 0) >= proof.clock) evidence = union(evidence, Y.createSnapshot(proof.deletions, new Map()));
          }
          acknowledge(union(checkpoint.durable, evidence));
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
  recompute(!gainedWrite);
  // Only the first binding can miss updates emitted before our listener exists.
  // A pristine seed still follows the existing open-only and re-bind policy.
  if (editedBeforeFirstBind || releasedInitialEdits) schedule();
  probeTrash();
  if (gainedWrite && needsSave()) void dispatch();
  return {
    isSaver: () => saver,
    hasUnsavedOwnChanges: () => derive().own,
    hasUnsavedChanges: () => derive().missing,
    hasUnsavedEdits: () => opts.canWrite && !contains(checkpoint.durable, checkpoint.edits),
    // Another client can be the one that saves; then this one only sees that nobody has confirmed it.
    isStuck: () => !!checkpoint.lastFailure || [...checkpoint.flights].some(({startedAt}) => Date.now() - startedAt >= ANSWER_EXPECTED_MS)
      || (!saver && Date.now() - checkpoint.editedAt >= debounceMs + ANSWER_EXPECTED_MS),
    unsavedEdits() {
      const {durable, edits} = checkpoint;
      if (contains(durable, edits)) return null;
      const from = (client: number) => durable.sv.get(client) ?? 0;
      return {
        since: new Map([...edits.sv].filter(([client, clock]) => clock > from(client)).map(([client]) => [client, from(client)])),
        deleted: [...edits.ds.clients].flatMap(([client, ranges]) => uncovered(durable.ds.clients.get(client) ?? [], ranges).map(({clock, len}): [number, number, number] => [client, clock, len])),
      };
    },
    suspendConflict(error) { checkpoint.conflict = error; checkpoint.lastFailure = error; cancel(); refreshStatus(); },
    observeServerSnapshot(update) {
      if (disposed || !opts.canWrite) return;
      checkpoint.current = Y.snapshot(doc);
      const observed = summary(update);
      checkpoint.mergeable = observed.sv.size > 0;
      checkpoint.confirmationLimits.clear();
      for (const [client, clock] of checkpoint.current.sv) {
        if ((observed.sv.get(client) ?? 0) < clock) checkpoint.confirmationLimits.set(client, {ceiling: observed.sv.get(client) ?? 0, held: clock});
      }
      if (!checkpoint.lastOutgoing || !Y.equalSnapshots(checkpoint.lastOutgoing, observed)) {
        checkpoint.repairTarget = union(checkpoint.repairTarget, checkpoint.current);
        for (const flight of checkpoint.flights) flight.observation = observed;
      }
      // An accepted later full observation can settle earlier uncertainty even
      // when its bytes equal our capture. The component filters stale echoes.
      for (const flight of checkpoint.flights) if (flight.observation) flight.observation = observed;
      checkpoint.ages.push({change: checkpoint.current, at: Date.now()});
      acknowledge(observed);
      if (!state.missing) cancel();
      else schedule();
      refreshStatus();
    },
    async flush() {
      if (disposed || !opts.canWrite) return;
      const until = Date.now() + SAVE_FLUSH_TIMEOUT_MS;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (disposed || Date.now() >= until) return;
        if (checkpoint.flights.size) {
          if (!await waitForSave(Promise.all([...checkpoint.flights].map(flight => flight.promise)), until)) return;
          if (disposed) return;
        }
        if (checkpoint.conflict) throw checkpoint.conflict;
        if (checkpoint.retryExhausted) throw checkpoint.lastFailure;
        if (checkpoint.trashed) throw new PageTrashedError();
        const work = dispatch({bypassCooldown: true});
        if (!work || !await waitForSave(work, until)) return;
        if (checkpoint.lastFailure) throw checkpoint.lastFailure;
      }
    },
    resume() { probeTrash(); },
    leave() {
      if (disposed || !mayWrite() || contains(checkpoint.durable, checkpoint.edits)) return;
      // A new page has no history there yet, and is small: save all of it.
      if (!opts.sendMissing || !checkpoint.mergeable) void dispatch({bypassCooldown: true});
      else opts.sendMissing(toBase64(Y.encodeStateAsUpdate(doc, Y.encodeStateVector(checkpoint.durable.sv))));
    },
    releaseInitialEdits() {
      if (disposed || !opts.canWrite || !checkpoint.initialEditsHeld) return;
      checkpoint.initialEditsHeld = false;
      schedule();
    },
    async settled() {
      await Promise.resolve(); // the last save can start a moment after `disconnect`
      while (checkpoint.flights.size) await Promise.all([...checkpoint.flights].map(({promise}) => promise));
    },
    disconnect() {
      if (disposed) return;
      state = derive();
      disposed = true;
      if (trashTimer) clearTimeout(trashTimer);
      trashTimer = null;
      doc.off('update', onDocUpdate);
      awareness?.off('change', onAwareness);
      checkpoint.listeners.delete(onEvidence);
      checkpoint.resumeAt = deadline || undefined;
      cancel();
      const flush = () => { void dispatch({teardown: true, bypassCooldown: true}); };
      if (checkpoint.trashed) flush();
      else if ([...checkpoint.flights].some(flight => contains(flight.capture, checkpoint.current))) {
        // Effect re-bind is synchronous. Coalesce its unchanged capture, but a
        // real departure retries now: the outstanding request can still fail.
        queueMicrotask(() => { if (checkpoint.listeners.size === 0) flush(); });
      } else flush();
    },
  };
}
