import {act, cleanup, renderHook, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ROW_LINKS_MAX, RowLinksError, type DatabaseRow, type RowLinksInput, type StoredDatabase} from '@book.dev/sdk';
import {useDatabase} from '../useDatabase';
import {rowNames, useUnsavedRename} from '../rowNames';
import {useUnsavedCell} from '../unsavedCells';
import {openPageIds} from '@/lib/pageSaveStatus';
import {openForUnsaved} from '@/lib/unsavedPages';

const {client, said, navigation} = vi.hoisted(() => ({
  navigation: {openInSplit: vi.fn(), openInNew: vi.fn(), setPageHint: vi.fn(), primaryPageId: 'page-1', activeViewParam: null, setActiveViewParam: vi.fn()},
  said: vi.fn(),
  client: {getDatabase: vi.fn(), listRows: vi.fn(), subscribeRows: vi.fn(), updateRow: vi.fn(), linkRows: vi.fn(), getMyPageAccess: vi.fn(), getPage: vi.fn()},
}));
vi.mock('@/data', () => ({useData: () => client}));
vi.mock('@/data/DataProvider', async (original) => ({...(await original<object>()), useOptionalData: () => client}));
vi.mock('@/lib/sayRefused', () => ({sayRefused: said}));
vi.mock('@/providers', () => ({
  useTranslation: () => ({t: (key: string) => key}),
  useNavigation: () => navigation,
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
let library: Record<string, {db: string; name?: string | null; properties: Record<string, unknown>}>;
let readOnly: string[];
/** It has no route for links. */
let old: boolean;
/** It replaces all values of a row, as the oldest servers do. */
let replaces: boolean;
const rowOf = (id: string) => ({id, name: library[id]!.name ?? id, properties: structuredClone(library[id]!.properties), exports: {}, parentId: null, createdAt: '', updatedAt: ''}) as DatabaseRow;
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
  replaces = false;
  client.getDatabase.mockImplementation(async () => (replaces ? database : {...database, rev: 1}));
  client.getMyPageAccess.mockResolvedValue({edit: true});
  client.subscribeRows.mockReturnValue(vi.fn());
  client.getPage.mockImplementation(async (id: string) => rowOf(id));
  client.listRows.mockImplementation(async (db: string) => Object.keys(library).filter((id) => library[id]!.db === db).map(rowOf));
  client.updateRow.mockImplementation(async (_db: string, id: string, {properties}: {properties: Record<string, unknown>}) => {
    if (readOnly.includes(id)) throw refusal();
    library[id]!.properties = structuredClone(replaces ? properties : {...library[id]!.properties, ...properties});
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
/** The library can be reached again, and what was kept is saved. */
const reached = async () => {
  const close = openForUnsaved({library: null, client: client as never, show: () => true, name: (id) => id, offer: () => {}});
  await waitFor(() => expect(openPageIds()).toEqual([]));
  close();
};
afterEach(cleanup);

async function load() {
  const {result} = renderHook(() => ({db: useDatabase('page-1', 'tasks'), before: useUnsavedCell('a', 'before'), goals: useUnsavedCell('a', 'goals'), rename: useUnsavedRename('tasks', 'a')}));
  await waitFor(() => expect(result.current.db.rows).toHaveLength(3));
  return result;
}
type Shown = Awaited<ReturnType<typeof load>>;
const shown = (result: Shown, id: string) => result.current.db.rows.find((r) => r.id === id)!.properties;
/** The table shows what the library has, no more and no less. */
const agrees = (result: Shown) => { for (const id of ['a', 'b', 'c']) expect(shown(result, id), id).toEqual(library[id]!.properties); };
const set = (result: Shown, property: string, value: unknown, id = 'a') => act(() => result.current.db.setRowProperty(id, property, value));

describe.each([
  ['a server that saves both ends at once', false, false], ['an older server', true, false], ['one of the oldest servers', true, true],
])('with %s', (_says, isOld, isOldest) => {
  beforeEach(() => { old = isOld; replaces = isOldest; });

  /** The next link waits for its answer, before it is saved or after. */
  const holdLink = (saved: boolean) => {
    const link = client.linkRows.getMockImplementation()!;
    const answer = {give: () => {}};
    const wait = new Promise<void>((done) => { answer.give = done; });
    client.linkRows.mockImplementationOnce(async (...args: Parameters<typeof link>) => {
      if (!saved) await wait;
      const result = await link(...args);
      if (saved) await wait;
      return result;
    });
    return answer;
  };

  it.each([['saved', true], ['about to be saved', false]])('keeps both ends when the other row is edited while a link is %s', async (_when, saved) => {
    library.b!.properties = {after: ['c']};
    library.c!.properties = {before: ['b']};
    const result = await load();
    const answer = holdLink(saved);
    let all!: Promise<unknown>;
    act(() => { all = Promise.all([result.current.db.setRowProperty('a', 'before', ['b']), result.current.db.setRowProperty('b', 'state', 'done')]); });
    await act(async () => { answer.give(); await all; });
    expect(library.b!.properties).toEqual({after: ['c', 'a'], state: 'done'});
    expect(links('a', 'before')).toEqual(['b']);
    agrees(result);
  });

  it.each([['one cell', (db: Shown['current']['db']) => db.setRowProperty('a', 'state', 'done')], ['a dragged card', (db: Shown['current']['db']) => db.setRowProperties('a', {state: 'done'})]])('saves neither end when the row is edited while its link is refused: %s', async (_says, edit) => {
    readOnly = ['b'];
    const result = await load();
    const answer = holdLink(false);
    let link!: Promise<unknown>;
    act(() => { link = result.current.db.setRowProperty('a', 'before', ['b']); });
    let edited!: Promise<unknown>;
    act(() => { edited = edit(result.current.db); });
    await act(async () => { answer.give(); await Promise.all([link, edited]); });
    expect([links('a', 'before'), links('b', 'after')]).toEqual([[], []]);
    expect(library.a!.properties.state).toBe('done');
    expect(shown(result, 'a')).toMatchObject({state: 'done'});
    expect(shown(result, 'a').before ?? []).toEqual([]);
  });

  it('doesn’t save a refused link with the next one', async () => {
    readOnly = ['b'];
    const result = await load();
    const answer = holdLink(false);
    let first!: Promise<unknown>;
    let second!: Promise<unknown>;
    act(() => { first = result.current.db.setRowProperty('a', 'before', ['b']); });
    act(() => { second = result.current.db.setRowProperty('a', 'before', ['b', 'c']); });
    await act(async () => { answer.give(); await Promise.all([first, second]); });
    expect([links('a', 'before'), links('b', 'after'), links('c', 'after')]).toEqual([['c'], [], ['a']]);
    agrees(result);
  });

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

it('keeps a link whose answer got lost, and finds that it was saved', async () => {
  const result = await load();
  const link = client.linkRows.getMockImplementation()!;
  // It was saved, but the answer got lost.
  client.linkRows.mockImplementation(async (...args: Parameters<typeof link>) => { await link(...args); throw new TypeError('offline'); });
  await set(result, 'before', ['b']);
  expect(said).not.toHaveBeenCalled();
  expect(shown(result, 'a').before).toEqual(['b']);
  await act(reached);
  expect(client.linkRows).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(shown(result, 'b').after).toEqual(['a']));
  agrees(result);
});

it('says that a link can’t be saved when the row at the other end is gone', async () => {
  client.linkRows.mockRejectedValue(new RowLinksError(404, 'row-not-found', 'no'));
  const result = await load();
  await set(result, 'goals', ['g']);
  expect(said.mock.calls).toEqual([[FAILED]]);
  expect(shown(result, 'a').goals ?? []).toEqual([]);
});

describe.each([['an older server', false], ['one of the oldest servers', true]])('%s that fails halfway', (_says, isOldest) => {
  beforeEach(() => { old = true; replaces = isOldest; });
  const failing = (at: string, times = 1, saves = false) => {
    const update = client.updateRow.getMockImplementation()!;
    client.updateRow.mockImplementation(async (...args: Parameters<typeof update>) => {
      if (args[1] !== at || times-- <= 0) return update(...args);
      if (saves) await update(...args);
      throw new TypeError('offline');
    });
  };
  it.each([['before anything is saved', 'g', false], ['after the first row', 'h', false], ['after both, before the row itself', 'a', false], ['with an answer that got lost', 'h', true], ['with the last answer lost', 'a', true]])('has what was saved taken back, and saves both ends once it can: %s', async (_says, at, saves) => {
    const result = await load();
    failing(at, 1, saves);
    await set(result, 'goals', ['g', 'h']);
    expect([links('a', 'goals'), links('g', 'tasks'), links('h', 'tasks')]).toEqual([[], [], []]);
    expect(library.g!.properties).toMatchObject({note: 'g'});
    expect(shown(result, 'a').goals).toEqual(['g', 'h']);
    await act(reached);
    expect([links('a', 'goals'), links('g', 'tasks'), links('h', 'tasks')]).toEqual([['g', 'h'], ['a'], ['a']]);
    expect(said).not.toHaveBeenCalled();
    await waitFor(() => agrees(result));
  });
  it('takes back only its own link', async () => {
    library.g!.properties = {tasks: ['b']};
    readOnly = ['a'];
    const result = await load();
    await set(result, 'goals', ['g']);
    expect(links('g', 'tasks')).toEqual(['b']);
  });
  it.each([['(403 Forbidden)', true], ['(404 Not Found)', true], ['(503 Service Unavailable)', false]])('unlinks from a table that is closed or gone, not from one that can’t be reached: %s', async (status, unlinks) => {
    library.a!.properties = {goals: ['g']};
    library.g!.properties = {tasks: ['a']};
    const result = await load();
    const list = client.listRows.getMockImplementation()!;
    client.listRows.mockImplementation(async (db: string) => { if (db === 'goals') throw new Error(`OpenBook request failed ${status}: no`); return list(db); });
    await set(result, 'goals', []);
    expect(links('a', 'goals')).toEqual(unlinks ? [] : ['g']);
    expect(said).not.toHaveBeenCalled();
    client.listRows.mockImplementation(list);
    if (!unlinks) await act(reached);
    expect(links('a', 'goals')).toEqual([]);
  });
  it('keeps the links that are in a damaged list', async () => {
    library.a!.properties = {goals: 'h'};
    library.g!.properties = {tasks: ['b', null]};
    const result = await load();
    await set(result, 'goals', ['g']);
    expect([links('a', 'goals'), links('g', 'tasks')]).toEqual([['h', 'g'], ['b', 'a']]);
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

describe('more links than fit in one request', () => {
  const many = Array.from({length: ROW_LINKS_MAX + 1}, (_, i) => `r${i}`);
  beforeEach(() => {
    for (const id of many) library[id] = {db: 'goals', properties: {}};
    const link = client.linkRows.getMockImplementation()!;
    client.linkRows.mockImplementation(async (db: string, id: string, input: RowLinksInput) => {
      expect((input.add ?? []).length + (input.remove ?? []).length).toBeLessThanOrEqual(ROW_LINKS_MAX);
      return link(db, id, input);
    });
  });
  it('are saved, and changed for others, in parts', async () => {
    const result = await load();
    await set(result, 'goals', many);
    expect(links('a', 'goals')).toEqual(many);
    await set(result, 'goals', ['g', 'h']);
    expect(links('a', 'goals')).toEqual(['g', 'h']);
    expect(many.filter((id) => links(id, 'tasks').length)).toEqual([]);
    agrees(result);
  });
  it('are all taken back when one of them is refused', async () => {
    readOnly = [many[ROW_LINKS_MAX]!];
    const result = await load();
    await set(result, 'goals', many);
    expect(links('a', 'goals')).toEqual([]);
    expect(many.filter((id) => links(id, 'tasks').length)).toEqual([]);
    expect(said.mock.calls).toEqual([[ONE]]);
  });
});

describe('a new name and a refused link on one row', () => {
  /** Names wait for `answer`, and are saved if it says so. */
  const renaming = () => {
    let answer!: (saved: boolean) => void;
    const answered = new Promise<boolean>((done) => { answer = done; });
    client.updateRow.mockImplementation(async (_db: string, id: string, {name}: {name: string}) => {
      if (!await answered) throw new Error('offline');
      library[id]!.name = name;
      return rowOf(id);
    });
    return answer;
  };
  const nameOf = (result: Shown) => result.current.db.rows.find(({id}) => id === 'a')!.name;

  it.each(['before', 'after'])('leaves the name on screen while it is on its way, if the rows come %s its answer', async (when) => {
    const answer = renaming();
    readOnly = ['b'];
    const result = await load();
    let named!: Promise<void>;
    act(() => { named = result.current.db.renameRow('a', 'New'); });
    // A failed link asks for the rows. The library still has the old name then.
    let rows!: () => void;
    const old = ['a', 'b', 'c'].map(rowOf);
    client.listRows.mockClear().mockImplementationOnce(() => new Promise((done) => { rows = () => done(old); }));
    await set(result, 'before', ['b']);
    await waitFor(() => expect(client.listRows).toHaveBeenCalled());
    if (when === 'before') await act(async () => rows());
    expect(nameOf(result)).toBe('New');
    expect(result.current.before?.value).toEqual(['b']);
    await act(async () => { answer(true); await named; });
    if (when === 'after') await act(async () => rows());
    expect(nameOf(result)).toBe('New');
    expect(result.current.before?.value).toEqual(['b']);
  });

  it('keeps both to be seen, and saving the one leaves the other', async () => {
    renaming()(false);
    readOnly = ['b'];
    const result = await load();
    await act(() => result.current.db.renameRow('a', 'New'));
    await set(result, 'before', ['b']);
    expect([nameOf(result), result.current.rename?.name, result.current.before?.value]).toEqual(['a', 'New', ['b']]);
    renaming()(true);
    await act(async () => { await rowNames(client as never, 'tasks').retry(); });
    expect([nameOf(result), result.current.rename, result.current.before?.value]).toEqual(['New', undefined, ['b']]);
    expect(library.a!.properties).toEqual({state: 'todo'});
  });
});
