import {describe, expect, it} from 'vitest';
import {
  defaultView,
  encodeVisiblePropertyIds,
  removeProperty,
  visibleProperties,
  type DatabaseProperty,
} from './database';

const properties: DatabaseProperty[] = [
  {id: 'a', name: 'A', type: 'text'},
  {id: 'b', name: 'B', type: 'text'},
];
const table = defaultView('table', 'Table', properties);

describe('ordinary view columns', () => {
  it.each([
    {saved: undefined, expected: ['a', 'b']},
    {saved: [], expected: ['a', 'b']}, // ambiguous legacy default
    {saved: encodeVisiblePropertyIds([]), expected: []},
    {saved: ['b', 'removed', 'a'], expected: ['b', 'a']},
  ])('reads $saved as $expected', ({saved, expected}) => {
    const columns = visibleProperties(properties, {...table, visiblePropertyIds: saved});
    expect(columns.map((p) => p.id)).toEqual(expected);
  });

  it('keeps other properties hidden when the last chosen property is deleted', () => {
    const views = [{...table, visiblePropertyIds: ['a']}];
    const next = removeProperty({properties, views}, 'a');
    expect(next.views[0].visiblePropertyIds).toEqual(['title']);
    expect(visibleProperties(next.properties, next.views[0])).toEqual([]);
  });
});
