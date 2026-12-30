import {act, cleanup, renderHook, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {StoredDatabase} from '@book.dev/sdk';
import {useDatabase} from '../useDatabase';

const {client, said} = vi.hoisted(() => ({
  said: vi.fn(),
  client: {
    getDatabase: vi.fn(), listRows: vi.fn(), subscribeRows: vi.fn(), createRow: vi.fn(), getPage: vi.fn(),
    updateRow: vi.fn(), deletePage: vi.fn(), movePage: vi.fn(),
  },
}));
vi.mock('@/data', () => ({useData: () => client}));
vi.mock('@/lib/sayRefused', () => ({sayRefused: said}));
vi.mock('@/providers', () => ({
  useNavigation: () => ({openInSplit: vi.fn(), openInNew: vi.fn(), setPageHint: vi.fn(), primaryPageId: 'page-1', activeViewParam: null, setActiveViewParam: vi.fn()}),
}));

const NO = 'You don’t have permission to do this here.';
const refusal = () => new Error('OpenBook request failed (403 Forbidden): no');
const database = {
  id: 'db-1', pageId: 'page-1', name: 'Tasks',
  schema: {properties: [{id: 'p', name: 'Status', type: 'text'}], views: [{id: 'v', name: 'All', type: 'table', filters: [], sorts: []}]},
} as unknown as StoredDatabase;
let there: string[];
/** The rows that can only be read. */
let closed: string[];
const row = (id: string) => ({id, name: id, properties: {p: 'old'}, exports: {}, parentId: null, createdAt: '', updatedAt: ''});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  there = ['a', 'b', 'c'];
  closed = [];
  const guarded = async (id: string) => { if (closed.includes(id)) throw refusal(); };
  client.getDatabase.mockResolvedValue(database);
  client.listRows.mockImplementation(async () => there.map(row));
  client.subscribeRows.mockReturnValue(vi.fn());
  client.getPage.mockImplementation(async (id: string) => ({...row(id), data: {}}));
  client.deletePage.mockImplementation(async (id: string) => { await guarded(id); there = there.filter((x) => x !== id); });
  client.movePage.mockImplementation(guarded);
  client.updateRow.mockImplementation((_db: string, id: string) => guarded(id));
});
afterEach(cleanup);

async function load() {
  const {result} = renderHook(() => useDatabase('page-1', 'db-1'));
  await waitFor(() => expect(result.current.rows).toHaveLength(3));
  return result;
}
const ids = (result: Awaited<ReturnType<typeof load>>) => result.current.rows.map((r) => r.id);

it('says that a row can’t be deleted, and keeps it', async () => {
  closed = ['b'];
  const db = await load();
  await act(() => db.current.deleteRow('b'));
  expect(said.mock.calls).toEqual([[NO]]);
  expect(ids(db)).toEqual(['a', 'b', 'c']);
});

it.each([
  [['a', 'b', 'c'], [[NO]], ['a', 'b', 'c']],
  [['a', 'c'], [['You don’t have permission to do this for 2 of the 3 rows.']], ['a', 'c']],
  [[], [], []],
])('says once what happened to several rows, with %j refused', async (refused, message, left) => {
  closed = refused;
  const db = await load();
  await act(async () => { await Promise.all(['a', 'b', 'c'].map((id) => db.current.deleteRow(id))); });
  expect(said.mock.calls).toEqual(message);
  expect(ids(db)).toEqual(left);
});

it('counts every press by itself', async () => {
  closed = ['b'];
  const db = await load();
  await act(() => db.current.deleteRow('a'));
  await act(() => db.current.deleteRow('b'));
  expect(said.mock.calls).toEqual([[NO]]);
});

it('takes no other failure for a refusal', async () => {
  client.deletePage.mockRejectedValue(new Error('offline'));
  const db = await load();
  await act(() => expect(db.current.deleteRow('a')).rejects.toThrow('offline'));
  expect(said).not.toHaveBeenCalled();
});

it('says that a row can’t be copied, without trying other names', async () => {
  client.createRow.mockRejectedValue(refusal());
  const db = await load();
  await act(() => db.current.duplicateRow('a'));
  expect(client.createRow).toHaveBeenCalledTimes(1);
  expect(said.mock.calls).toEqual([[NO]]);
  // Several are read one after the other, and still answered for together.
  client.getPage.mockImplementation(async (id: string) => { await new Promise((done) => setTimeout(done, id === 'a' ? 0 : 20)); return {...row(id), data: {}}; });
  await act(async () => { await Promise.all(['a', 'b'].map((id) => db.current.duplicateRow(id))); });
  expect(said.mock.calls).toEqual([[NO], [NO]]);
});

it('says that a row can’t go under another, and puts it back', async () => {
  closed = ['a'];
  const db = await load();
  await act(() => db.current.setRowParent('a', 'b'));
  expect(db.current.rows[0].parentId).toBeNull();
  expect(said.mock.calls).toEqual([[NO]]);
  // A circle is no matter of permission.
  client.movePage.mockRejectedValue(new Error('OpenBook request failed (409 Conflict): invalid move'));
  await act(() => db.current.setRowParent('b', 'c'));
  expect(db.current.rows[1].parentId).toBeNull();
  expect(said).toHaveBeenCalledTimes(1);
});

it('says that a dragged card went back', async () => {
  closed = ['a'];
  const db = await load();
  await act(() => db.current.setRowProperties('a', {p: 'new'}));
  expect(db.current.rows[0].properties).toEqual({p: 'old'});
  expect(said.mock.calls).toEqual([[NO]]);
});

it('says once that a card went back whose parent and value were both to change', async () => {
  closed = ['a'];
  const db = await load();
  await act(async () => { await Promise.all([db.current.setRowParent('a', 'b'), db.current.setRowProperties('a', {p: 'new'})]); });
  expect(db.current.rows[0]).toMatchObject({parentId: null, properties: {p: 'old'}});
  expect(said.mock.calls).toEqual([[NO]]);
});
