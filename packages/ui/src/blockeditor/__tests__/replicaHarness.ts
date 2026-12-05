import * as Y from 'yjs';
import {expect} from 'vitest';
import {replicaSchedules, type ReplicaSchedule} from '@book.dev/verify/replicas';
import {decodeSnapshot, docToJSON, encodeSnapshot, type BlockJSON} from '../model';

export function assertSame(actual: unknown, expected: unknown, invariant: string): void {
  expect(actual, invariant).toEqual(expected);
}

export function assertStructure(blocks: BlockJSON[]): void {
  const ids = new Set<string>();
  const walk = (list: BlockJSON[], parent?: string): void => {
    for (const block of list) {
      expect(ids.has(block.id), `C1 duplicate id ${block.id}`).toBe(false);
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
export function replay<Op>(options: {
  schedule: ReplicaSchedule<Op>;
  create: (replica: number) => Y.Doc;
  replicas: number;
  local: (doc: Y.Doc, op: Op, replica: number) => void;
  afterStep?: (docs: Y.Doc[]) => void;
  check?: (docs: Y.Doc[]) => void;
}): void {
  const docs = Array.from({length: options.replicas}, (_, r) => options.create(r));
  const messages = new Map<string, Uint8Array[]>();
  const reload = (): void => {
    for (const doc of docs) {
      const fresh = decodeSnapshot(encodeSnapshot(doc));
      try { assertSame(docToJSON(fresh), docToJSON(doc), 'C2 binary reload'); }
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
        for (const update of messages.get(`${step.from}/${step.index}`)!) {
          Y.applyUpdate(docs[step.to], update, 'net');
        }
      }
      options.afterStep?.(docs);
      if (options.schedule.reloadPoints.includes(index + 1)) reload();
    }
    for (const doc of docs) assertSame(docToJSON(doc), docToJSON(docs[0]), 'C1 final convergence');
    options.check?.(docs);
  } catch (error) {
    throw new Error(`Schedule ${JSON.stringify(options.schedule.steps)}\n${String(error)}`);
  } finally {
    docs.forEach(doc => doc.destroy());
  }
}
