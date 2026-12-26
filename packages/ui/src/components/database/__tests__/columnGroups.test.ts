import {describe, expect, it} from 'vitest';
import type {DatabaseProperty, DatabaseSchema} from '@book.dev/sdk';
import {layoutColumns, placeColumn} from '../columnGroups';

const col = (id: string, groupId?: string): DatabaseProperty => ({id, name: id, type: 'text', groupId});
const groups = [{id: 'g', name: 'G', hidden: true}, {id: 'h', name: 'H'}];
const summary = (columns: DatabaseProperty[], folded: string[] = []) => {
  const {tracks, bands} = layoutColumns(columns, groups, new Set(folded));
  return {tracks: tracks.map((t) => t.key), bands: bands.map((b) => [b.group?.name ?? '-', b.span, b.foldedCount, b.lastId])};
};
// g's columns are apart, and one column names a group that no longer exists.
const scattered = [col('a', 'g'), col('b', 'g'), col('c'), col('d', 'g'), col('e', 'gone')];

describe('layoutColumns', () => {
  it('names each stretch of a group and never moves a column', () => {
    expect(summary(scattered)).toEqual({
      tracks: ['a', 'b', 'c', 'd', 'e'],
      bands: [['G', 2, 0, 'b'], ['-', 1, 0, 'c'], ['G', 1, 0, 'd'], ['-', 1, 0, 'e']],
    });
  });

  it('folds every stretch of a group into one column', () => {
    expect(summary(scattered, ['g'])).toEqual({
      tracks: ['folded:g', 'c', 'e'],
      bands: [['G', 1, 3, 'b'], ['-', 2, 0, 'e']],
    });
  });

  it('adds no band when no column on show is in a group', () => {
    expect(summary([col('c'), col('e', 'gone')], ['g'])).toEqual({tracks: ['c', 'e'], bands: []});
  });
});

describe('placeColumn', () => {
  const schema = (pinned?: string[]) => ({
    properties: scattered,
    propertyGroups: groups,
    views: [{id: 'v', visiblePropertyIds: pinned}, {id: 'other', visiblePropertyIds: ['c', 'a']}],
  }) as unknown as DatabaseSchema;
  const result = (next: DatabaseSchema) => ({
    order: next.properties.map((p) => p.id).join(''),
    pinned: next.views.map((v) => v.visiblePropertyIds?.join('')),
    group: next.properties.find((p) => p.id === 'c')?.groupId,
  });

  it('moves a column into a group in one edit', () => {
    expect(result(placeColumn(schema(), 'v', 'c', {id: 'b', side: 'before', groupId: 'g'})))
      .toEqual({order: 'acbde', pinned: [undefined, 'ca'], group: 'g'});
  });

  it('moves only the view\'s own order when it has one', () => {
    expect(result(placeColumn(schema(['d', 'c', 'a']), 'v', 'c', {id: 'a', side: 'after', groupId: 'g'})))
      .toEqual({order: 'abcde', pinned: ['dac', 'ca'], group: 'g'});
  });

  it('leaves a group without moving when dropped after itself', () => {
    const next = placeColumn(schema(), 'v', 'd', {id: 'd', side: 'after'});
    expect(next.properties.map((p) => p.id).join('')).toBe('abcde');
    expect(next.properties[3].groupId).toBeUndefined();
  });

  it.each([
    ['onto a column whose group is gone', groups, 'a', {id: 'e', groupId: 'gone'}, 'g'],
    ['when its own group is gone', groups, 'e', {id: 'c'}, 'gone'],
    ['when the list of groups is missing', undefined, 'a', {id: 'c'}, 'g'],
    ['onto a grouped column when the list is missing', undefined, 'c', {id: 'a', groupId: 'g'}, undefined],
  ])('keeps the group a column names %s', (_, propertyGroups, id, target, groupId) => {
    const next = placeColumn({...schema(), propertyGroups}, 'v', id, {side: 'before', ...target});
    expect(next.properties.map((p) => p.id).join('')).not.toBe('abcde');
    expect(next.properties.find((p) => p.id === id)?.groupId).toBe(groupId);
  });
});
