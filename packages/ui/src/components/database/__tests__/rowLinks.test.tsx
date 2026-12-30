import {act, cleanup, renderHook, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {RowLinksError, type DatabaseRow, type RowLinksInput, type StoredDatabase} from '@book.dev/sdk';
import {useDatabase} from '../useDatabase';
import {useUnsavedCell} from '../unsavedCells';

const {client, said} = vi.hoisted(() => ({
  said: vi.fn(),
  client: {getDatabase: vi.fn(), listRows: vi.fn(), subscribeRows: vi.fn(), updateRow: vi.fn(), linkRows: vi.fn(), getMyPageAccess: vi.fn()},
}));
vi.mock('@/data', () => ({useData: () => client}));
vi.mock('@/data/DataProvider', async (original) => ({...(await original<object>()), useOptionalData: () => client}));
vi.mock('@/lib/sayRefused', () => ({sayRefused: said}));
vi.mock('@/providers', () => ({
  useTranslation: () => ({t: (key: string) => key}),
  useNavigation: () => ({openInSplit: vi.fn(), openInNew: vi.fn(), setPageHint: vi.fn(), primaryPageId: 'page-1', activeViewParam: null, setActiveViewParam: vi.fn()}),
}));

const ONE = 'The link wasn’t saved: you can only view the row at the other end.';
const FAILED = 'The link wasn’t saved.';
const refusal = () => new Error('OpenBook request failed (403 Forbidden): no');
const database = {
  id: 'tasks', pageId: 'page-1', name: 'Tasks',
  schema: {
    properties: [
      {id: 'before', name: 'Before', type: 'dependency', syncedPropertyId: 'after'},
      {id: 'after', name: 'After', type: 'dependency', syncedPropertyId: 'before'},
      {id: 'goals', name: 'Goals', type: 'relation', relationDatabaseId: 'goals', reversePropertyId: 'tasks'},
      {id: 'simple', name: 'Simple', type: 'dependency'},
      {id: 'oneway', name: 'One way', type: 'relation', relationDatabaseId: 'goals'},
      {id: 'state', name: 'State', type: 'select', options: []},
    ],
    views: [{id: 'v', name: 'All', type: 'table', filters: [], sorts: []}],
  },
} as unknown as StoredDatabase;

/** What the library has: rows by id, each in a database. */
let library: Record<string, {db: string; properties: Record<string, unknown>}>;
let readOnly: string[];
let old: boolean;
const rowOf = (id: string) => ({id, name: id, properties: structuredClone(library[id]!.properties), exports: {}, parentId: null, createdAt: '', updatedAt: ''}) as DatabaseRow;
const links = (id: string, property: string) => (library[id]!.properties[property] ?? []) as string[];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  library = {
    a: {db: 'tasks', properties: {state: 'todo'}}, b: {db: 'tasks', properties: {note: 'b'}}, c: {db: 'tasks', properties: {}},
    g: {db: 'goals', properties: {note: 'g'}}, h: {db: 'goals', properties: {}},
  };
  readOnly = [];
  old = false;
  client.getDatabase.mockResolvedValue(database);
  client.getMyPageAccess.mockResolvedValue({edit: true});
  client.subscribeRows.mockReturnValue(vi.fn());
  client.listRows.mockImplementation(async (db: string) => Object.keys(library).filter((id) => library[id]!.db === db).map(rowOf));
  client.updateRow.mockImplementation(async (_db: string, id: string, {properties}: {properties: Record<string, unknown>}) => {
    if (readOnly.includes(id)) throw refusal();
    library[id]!.properties = structuredClone(properties); // as the oldest servers do: all of them
    return rowOf(id);
  });
  client.linkRows.mockImplementation(async (_db: string, id: string, {propertyId, add = [], remove = []}: RowLinksInput) => {
    if (old) return null;
    const back = {before: 'after', after: 'before', goals: 'tasks'}[propertyId]!;
    if (readOnly.includes(id)) throw refusal();
    const refused = [...add, ...remove].filter((other) => readOnly.includes(other)).length;
    if (refused) throw new RowLinksError(403, 'rows-refused', 'no', refused);
    const set = (row: string, property: string, next: string[]) => { library[row]!.properties[property] = next; };
    set(id, propertyId, [...links(id, propertyId).filter((x) => !remove.includes(x)), ...add]);
    for (const other of add) set(other, back, [...links(other, back), id]);
    for (const other of remove) set(other, back, links(other, back).filter((x) => x !== id));
    return {row: rowOf(id), linked: [...add, ...remove].map(rowOf)};
  });
});
afterEach(cleanup);

async function load() {
  const {result} = renderHook(() => ({db: useDatabase('page-1', 'tasks'), before: useUnsavedCell('a', 'before'), goals: useUnsavedCell('a', 'goals')}));
  await waitFor(() => expect(result.current.db.rows).toHaveLength(3));
  return result;
}
type Shown = Awaited<ReturnType<typeof load>>;
const shown = (result: Shown, id: string) => result.current.db.rows.find((r) => r.id === id)!.properties;
/** The table shows what the library has, no more and no less. */
const agrees = (result: Shown) => { for (const id of ['a', 'b', 'c']) expect(shown(result, id), id).toEqual(library[id]!.properties); };
const set = (result: Shown, property: string, value: unknown, id = 'a') => act(() => result.current.db.setRowProperty(id, property, value));

describe.each([['a server that saves both ends at once', false], ['an older server', true]])('with %s', (_says, isOld) => {
  beforeEach(() => { old = isOld; });

  it('links and unlinks at both ends, and keeps the rest of the rows', async () => {
    const result = await load();
    await set(result, 'before', ['b']);
    expect(library.b!.properties).toEqual({note: 'b', after: ['a']});
    agrees(result);
    await set(result, 'before', []);
    expect([links('a', 'before'), links('b', 'after')]).toEqual([[], []]);
    agrees(result);
    await set(result, 'goals', ['g']);
    expect([library.a!.properties.goals, library.g!.properties]).toEqual([['g'], {note: 'g', tasks: ['a']}]);
    expect(said).not.toHaveBeenCalled();
  });

  it.each([['before', 'b', 'after'], ['goals', 'g', 'tasks']] as const)('saves neither end when the other can only be read, and says so: %s', async (property, other, back) => {
    readOnly = [other];
    const result = await load();
    await set(result, property, [other]);
    expect([links('a', property), links(other, back)]).toEqual([[], []]);
    expect(shown(result, 'a')[property] ?? []).toEqual([]);
    expect(shown(result, 'b')).toEqual({note: 'b'});
    expect(said.mock.calls).toEqual([[ONE]]);
    // The cell goes on showing what was picked, marked with the reason.
    expect(result.current[property]).toEqual({value: [other], why: ONE});
    readOnly = [];
    await set(result, property, [other]);
    expect(links(other, back)).toEqual(['a']);
    expect(result.current[property]).toBeUndefined();
  });

  it('saves neither end when the row itself can only be read', async () => {
    readOnly = ['a'];
    const result = await load();
    await set(result, 'before', ['b']);
    expect([links('a', 'before'), links('b', 'after')]).toEqual([[], []]);
    expect(shown(result, 'b')).not.toHaveProperty('after', ['a']);
    expect(result.current.before).toEqual({value: ['b'], why: undefined});
  });

  it('puts a dragged card back whole, with one message', async () => {
    readOnly = ['g'];
    const result = await load();
    await act(() => result.current.db.setRowProperties('a', {goals: ['g'], state: 'done'}));
    expect(library.a!.properties).toEqual({state: 'todo'});
    expect(shown(result, 'a')).toMatchObject({state: 'todo'});
    expect(said.mock.calls).toEqual([[ONE]]);
    readOnly = ['a'];
    await act(() => result.current.db.setRowProperties('a', {goals: ['h'], state: 'done'}));
    expect(said.mock.calls.slice(1)).toEqual([['You don’t have permission to do this here.']]);
    readOnly = [];
    await act(() => result.current.db.setRowProperties('a', {goals: ['h'], state: 'done'}));
    expect(library.a!.properties).toEqual({goals: ['h'], state: 'done'});
    expect(links('h', 'tasks')).toEqual(['a']);
    expect(said).toHaveBeenCalledTimes(2);
  });
});

it('shows the other end only when the library has it', async () => {
  const result = await load();
  let answer!: () => void;
  const link = client.linkRows.getMockImplementation()!;
  client.linkRows.mockImplementation(async (...args: Parameters<typeof link>) => { await new Promise<void>((done) => { answer = done; }); return link(...args); });
  let saving!: Promise<void>;
  act(() => { saving = result.current.db.setRowProperty('a', 'before', ['b']); });
  expect([shown(result, 'a').before, shown(result, 'b').after]).toEqual([['b'], undefined]);
  await act(async () => { answer(); await saving; });
  agrees(result);
});

it('says how many rows can only be read', async () => {
  readOnly = ['g', 'h'];
  const result = await load();
  await set(result, 'goals', ['g', 'h']);
  expect(said.mock.calls).toEqual([['The link wasn’t saved: you can only view 2 of the rows at the other end.']]);
});

it('says that a link failed, and shows what the library has then', async () => {
  const result = await load();
  const link = client.linkRows.getMockImplementation()!;
  // It was saved, but the answer got lost.
  client.linkRows.mockImplementation(async (...args: Parameters<typeof link>) => { await link(...args); throw new TypeError('offline'); });
  await set(result, 'before', ['b']);
  expect(said.mock.calls).toEqual([[FAILED]]);
  await waitFor(() => expect(shown(result, 'b').after).toEqual(['a']));
  agrees(result);
});

describe('an older server that fails halfway', () => {
  beforeEach(() => { old = true; });
  const failing = (at: string, times = 1, saves = false) => {
    const update = client.updateRow.getMockImplementation()!;
    client.updateRow.mockImplementation(async (...args: Parameters<typeof update>) => {
      if (args[1] !== at || times-- <= 0) return update(...args);
      if (saves) await update(...args);
      throw new TypeError('offline');
    });
  };
  it.each([['before anything is saved', 'g', false], ['after the first row', 'h', false], ['after both, before the row itself', 'a', false], ['with an answer that got lost', 'h', true], ['with the last answer lost', 'a', true]])('has what was saved taken back: %s', async (_says, at, saves) => {
    const result = await load();
    failing(at, 1, saves);
    await set(result, 'goals', ['g', 'h']);
    expect([links('a', 'goals'), links('g', 'tasks'), links('h', 'tasks')]).toEqual([[], [], []]);
    expect(library.g!.properties).toMatchObject({note: 'g'});
    expect(said.mock.calls).toEqual([[FAILED]]);
    await waitFor(() => agrees(result));
  });
  it('takes back only its own link', async () => {
    library.g!.properties = {tasks: ['b']};
    readOnly = ['a'];
    const result = await load();
    await set(result, 'goals', ['g']);
    expect(links('g', 'tasks')).toEqual(['b']);
  });
  it('lets a link to a row that is gone go', async () => {
    library.a!.properties = {goals: ['gone']};
    const result = await load();
    await set(result, 'goals', []);
    expect(links('a', 'goals')).toEqual([]);
    expect(said).not.toHaveBeenCalled();
  });
});

it('keeps one-way links and simple dependencies on the way they always went', async () => {
  const result = await load();
  await set(result, 'simple', ['b']);
  await set(result, 'oneway', ['g']);
  expect(client.linkRows).not.toHaveBeenCalled();
  expect(client.updateRow.mock.calls.map(([, id]) => id as string)).toEqual(['a', 'a']);
});

it('saves the one end where somebody has made the property one-way meanwhile', async () => {
  client.linkRows.mockRejectedValue(new RowLinksError(400, 'not-two-way', 'no'));
  const result = await load();
  await set(result, 'goals', ['g']);
  expect([links('a', 'goals'), links('g', 'tasks')]).toEqual([['g'], []]);
  expect(said).not.toHaveBeenCalled();
});
