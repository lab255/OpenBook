import * as Y from 'yjs';
import {resolvedBlocks, setIdentityRepairWritable} from '../model';
import {expect} from 'vitest';
import {replicaSchedules, type ReplicaSchedule} from '@book.dev/verify/replicas';
import {decodeSnapshot, docToJSON, encodeSnapshot, type BlockDocSnapshot, type BlockJSON} from '../model';

export function assertSame(actual: unknown, expected: unknown, invariant: string): void {
  expect(actual, invariant).toEqual(expected);
}

/** Exercise the production decoder, but independently require its binary identity.
 * Corrupt bytes must throw here even when decodeSnapshot's JSON fallback succeeds. */
export function binaryReload(snapshot: BlockDocSnapshot): Y.Doc {
  const bytes = Uint8Array.from(atob(snapshot.update), character => character.charCodeAt(0));
  const direct = new Y.Doc();
  try {
    Y.applyUpdate(direct, bytes);
    const decoded = decodeSnapshot(snapshot);
    try {
      assertSame([...Y.encodeStateVector(decoded)], [...Y.encodeStateVector(direct)], 'C2 binary identity (no JSON fallback)');
      assertSame(docToJSON(decoded), docToJSON(direct), 'C2 binary projection');
      return decoded;
    } catch (error) {
      decoded.destroy();
      throw error;
    }
  } finally {
    direct.destroy();
  }
}

export function duplicateIds(blocks: BlockJSON[]): Record<string, number> {
  const counts = new Map<string, number>();
  const walk = (list: BlockJSON[]): void => {
    for (const block of list) {
      counts.set(block.id, (counts.get(block.id) ?? 0) + 1);
      walk(block.children ?? []);
    }
  };
  walk(blocks);
  return Object.fromEntries([...counts].filter(([, count]) => count > 1).sort(([a], [b]) => a.localeCompare(b)));
}

export function assertStructure(blocks: BlockJSON[], expectedDuplicates: Record<string, number> = {}): void {
  assertSame(duplicateIds(blocks), expectedDuplicates, 'C1 duplicate ids');
  const ids = new Set<string>();
  const walk = (list: BlockJSON[], parent?: string): void => {
    for (const block of list) {
      if (!expectedDuplicates[block.id]) expect(ids.has(block.id), `C1 duplicate id ${block.id}`).toBe(false);
      ids.add(block.id);
      if (block.type === 'column') expect(parent, 'C1 orphan column').toBe('columns');
      if (block.type === 'row') expect(parent, 'C1 orphan row').toBe('table');
      if (block.type === 'cell') expect(parent, 'C1 orphan cell').toBe('row');
      if (block.type === 'columns') expect(block.children?.every(child => child.type === 'column'), 'C1 column shape').toBe(true);
      if (block.type === 'table') expect(block.children?.every(child => child.type === 'row'), 'C1 table shape').toBe(true);
      if (block.type === 'row') expect(block.children?.every(child => child.type === 'cell'), 'C1 row shape').toBe(true);
      walk(block.children ?? [], block.type);
    }
  };
  walk(blocks);
}

// Millions of successful primitive checks in the move corpus. Construct
// the matcher and its diagnostics only on a mismatch.
function checkValue(actual: unknown, expected: unknown, message?: string): void {
  if (!Object.is(actual, expected)) expect(actual, message).toBe(expected);
}

/** A projection may resolve a move identity, but must retain every raw live ID. */
export function assertNoHiddenLiveIds(doc: Y.Doc): void {
  const visible = new Map<string, BlockJSON>();
  const visitJSON = (blocks: BlockJSON[]): void => { for (const b of blocks) { visible.set(b.id, b); visitJSON(b.children ?? []); } };
  visitJSON(docToJSON(doc));
  const rawIds = new Set<string>();
  const view = resolvedBlocks(doc);
  const visitRaw = (list: Y.Array<unknown>): void => {
    for (const b of list) if (b instanceof Y.Map) {
      const id = String(b.get('id'));
      if (!visible.has(id)) throw new Error(`live family ${id} has no original-ID holder`);
      checkValue(view.id(view.node(id)!), id, 'original lookup addresses its canonical holder');
      const projected = visible.get(view.id(b));
      if (!projected) throw new Error(`live raw block ${id} disappeared`);
      // TBL-8 deterministic concurrent creation (including legacy IDs) is one logical cell.
      // No ordinary block or moved cell is exempt from content preservation.
      const equivalentCreation = b.get('_c') !== false && (b.get('_c') === true || /.+:(?:split|row|col):.+:.+/.test(String(b.get('id')))) && b.get('type') === 'cell' && list.toArray().some(other =>
        other !== b && other instanceof Y.Map && other.get('_c') !== false && other.get('type') === 'cell' && other.get('id') === b.get('id') && (other.get('props') as Y.Map<unknown> | undefined)?.get('col') === (b.get('props') as Y.Map<unknown> | undefined)?.get('col'));
      if (rawIds.has(view.id(b))) expect(equivalentCreation, 'only deliberate constituent creation can share a projected ID').toBe(true);
      rawIds.add(view.id(b));
      if (!equivalentCreation) {
        checkValue(projected.type, b.get('type'));
        const text = b.get('text');
        if (text instanceof Y.Text) checkValue(projected.text?.map(run => run.t).join('') ?? '', text.toString());
      }
      const children = b.get('children'); if (children instanceof Y.Array) visitRaw(children);
    }
  };
  visitRaw(doc.getArray('blocks'));
}

export function schedules<Op>(operations: readonly (readonly Op[])[]): ReplicaSchedule<Op>[] {
  const result = replicaSchedules({replicas: operations.length, operations, maxSteps: operations.flat().length * operations.length});
  expect(result.complete).toBe(true);
  expect(result.schedules.every(schedule => schedule.finished), 'all local operations and deliveries exhausted').toBe(true);
  return result.schedules;
}

/** Capture the actual emitted incremental updates, including nested repairs.
 * Each delivery applies each emitted update separately so observers see every
 * transaction, including repairs. Update groups can overtake, but updates
 * within one local operation remain in emission order. Reloads fork persisted bytes only. */
interface ReplayOptions<Op> {
  schedule: ReplicaSchedule<Op>;
  create: (replica: number) => Y.Doc;
  replicas: number;
  local: (doc: Y.Doc, op: Op, replica: number) => void;
  prepare?: (docs: Y.Doc[]) => void;
  faults?: {dropDelivery?: {from: number; to: number; index: number}; staleReload?: boolean};
  afterStep?: (docs: Y.Doc[]) => void;
  checkRawLiveIds?: boolean;
  check?: (docs: Y.Doc[]) => void;
  onIdentityRepair?: () => void;
}
export function replay<Op>(options: ReplayOptions<Op>): void {
  const steps = replaySteps(options); while (!steps.next().done) { /* Synchronous read-only schedule. */ }
}
export async function replayWithRepair<Op>(options: ReplayOptions<Op>): Promise<void> {
  const steps = replaySteps({...options, prepare: docs => { docs.forEach(doc => setIdentityRepairWritable(doc, true)); options.prepare?.(docs); }});
  while (!steps.next().done) {
    await Promise.resolve(); await Promise.resolve();
  }
}
function* replaySteps<Op>(options: ReplayOptions<Op>): Generator<void> {
  const docs = Array.from({length: options.replicas}, (_, r) => options.create(r));
  const repairs: Uint8Array[] = [];
  docs.forEach(doc => doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin === 'block-identity') { repairs.push(update); options.onIdentityRepair?.(); }
  }));
  options.prepare?.(docs);
  const initialSnapshots = docs.map(encodeSnapshot);
  const messages = new Map<string, Uint8Array[]>();
  const reload = (): void => {
    for (const [replica, doc] of docs.entries()) {
      const persisted = options.faults?.staleReload ? initialSnapshots[replica] : encodeSnapshot(doc);
      const fresh = binaryReload(persisted);
      try { assertSame(docToJSON(fresh), docToJSON(doc), 'C2 binary reload'); if (options.checkRawLiveIds) assertNoHiddenLiveIds(fresh); }
      finally { fresh.destroy(); }
    }
  };
  try {
    if (options.schedule.reloadPoints.includes(0)) reload();
    for (const [index, step] of options.schedule.steps.entries()) {
      if (step.kind === 'local') {
        const doc = docs[step.replica];
        const updates: Uint8Array[] = [];
        const capture = (update: Uint8Array): void => { updates.push(update); };
        doc.on('update', capture);
        try { options.local(doc, step.op, step.replica); }
        finally { doc.off('update', capture); }
        messages.set(`${step.replica}/${step.index}`, updates);
      } else {
        const drop = options.faults?.dropDelivery;
        if (drop && step.from === drop.from && step.to === drop.to && step.index === drop.index) continue;
        for (const update of messages.get(`${step.from}/${step.index}`)!) {
          Y.applyUpdate(docs[step.to], update, 'net');
        }
      }
      yield;
      if (options.checkRawLiveIds) docs.forEach(assertNoHiddenLiveIds);
      options.afterStep?.(docs);
      if (options.schedule.reloadPoints.includes(index + 1)) reload();
    }
    // Original operation/delivery schedules are unchanged. Drain only newly
    // emitted identity-repair messages; never replay a dropped user message.
    docs.forEach(docToJSON);
    yield;
    let repairsDelivered = 0;
    while (repairs.length) {
      if (++repairsDelivered > 1000) throw new Error('identity repair did not quiesce');
      const update = repairs.shift()!;
      docs.forEach(doc => Y.applyUpdate(doc, update, 'net'));
      docs.forEach(docToJSON);
      yield;
    }
    for (const doc of docs) assertSame(docToJSON(doc), docToJSON(docs[0]), 'C1 final convergence');
    options.check?.(docs);
  } catch (error) {
    throw new Error(`Schedule ${JSON.stringify(options.schedule.steps)}\n${String(error)}`);
  } finally {
    docs.forEach(doc => doc.destroy());
  }
}
