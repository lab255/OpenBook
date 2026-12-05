import type {Model, Transition} from '../explore';

interface State {
  ack: number;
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
  close: number;
  closeAttempt: boolean;
}
export type PersistFault = 'none' | 'dropDirty' | 'bypassFence' | 'forgetUnfreezes' | 'resurrect' | 'retainOnClose';
/** One page, two op IDs, two serialized snapshot writers (a stale empty merge and an empty restore), one delete, one close and one eviction/TTL request. Checkpoint
 * failures may repeat; the finite graph includes retries. Pending capture is an
 * owner of acknowledged ops while dirty is optimistically cleared in production.
 * Delete and the restore finalizer intentionally retire obligations: overwrite
 * is generation replacement, not set monotonicity. */
export function collabPersister({fault = 'none'}: {fault?: PersistFault} = {}): Model<State> {
  return {
    name: `C3/C4(two ops, two fences, fault=${fault})`,
    init: () => [{
      ack: 0,
      memory: 0,
      durable: 0,
      captured: null,
      dirty: false,
      ingested: 0,
      frozen: 0,
      writers: [0, 0],
      maintenance: 0,
      deleted: false,
      queued: false,
      close: 0,
      closeAttempt: false,
    }],
    next(s) {
      const out: Transition<State>[] = [];
      const step = (action: string, patch: Partial<State>) => out.push({action, state: {...s, ...patch}});
      for (let i = 0; i < 2; i++) {
        const op = 1 << i;
        if (!s.close && !s.deleted && !(s.ingested & op)) {
          step(`ingest.${i}`, {
            ack: s.ack | op,
            memory: s.memory | s.durable | op,
            ingested: s.ingested | op,
            dirty: true,
          });
        }
      }
      if (s.dirty && !s.frozen && !s.queued && !s.close) step('debounce.fire', {queued: true});
      if (s.queued && s.captured === null && s.dirty && (!s.frozen || fault === 'bypassFence') && s.close < 2 && (!s.close || !s.closeAttempt))
        step('checkpoint.begin', {captured: s.memory, dirty: false, queued: false, closeAttempt: !!s.close});
      if (s.captured !== null) {
        step('checkpoint.commit', {durable: s.deleted && fault !== 'resurrect' ? s.durable : s.captured, captured: null});
        step('checkpoint.fail', {dirty: true, captured: null});
      }
      s.writers.forEach((pc, i) => {
        const writer = (phase: number) => s.writers.map((v, j) => i === j ? phase : v);
        if (!s.close && !s.deleted && pc === 0 && !s.writers.some(v => v === 1 || v === 2))
          step(`writer.${i}.freeze`, {writers: writer(1), frozen: s.frozen + 1});
        if (pc === 1 && s.captured === null) step(`writer.${i}.${i === 0 ? 'snapshot' : 'restore'}`, {writers: writer(2), durable: 0});
        if (pc === 2) {
          step(`writer.${i}.${i === 0 ? 'merge' : 'reseed'}.unfreeze`, {
            writers: writer(3),
            frozen: Math.max(0, s.frozen - 1),
            dirty: i === 0 && !s.deleted,
            ...(i === 1 ? {memory: 0, ack: 0} : {}),
          });
        }
      });
      if (!s.deleted && !s.close && !s.writers.some(v => v === 1 || v === 2))
        step('delete.forget', {deleted: true, ack: 0, durable: 0, memory: 0, dirty: false});
      // forget may race a writer; it must not release that writer's freeze.
      if (fault === 'forgetUnfreezes' && s.frozen) step('forget', {frozen: 0});
      if (!s.maintenance && s.captured === null && (!s.dirty || fault === 'dropDirty'))
        step('evict.or.ttl', {maintenance: 1, memory: 0, dirty: false});
      if (!s.close && !s.writers.some(v => v === 1 || v === 2)) step('close.begin', {close: 1, queued: true});
      if (s.close === 1 && s.captured === null && (!s.dirty || s.closeAttempt) && (fault !== 'retainOnClose' || !s.dirty))
        step('close.drop', {close: 2, memory: 0, dirty: false});
      return out;
    },
    invariants: {
      // The frozen merge finalizer also owns the retained union until it re-dirties.
      C3: s => (s.ack & ~(s.durable | ((s.dirty || s.frozen > 0) ? s.memory : 0) | (s.captured ?? 0))) === 0,
      C4freeze: s => !s.writers.some(v => v === 1 || v === 2) || s.frozen > 0,
    },
    transitionInvariants: {
      C4lastWrite: (before, action) => action !== 'checkpoint.commit' || !before.writers.some(v => v === 2),
      C4delete: (before, action, after) => action !== 'checkpoint.commit' || !before.deleted || after.durable === 0,
    },
  };
}
