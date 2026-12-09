import type {Model, Transition} from '../explore';

const WriterPhase = {Idle: 0, Frozen: 1, Written: 2, Done: 3} as const;
const ShutdownPhase = {Running: 0, Flushing: 1, Exited: 2} as const;
const MaintenancePhase = {Pending: 0, Done: 1} as const;
// shutdown.exit models process memory disappearing after server.ts's best-effort
// flushAll(), not a call to the unused-in-production persister.close().

interface State {
  revision: number;
  generation: number;
  capturedGeneration: number;
  ingestedObligations: number;
  memory: number;
  durable: number;
  captured: number | null;
  dirty: boolean;
  ingested: number;
  frozen: number;
  writers: number[];
  maintenance: number;
  deleted: boolean;
  queued: boolean;
  shutdown: number;
  shutdownAttempted: boolean;
}
export type PersistFault = 'none' | 'dropDirty' | 'bypassFence' | 'forgetUnfreezes' | 'resurrect' | 'blockShutdownOnFailure' | 'lastWriterWins';
/** One page, two op IDs, two serialized snapshot writers (a stale empty merge and an empty restore), one delete, one best-effort shutdown and one eviction/TTL request. Checkpoint
 * failures may repeat; the finite graph includes retries. Pending capture is an
 * owner of ingested ops while dirty is optimistically cleared in production.
 * Delete and the restore finalizer intentionally retire obligations: overwrite
 * is generation replacement, not set monotonicity. */
export function collabPersister({fault = 'none'}: {fault?: PersistFault} = {}): Model<State> {
  return {
    name: `C3/C4(two ops, two fences, fault=${fault})`,
    init: () => [{
      revision: 1, generation: 0, capturedGeneration: 0,
      ingestedObligations: 0,
      memory: 0,
      durable: 0,
      captured: null,
      dirty: false,
      ingested: 0,
      frozen: 0,
      writers: [WriterPhase.Idle, WriterPhase.Idle],
      maintenance: MaintenancePhase.Pending,
      deleted: false,
      queued: false,
      shutdown: ShutdownPhase.Running,
      shutdownAttempted: false,
    }],
    next(s) {
      const out: Transition<State>[] = [];
      const step = (action: string, patch: Partial<State>) => out.push({action, state: {...s, ...patch}});
      for (let i = 0; i < 2; i++) {
        const op = 1 << i;
        if (s.shutdown === ShutdownPhase.Running && !s.deleted && !(s.ingested & op)) {
          step(`ingest.${i}`, {
            ingestedObligations: s.ingestedObligations | op,
            memory: s.memory | s.durable | op,
            ingested: s.ingested | op,
            dirty: true,
          });
        }
      }
      if (s.dirty && !s.frozen && !s.queued && s.shutdown === ShutdownPhase.Running) step('debounce.fire', {queued: true});
      if (s.queued && s.captured === null && s.dirty && (!s.frozen || fault === 'bypassFence') && s.shutdown < ShutdownPhase.Exited && (s.shutdown === ShutdownPhase.Running || !s.shutdownAttempted))
        step('checkpoint.begin', {captured: s.memory, capturedGeneration: s.generation, dirty: false, queued: false, shutdownAttempted: s.shutdown !== ShutdownPhase.Running});
      if (s.captured !== null) {
        const next = (s.deleted && fault !== 'resurrect') || s.capturedGeneration !== s.generation ? s.durable : fault === 'lastWriterWins' ? s.captured : s.durable | s.captured;
        step('checkpoint.commit', {durable: next, revision: s.revision + (next === s.durable ? 0 : 1), captured: null});
        step('checkpoint.fail', {dirty: true, captured: null});
      }
      s.writers.forEach((pc, i) => {
        const writer = (phase: number) => s.writers.map((v, j) => i === j ? phase : v);
        if (s.shutdown === ShutdownPhase.Running && !s.deleted && pc === WriterPhase.Idle && !s.writers.some(v => v === WriterPhase.Frozen || v === WriterPhase.Written))
          step(`writer.${i}.freeze`, {writers: writer(WriterPhase.Frozen), frozen: s.frozen + 1});
        if (pc === WriterPhase.Frozen && s.captured === null) step(`writer.${i}.${i === 0 ? 'snapshot' : 'restore'}`, {writers: writer(WriterPhase.Written), durable: i === 0 && fault !== 'lastWriterWins' ? s.durable : 0, generation: s.generation + (i === 1 ? 1 : 0), revision: s.revision + (i === 1 || (fault === 'lastWriterWins' && s.durable !== 0) ? 1 : 0)});
        if (pc === WriterPhase.Written) {
          step(`writer.${i}.${i === 0 ? 'merge' : 'reseed'}.unfreeze`, {
            writers: writer(WriterPhase.Done),
            frozen: Math.max(0, s.frozen - 1),
            dirty: i === 0 && !s.deleted,
            ...(i === 1 ? {memory: 0, ingestedObligations: 0} : {}),
          });
        }
      });
      if (!s.deleted && s.shutdown === ShutdownPhase.Running && !s.writers.some(v => v === WriterPhase.Frozen || v === WriterPhase.Written))
        step('delete.forget', {deleted: true, ingestedObligations: 0, durable: 0, memory: 0, dirty: false});
      // forget may race a writer; it must not release that writer's freeze.
      if (fault === 'forgetUnfreezes' && s.frozen) step('forget', {frozen: 0});
      if (!s.maintenance && s.captured === null && (!s.dirty || fault === 'dropDirty'))
        step('evict.or.ttl', {maintenance: MaintenancePhase.Done, memory: 0, dirty: false});
      if (s.shutdown === ShutdownPhase.Running && !s.writers.some(v => v === WriterPhase.Frozen || v === WriterPhase.Written)) step('shutdown.flush', {shutdown: ShutdownPhase.Flushing, queued: true});
      if (s.shutdown === ShutdownPhase.Flushing && s.captured === null && (!s.dirty || s.shutdownAttempted) && (fault !== 'blockShutdownOnFailure' || !s.dirty))
        step('shutdown.exit', {shutdown: ShutdownPhase.Exited, memory: 0, dirty: false});
      return out;
    },
    invariants: {
      // The frozen merge finalizer also owns the retained union until it re-dirties.
      C3ingested: s => (s.ingestedObligations & ~(s.durable | ((s.dirty || s.frozen > 0) ? s.memory : 0) | (s.captured ?? 0))) === 0,
      C4freeze: s => !s.writers.some(v => v === WriterPhase.Frozen || v === WriterPhase.Written) || s.frozen > 0,
    },
    transitionInvariants: {
      Rmonotonic: (before, _action, after) => after.revision >= before.revision,
      Rmerge: (before, action, after) => !['writer.0.snapshot', 'checkpoint.commit'].includes(action) || before.deleted || before.generation !== after.generation || (before.durable & ~after.durable) === 0,
      C4lastWrite: (before, action) => action !== 'checkpoint.commit' || !before.writers.some(v => v === WriterPhase.Written),
      C4delete: (before, action, after) => action !== 'checkpoint.commit' || !before.deleted || after.durable === 0,
    },
  };
}
