import * as Y from 'yjs';
import {expect, test} from 'vitest';
import {CanvasHistory} from './history';
import {readCanvas} from './schema';
import {assertSame} from '../__tests__/replicaHarness';
import {geometry, props, seed, runCanvasSchedules} from './generatedHarness';

test('C7 generated schedules (120 default / 3390 CI), ascending client ids', () => runCanvasSchedules({clientIds: [10, 20], actions: ['append', 'erase']}), 60_000);

test('C7 geometry and undo identity mutation probes', () => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, seed());
  try {
    const shape = (props(doc).get('shapes') as Y.Map<Y.Map<unknown>>).get('s')!;
    shape.delete('x');
    expect(() => geometry(doc)).toThrow(/C7/);
    shape.set('x', Infinity);
    expect(() => geometry(doc)).toThrow(/C7/);
    shape.set('x', 0);
    const history = new CanvasHistory(doc);
    try {
      history.commitCanvasCommand('Move', [{blockId: 'canvas', shapeId: 's', values: {x: 17}}]);
      const before = readCanvas(props(doc));
      history.undo();
      // Fault: omit redo. The identity assertion must fail on the real scene.
      expect(() => assertSame(readCanvas(props(doc)), before, 'C7 undo/redo identity')).toThrow('C7 undo/redo');
      history.redo();
      assertSame(readCanvas(props(doc)), before, 'C7 undo/redo identity');
    } finally {
      history.destroy();
    }
  } finally { doc.destroy(); }
});

test('C7 pipeline mutation: skipping a local operation fails non-vacuity', () => {
  expect(() => runCanvasSchedules({clientIds: [10, 20], actions: ['append'], fault: 'skip-local'})).toThrow(/C7 non-vacuous append/);
});
