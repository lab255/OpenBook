import * as Y from 'yjs';
import {expect, test} from 'vitest';
import {CanvasHistory} from './history';
import {appendPoints, eraseShape} from './commands';
import {readCanvas, projectCanvas} from './schema';
import {registerPropsProjection} from '../model';
import {geometry, props, seed} from './generatedHarness';
import {replay, schedules} from '../__tests__/replicaHarness';

type Op = 'erase' | 'edit' | 'append' | 'undo';
test('C7 variable pressure, acknowledged move, undo on both peers: 24 default / 2520 CI schedules', () => {
  const large = (globalThis as {process?: {env: Record<string, string | undefined>}}).process?.env.OPENBOOK_VERIFY_LARGE === '1';
  const unregister = registerPropsProjection('canvas', projectCanvas);
  let count = 0;
  const undone = [0, 0];
  try {
    for (const ids of [[10, 20], [20, 10]]) for (const first of ['erase', 'append'] as const) {
      const program: Op[][] = large ? [[first, 'undo'], ['edit', 'undo']] : [[first], ['edit']];
      for (const schedule of schedules(program)) {
        const histories = new Map<Y.Doc, CanvasHistory>();
        const errors: unknown[] = [];
        try {
          replay({schedule: {...schedule, reloadPoints: [schedule.steps.length]}, replicas: 2,
            create: replica => {
              const doc = new Y.Doc();
              doc.clientID = ids[replica];
              Y.applyUpdate(doc, seed('variable'), 'net');
              histories.set(doc, new CanvasHistory(doc));
              doc.on('afterTransaction', () => {
                try { geometry(doc); }
                catch (error) { errors.push(error); }
              });
              return doc;
            },
            prepare: docs => {
              const move = histories.get(docs[0])!.commitCanvasCommand('Acknowledged move', [{blockId: 'canvas', shapeId: 's', values: {x: 20, startX: 0.2}}]);
              expect(move.appliedKeys).toHaveLength(2);
              Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]), 'net');
              for (const doc of docs) expect(readCanvas(props(doc)).shapes.find(shape => shape.id === 's')!.scalars.x).toBe(20);
            },
            local: (doc, op, replica) => {
              const history = histories.get(doc)!;
              const before = readCanvas(props(doc));
              const exists = before.shapes.some(shape => shape.id === 's');
              if (op === 'undo') {
                const available = history.availability.undo !== null;
                const result = history.undo();
                if (!available) expect(result.reason).toBe('no-op');
                if (result.reason === 'applied') {
                  expect(result.appliedKeys.length).toBeGreaterThan(0);
                  if (JSON.stringify(readCanvas(props(doc))) !== JSON.stringify(before)) undone[replica]++;
                }
              } else {
                if (op === 'erase') eraseShape(history, 'canvas', 's');
                if (op === 'append') appendPoints(history, 'canvas', 's', {pointArity: 3, points: [5, 6, 153]});
                if (op === 'edit') history.commitCanvasCommand('Conflicting move', [{blockId: 'canvas', shapeId: 's', values: {x: 55, startX: 0.9}}]);
                if (exists) expect(readCanvas(props(doc)), `C7 non-vacuous ${op}`).not.toEqual(before);
              }
            },
            check: docs => docs.forEach(geometry),
          });
          expect(errors, 'C7 every transaction geometry').toEqual([]);
        } finally {
          histories.forEach(history => history.destroy());
        }
        count++;
      }
    }
    expect(count).toBe(large ? 2520 : 24);
    if (large) for (const number of undone) expect(number, 'C7 both peers actually undo scenes').toBeGreaterThan(0);
    console.info(`variable-pressure both-undo: ${count} schedules; scene-changing undos ${undone}`);
  } finally { unregister(); }
}, 60_000);
