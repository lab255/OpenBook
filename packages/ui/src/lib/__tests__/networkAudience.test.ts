import {expect, it} from 'vitest';
import type {AccessSummary, DataClient} from '@book.dev/sdk';
import {isThisComputersLibrary, networkAudience, opensNothing} from '../networkAudience';

const page = (visibility: 'public' | 'authenticated', rows: number, trashed = false) =>
  ({page: {id: 'p', name: 'p', trashed}, visibility, listed: true, rows});
const audience = (over: Partial<AccessSummary>) => networkAudience({
  ownerSubject: 'iss#owner', guestAccess: 'read', defaultVisibility: 'members', closedPages: 3,
  openPages: [page('public', 2), page('public', 5), page('public', 9, true), page('authenticated', 7)], ...over,
} as AccessSummary);

it('counts the pages, and their rows, that anyone with the link can open', () => {
  expect(audience({})).toMatchObject({every: false, pages: 2, rows: 7});
  // A page that is shared with those under it opens them as well.
  expect(audience({openPages: [{...page('public', 2), pages: 4}, page('public', 5)]})).toMatchObject({pages: 6, rows: 7});
  expect(audience({defaultVisibility: 'public'})).toMatchObject({every: true, except: 3});
});

it('opens nothing without an owner, without visitors or without such a page', () => {
  expect(opensNothing(audience({}))).toBe(false);
  expect(opensNothing(audience({defaultVisibility: 'public', openPages: []}))).toBe(false);
  for (const over of [{ownerSubject: null}, {guestAccess: 'off' as const}]) {
    expect(opensNothing(audience({...over, defaultVisibility: 'public'}))).toBe(true);
  }
  expect(opensNothing(audience({openPages: [page('authenticated', 7), page('public', 9, true)]}))).toBe(true);
});

it('knows this computer’s library from any that was opened by address', () => {
  const at = (connectionBaseUrl?: string) => isThisComputersLibrary({connectionBaseUrl} as DataClient);
  expect([at(), at('http://127.0.0.1:4319'), at('http://192.168.1.50:4319'), at('https://books.example')]).toEqual([true, false, false, false]);
});
