import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import type {DataClient, PageMoveAccess, PageMoveOpens} from '@book.dev/sdk';
import MoveAccessDialog from '@/components/MoveAccessDialog';
import {I18nProvider} from '@/providers';
import {DataProvider} from '../../data/DataProvider';
import {NavigationProvider, useNavigation, type NavigationContextValue} from '../NavigationProvider';

afterEach(cleanup);
let nav: NavigationContextValue;
function Probe() {nav = useNavigation(); return null;}

const opens = (over: Partial<PageMoveOpens> = {}): PageMoveOpens =>
  ({pages: 3, visibility: null, people: 1, names: ['ann@example.com'], allowed: true, confirm: 'one', ...over});

async function library(access: PageMoveAccess | Error, {dialog = true, conflicts = 0} = {}) {
  let left = conflicts;
  const client = {
    listPages: async () => [{id: 'p', name: 'Plans', parentId: null}, {id: 'top', name: 'Handbook', parentId: null}],
    getPage: async () => ({id: 'p'}), subscribePages: () => () => {},
    getMoveAccess: vi.fn(async () => {if (access instanceof Error) throw access; return access;}),
    movePage: vi.fn(async () => {if (left-- > 0) throw new Error('openbook PUT /api/pages/p/move 409: look again'); return {id: 'p'};}),
  };
  render(
    <I18nProvider><DataProvider client={client as unknown as DataClient}><NavigationProvider><Probe />{dialog && <MoveAccessDialog />}</NavigationProvider></DataProvider></I18nProvider>,
  );
  await waitFor(() => expect(nav.loading).toBe(false));
  return client;
}
const start = async (parentId: string | null = 'top') => {
  let moving!: Promise<void>;
  await act(async () => {moving = nav.movePage('p', parentId, ['p']);});
  return {moving}; // wrapped, so that it isn't waited for here
};
/** By text, without the invisible marks around names. */
const plain = (text: string | RegExp) => screen.getByText(text, {normalizer: (shown) => shown.replace(/[\u2068\u2069]/g, '')});
const press = (name: string) => act(async () => {fireEvent.click(screen.getByRole('button', {name}));});

test('a copy says what it is a copy of, and so do its rows', async () => {
  const client = Object.assign(await library({opens: null, closes: false}), {
    getPage: vi.fn(async (id: string) => ({id, name: 'Plans', data: {}, parentId: 'top', hostedDatabaseId: id === 'p' ? 'd' : null})),
    savePage: vi.fn(async () => ({id: 'copy'})), getDatabase: vi.fn(async () => ({id: 'd', name: 'Table', schema: {}})), createDatabase: vi.fn(async () => ({id: 'd2'})),
    listRows: vi.fn(async () => [{id: 'row', name: 'Entry', properties: {}, parentId: null}]), createRow: vi.fn(async () => ({id: 'row2'})),
  });
  await act(() => nav.duplicatePage('p'));
  expect(client.savePage).toHaveBeenCalledWith(expect.objectContaining({parentId: 'top', copyOf: 'p'}));
  expect(client.createRow).toHaveBeenCalledWith('d2', expect.objectContaining({name: 'Entry', copyOf: 'row'}), {idempotencyKey: expect.any(String)});
});

test('a move that opens a page to nobody new doesn’t ask', async () => {
  const client = await library({opens: null, closes: false});
  await act(() => nav.movePage('p', 'top', ['p']));
  expect(client.movePage).toHaveBeenCalledWith('p', {parentId: 'top', orderedIds: ['p']});
});

test('a new order in the same place doesn’t even look', async () => {
  const client = await library({opens: opens(), closes: false});
  await act(() => nav.movePage('p', null, ['top', 'p']));
  expect(client.getMoveAccess).not.toHaveBeenCalled();
  expect(client.movePage).toHaveBeenCalledTimes(1);
});

test('says who gets access, and passes on what was confirmed', async () => {
  const client = await library({opens: opens(), closes: true});
  const {moving} = await start();
  expect(plain('Move “Plans” into “Handbook”?')).toBeTruthy();
  expect(plain('“Handbook” is shared. If you share “Plans” there too:')).toBeTruthy();
  expect(plain('1 person gets access there: ann@example.com.')).toBeTruthy();
  expect(screen.getByText('That opens 3 pages and database rows in all.')).toBeTruthy();
  expect(screen.getByText('Either way, people who can open it only because of where it is now lose access.')).toBeTruthy();
  expect(client.movePage).not.toHaveBeenCalled();
  await press('Move and share');
  await moving;
  expect(client.movePage).toHaveBeenCalledWith('p', {parentId: 'top', orderedIds: ['p'], confirm: 'one'});
});

test('keeps it private, or doesn’t move it', async () => {
  const client = await library({opens: opens({names: null, people: 2}), closes: false});
  let {moving} = await start();
  expect(screen.getByText('2 people that place is shared with get access.')).toBeTruthy();
  await press('Cancel');
  await moving;
  expect(client.movePage).not.toHaveBeenCalled();
  ({moving} = await start());
  await press('Move without sharing');
  await moving;
  expect(client.movePage).toHaveBeenCalledWith('p', {parentId: 'top', orderedIds: ['p']});
});

test('doesn’t call a place shared that only the library’s default opens', async () => {
  await library({opens: opens({visibility: 'members', people: 0, names: []}), closes: false});
  const {moving} = await start();
  expect(plain('If you share “Plans” there:')).toBeTruthy();
  expect(screen.getByText('Every member of this library can open it there.')).toBeTruthy();
  await press('Cancel');
  await moving;
});

test('offers no sharing to somebody who may not share it there', async () => {
  await library({opens: opens({allowed: false}), closes: false});
  const {moving} = await start();
  expect(screen.queryByRole('button', {name: 'Move and share'})).toBeNull();
  expect(screen.getByText(/^You can’t share it there/)).toBeTruthy();
  expect(screen.queryByText(/gets access there/)).toBeNull();
  await press('Cancel');
  await moving;
});

test('asks again when others can open the new place in the meantime', async () => {
  const client = await library({opens: opens(), closes: false}, {conflicts: 1});
  const {moving} = await start();
  await press('Move and share');
  expect(client.getMoveAccess).toHaveBeenCalledTimes(2);
  await press('Move and share');
  await moving;
  expect(client.movePage).toHaveBeenCalledTimes(2);
});

test.each([['the question fails', new Error('offline'), true], ['nothing can ask', {opens: opens(), closes: false}, false]] as const)(
  'opens the page to nobody when %s', async (_, access, dialog) => {
    const client = await library(access, {dialog});
    await act(() => nav.movePage('p', 'top', ['p']));
    expect(client.movePage).toHaveBeenCalledWith('p', {parentId: 'top', orderedIds: ['p']});
  });
