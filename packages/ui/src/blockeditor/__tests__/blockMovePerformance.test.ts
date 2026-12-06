import {expect, test} from 'vitest';
import {createSeededDoc, docToJSON, findBlock, moveBlock, type NewBlock} from '../model';
const shape: NewBlock[] = Array.from({length: 500}, (_, i) => ({id: `t${i}`, type: 'togglelist', children: Array.from({length: 9}, (_, j) => ({id: `p${i}-${j}`, type: 'paragraph', text: 'text'}))}));
test('Q4 nested 5000-block operations stay within three times the main measurement', () => {
  const medians: number[] = [];
  for (const op of [doc => findBlock(doc, 'p499-8'), doc => docToJSON(doc), doc => moveBlock(doc, 'p499-8', null, 0)] as Array<(doc: ReturnType<typeof createSeededDoc>) => unknown>) {
    const samples: number[] = [];
    for (let i = 0; i < 12; i++) {
      const doc = createSeededDoc(shape);
      const start = performance.now(); op(doc); samples.push(performance.now() - start);
      doc.destroy();
    }
    medians.push(samples.sort((a, b) => a - b)[6]);
  }
  console.info('5000 blocks: find / JSON / move medians ms', medians);
  // Main medians on this exact shape, rounded up to 0.1 ms: 0.9 / 1.3 / 1.7 ms.
  for (const [i, bound] of [0.9 * 3, 1.3 * 3, 1.7 * 3].entries()) expect(medians[i]).toBeLessThan(bound);
});
