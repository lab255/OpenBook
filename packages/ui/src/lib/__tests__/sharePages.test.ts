import {expect, it} from 'vitest';
import type {PageSharing, SharingUnder} from '@book.dev/sdk';
import {effectiveScope, includedPages} from '../sharePages';

it('says who can really open a page', () => {
  const above = {visibility: 'authenticated' as const, page: null};
  expect(effectiveScope('members', {above}, 'public')).toBe('members');
  expect(effectiveScope('inherit', {}, 'public')).toBe('public');
  expect(effectiveScope('inherit', {}, null)).toBeNull();
  expect(effectiveScope('inherit', {above}, 'members')).toBe('authenticated');
  // Kept separate: the library's default, but never wider than what is above.
  expect(effectiveScope('inherit', {above, ownAccess: true}, 'members')).toBe('members');
  expect(effectiveScope('inherit', {above, ownAccess: true}, 'public')).toBe('authenticated');
  expect(effectiveScope('inherit', {above, ownAccess: true}, null)).toBeNull();
});

it('lists what the next share takes in', () => {
  const under = (over: Partial<SharingUnder>): SharingUnder => ({pages: 0, rows: 0, names: [], leftOut: [], allowed: true, ...over});
  const page = (id: string) => ({id, name: id, row: false});
  const sharing: PageSharing = {
    people: under({pages: 2, names: [page('a'), page('b')]}),
    visibility: under({pages: 1, names: [page('a')], leftOut: [{...page('b'), why: 'own', under: 0}]}),
    above: [], moreAbove: 0,
  };
  // A person added here reaches `b` as well. The page's general setting doesn't.
  expect(includedPages(sharing, 'inherit')).toMatchObject({pages: 2, names: [{id: 'a'}, {id: 'b', ownSetting: true}], leftOut: []});
  expect(includedPages(sharing, 'inherit').names[0]).not.toHaveProperty('ownSetting');
  expect(includedPages(sharing, 'public')).toMatchObject({pages: 1, names: [{id: 'a'}], leftOut: [{id: 'b'}]});
});
