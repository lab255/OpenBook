import * as Y from 'yjs';
import {expect} from 'vitest';
import {findBlock, rootBlocks, encodeSnapshot, registerPropsProjection} from '../model';
import {CanvasHistory} from './history';
import {createCanvasProps, createShape, readCanvas, projectCanvas} from './schema';
import {appendPoints, eraseShape} from './commands';
import {assertSame, binaryReload, replay, schedules} from '../__tests__/replicaHarness';

export const props = (doc: Y.Doc): Y.Map<unknown> => findBlock(doc, 'canvas')!.block.get('props') as Y.Map<unknown>;
export function geometry(doc: Y.Doc): void {
  const scene = readCanvas(props(doc));
  if (scene.diagnostics.length) throw new Error(`C7 complete finite geometry: ${scene.diagnostics.join('; ')}`);
  for (const shape of (props(doc).get('shapes') as Y.Map<Y.Map<unknown>>).values()) {
    for (const key of ['x', 'y', 'w', 'h', 'basisW', 'basisH', 'startX', 'startY', 'endX', 'endY']) {
      if (!Number.isFinite(shape.get(key))) throw new Error(`C7 non-finite ${key}`);
    }
    for (const key of ['w', 'h']) if (Number(shape.get(key)) < 0) throw new Error(`C7 negative ${key}`);
    for (const key of ['basisW', 'basisH']) if (Number(shape.get(key)) <= 0) throw new Error(`C7 non-positive ${key}`);
    if (!(shape.get('points') as Y.Array<number>).toArray().every(Number.isFinite)) throw new Error('C7 points');
  }
}
export function seed(pressureMode: 'constant' | 'variable' = 'constant'): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = 1;
  const block = new Y.Map<unknown>();
  block.set('id', 'canvas');
  block.set('type', 'canvas');
  const canvas = createCanvasProps();
  block.set('props', canvas);
  rootBlocks(doc).push([block]);
  const shapes = canvas.get('shapes') as Y.Map<unknown>;
  shapes.set('s', createShape({id: 's', kind: 'stroke', pressureMode, ...(pressureMode === 'variable' ? {pointArity: 3, points: [1, 2, 51, 3, 4, 204]} : {})}));
  shapes.set('t', createShape({id: 't', ord: 'z'}));
  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return bytes;
}
const alphabet = ['append', 'erase', 'reorder', 'edit'] as const;
type Op = typeof alphabet[number] | 'undo' | 'redo';
function local(history: CanvasHistory, op: Op): void {
  switch (op) {
  case 'append':
    appendPoints(history, 'canvas', 's', {pointArity: 2, points: [2, 3]});
    break;
  case 'erase':
    eraseShape(history, 'canvas', 's');
    break;
  case 'reorder':
    history.commitCanvasCommand('Reorder', [{blockId: 'canvas', shapeId: 's', values: {ord: 'zz'}}]);
    break;
  case 'edit':
    history.commitCanvasCommand('Edit', [{blockId: 'canvas', shapeId: 's', values: {x: 17, w: 3}}]);
    break;
  case 'undo':
    history.undo();
    break;
  case 'redo':
    history.redo();
    break;
  }
}

export function runCanvasSchedules(options: {clientIds: number[]; actions: readonly typeof alphabet[number][]; fault?: 'skip-local'}): void {
  const {clientIds: ids, actions} = options;
  const started = performance.now();
  const unregister = registerPropsProjection('canvas', projectCanvas);
  const bytes = seed();
  let count = 0;
  try {
    const large = (globalThis as {process?: {env: Record<string, string | undefined>}}).process?.env.OPENBOOK_VERIFY_LARGE === '1';
    const programs: Op[][][] = [];
    for (const a of actions) {
      programs.push([[a, 'undo', 'redo'], []]);
      for (const b of large ? alphabet : ['edit'] as const) programs.push([large ? [a, 'undo', 'redo'] : [a, 'undo'], [b]]);
    }
    for (const program of programs) {
      // One peer mutates and undoes; the other mutates. Includes out-of-order
      // delivery of undo before the mutation it depends upon.
      for (const schedule of schedules<Op>(program)) {
        const histories = new Map<Y.Doc, CanvasHistory>();
        const observerErrors: unknown[] = [];
        try {
          replay({schedule: {...schedule, reloadPoints: [schedule.steps.length]}, replicas: 2, create: r => {
            const doc = new Y.Doc();
            doc.clientID = ids[r];
            Y.applyUpdate(doc, bytes, 'net');
            histories.set(doc, new CanvasHistory(doc));
            doc.on('afterTransaction', () => {
              try {
                geometry(doc);
              } catch (error) {
                observerErrors.push(error);
              }
            });
            return doc;
          }, local: (doc, op) => {
            const before = readCanvas(props(doc));
            const target = before.shapes.find(shape => shape.id === 's');
            const mustChange = target && (op === 'append' || op === 'erase'
              || (op === 'edit' && (target.scalars.x !== 17 || target.scalars.w !== 3))
              || (op === 'reorder' && target.scalars.ord !== 'zz'));
            if (options.fault !== 'skip-local') local(histories.get(doc)!, op);
            if (mustChange) expect(readCanvas(props(doc)), `C7 non-vacuous ${op}`).not.toEqual(before);
          },
          check: docs => {
            for (const doc of docs) {
              geometry(doc);
              const before = readCanvas(props(doc));
              const history = histories.get(doc)!;
              // Quiescent undo/redo identity; remote edits BETWEEN these two
              // calls are deliberately outside this identity claim.
              if (history.availability.undo !== null) {
                const undone = history.undo();
                const redone = history.redo();
                if (undone.reason === 'applied') expect(redone.appliedKeys.length, 'C7 redo actually applied').toBeGreaterThan(0);
              }
              assertSame(readCanvas(props(doc)), before, 'C7 undo/redo identity');
              const fresh = binaryReload(encodeSnapshot(doc));
              try {
                geometry(fresh);
                assertSame(readCanvas(props(fresh)), readCanvas(props(doc)), 'C7 reload');
              } finally { fresh.destroy(); }
            }
          }});
          expect(observerErrors, 'C7 every transaction').toEqual([]);
        } finally { histories.forEach(history => history.destroy()); }
        count++;
      }
    }
    expect(count).toBe(large ? 3390 : 120);
    console.info(`C7: ${count} schedules, ${Math.round(performance.now() - started)}ms`);
  } finally { unregister(); }
}
