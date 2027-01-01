/** Rows whose saving is tried again are there once. */
import {act, cleanup, fireEvent, render, renderHook, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {DatabaseProperty, DatabaseView, RowInput, StoredDatabase} from '@book.dev/sdk';
import {t} from '@/i18n';
import {signingOut} from '@/lib/person';
import {submissionOf} from '@/lib/saveOnce';
import {DatabaseForm} from '../databaseForm';
import {importCsvFile} from '../databaseMenus';
import {useDatabase} from '../useDatabase';

type Row = {id: string; name: string | null; properties: Record<string, unknown>; parentId: null; data: object};
const column = {id: 'p', name: 'Notes', type: 'text'} as DatabaseProperty;
const form = {id: 'f', name: 'Form', type: 'form', filters: [], sorts: [], visiblePropertyIds: ['p'], formFields: {}, formConfig: {acceptingResponses: true, confirmation: {type: 'message', message: 'Received.'}}} as unknown as DatabaseView;

let rows: Row[];
let stored: StoredDatabase;
/** What happens to the next rows that are sent: `lost` is stored and never answered, `failed`
 *  doesn't arrive, `broken` is answered with an error. */
let next: ('lost' | 'failed' | 'broken' | 'ok')[];
let byKey: Map<string, Row>;
let keys: string[];
/** Where rows were sent to. */
let tables: string[];
/** The library tells the table which rows there are. */
let arrive: () => void;
const client = {
  getInstanceInfo: async () => null,
  getDatabase: async () => structuredClone(stored),
  updateDatabase: vi.fn(async (_: string, patch: Partial<StoredDatabase>) => (stored = structuredClone({...stored, ...patch}))),
  listRows: async () => [...rows],
  subscribeRows: (_: string, show: (now: Row[]) => void) => { arrive = () => show([...rows]); return () => {}; },
  getPage: async (id: string) => rows.find((row) => row.id === id) ?? null,
  createRow: async (table: string, {name, properties}: RowInput, {idempotencyKey}: {idempotencyKey: string}) => {
    keys.push(idempotencyKey);
    tables.push(table);
    const happens = next.shift();
    if (happens === 'failed') throw new TypeError('Failed to fetch');
    if (happens === 'broken') throw new Error('OpenBook request failed (500 Internal Server Error): x');
    const row = byKey.get(idempotencyKey) ?? {id: `row-${byKey.size + 1}`, name: name ?? null, properties: properties ?? {}, parentId: null, data: {}};
    if (!byKey.has(idempotencyKey)) { byKey.set(idempotencyKey, row); rows.push(row); }
    if (happens === 'lost') throw new TypeError('Failed to fetch');
    return row;
  },
};
const toast = vi.hoisted(() => vi.fn());
const dismissed = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/toast', () => ({showToast: toast, dismissToast: dismissed, isToastOpen: () => false}));
vi.mock('@/data', () => ({useData: () => client}));
vi.mock('@/providers', async () => {
  const {t} = await import('@/i18n');
  return {
    useTranslation: () => ({t}),
    useNavigation: () => ({openInSplit: () => {}, openInNew: () => {}, setPageHint: () => {}, primaryPageId: 'page', activeViewParam: null, setActiveViewParam: () => {}}),
  };
});

beforeEach(() => {
  localStorage.clear();
  toast.mockReset();
  client.updateDatabase.mockClear();
  next = [];
  keys = [];
  tables = [];
  dismissed.mockReset();
  byKey = new Map();
  rows = [{id: 'plan', name: 'Plan', properties: {p: 'x'}, parentId: null, data: {}}];
  stored = {id: 'db', pageId: 'page', name: 'Tasks', schema: {properties: [column], views: [{id: 'v', name: 'Table', type: 'table', filters: [], sorts: []}]}} as unknown as StoredDatabase;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

async function load() {
  const {result} = renderHook(() => useDatabase('page', 'db'));
  await waitFor(() => expect(result.current.rows).toHaveLength(rows.length));
  return result;
}
const chooseFile = (importCsv: (text: string) => Promise<number>) => {
  const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
    Object.defineProperty(this, 'files', {value: [new File(['Name,Size\nOne,1\nTwo,2'], 'tasks.csv')]});
    this.onchange?.(new Event('change'));
  });
  importCsvFile(importCsv);
  click.mockRestore();
};
const names = () => rows.map(({name}) => name);

it.each([['lost'], ['failed'], ['broken'], ['lost', 'failed']] as (typeof next)[])('copies a row once when sending it goes wrong first: %s', async (...wrong) => {
  const db = await load();
  next = wrong;
  await act(() => db.current.duplicateRow('plan'));
  expect(names()).toEqual(['Plan', 'Plan (copy)']);
  expect(new Set(keys).size).toBe(1);
  expect(toast).not.toHaveBeenCalled();
});

it.each(['lost', 'failed'] as const)('says so when it gives up, and trying again makes one copy (%s)', async (first) => {
  const db = await load();
  next = [first, 'failed', 'failed'];
  await act(() => db.current.duplicateRow('plan'));
  expect(toast).toHaveBeenCalledOnce();
  const {message, actionLabel, onAction} = toast.mock.calls[0][0];
  expect(message).toContain('Plan (copy)');
  expect(actionLabel).toBe(t('unsaved.tryAgain'));
  await act(async () => onAction());
  await waitFor(() => expect(db.current.rows).toHaveLength(2));
  expect(names()).toEqual(['Plan', 'Plan (copy)']);
});

it('copies it twice for somebody who wants two', async () => {
  const db = await load();
  await act(() => db.current.duplicateRow('plan'));
  await act(() => db.current.duplicateRow('plan'));
  expect(names()).toEqual(['Plan', 'Plan (copy)', 'Plan (copy)']);
});

it('makes another copy for somebody who sees the first one', async () => {
  const db = await load();
  next = ['lost', 'failed', 'failed'];
  await act(() => db.current.duplicateRow('plan'));
  act(() => arrive());
  expect(db.current.rows).toHaveLength(2);
  await act(() => db.current.duplicateRow('plan'));
  expect(names()).toEqual(['Plan', 'Plan (copy)', 'Plan (copy)']);
});

it.each(['lost', 'failed'] as const)('imports a table that stopped halfway once (%s)', async (how) => {
  const db = await load();
  const csv = 'Name,Notes,Size\nOne,a,1\nTwo,b,2\nThree,c,3';
  next = ['ok', how];
  await act(() => expect(db.current.importCsv(csv)).rejects.toThrow('Failed to fetch'));
  await act(() => db.current.importCsv(csv));
  expect(names()).toEqual(['Plan', 'One', 'Two', 'Three']);
  expect(stored.schema.properties.map(({name}) => name)).toEqual(['Notes', 'Size']);
  const size = stored.schema.properties[1].id;
  expect(rows.slice(1).map(({properties}) => properties[size])).toEqual(['1', '2', '3']);
  // Once it is all there, the same file again is meant.
  await act(() => db.current.importCsv(csv));
  expect(rows).toHaveLength(7);
});

it.each(['lost', 'failed'] as const)('says that a file wasn’t imported, and trying again adds the rest (%s)', async (how) => {
  const db = await load();
  next = ['ok', how];
  act(() => chooseFile(db.current.importCsv));
  await waitFor(() => expect(toast).toHaveBeenCalledOnce());
  const {message, actionLabel, onAction} = toast.mock.calls[0][0];
  expect(message).toBe(t('unsaved.csv', {name: 'tasks.csv'}));
  expect(actionLabel).toBe(t('unsaved.tryAgain'));
  act(() => onAction());
  await waitFor(() => expect(db.current.rows).toHaveLength(3));
  expect(names()).toEqual(['Plan', 'One', 'Two']);
  expect(stored.schema.properties.map(({name}) => name)).toEqual(['Notes', 'Size']);
  expect(toast).toHaveBeenCalledOnce();
});

it('takes the message back at a sign-out, and nobody can use it any more', async () => {
  const db = await load();
  toast.mockReturnValue(7);
  next = ['lost'];
  act(() => chooseFile(db.current.importCsv));
  await waitFor(() => expect(toast).toHaveBeenCalledOnce());
  expect(dismissed).not.toHaveBeenCalled();
  signingOut();
  expect(dismissed.mock.calls).toEqual([[7]]);
  await act(async () => toast.mock.calls[0][0].onAction());
  expect(names()).toEqual(['Plan', 'One']);

  // Nor does one come that fails only then.
  let fail: (error: Error) => void = () => {};
  const importing = vi.fn(() => new Promise<number>((_, reject) => { fail = reject; }));
  chooseFile(importing);
  await waitFor(() => expect(importing).toHaveBeenCalledOnce());
  signingOut();
  await act(async () => fail(new TypeError('Failed to fetch')));
  expect(toast).toHaveBeenCalledOnce();
});

it.each(['its columns', 'its rows'])('goes on with the same table once another one is shown, from %s', async (from) => {
  const {result, rerender} = renderHook(({id}) => useDatabase('page', id), {initialProps: {id: 'db'}});
  await waitFor(() => expect(result.current.rows).toHaveLength(1));
  if (from === 'its rows') next = ['ok', 'lost'];
  else client.updateDatabase.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  act(() => chooseFile(result.current.importCsv));
  await waitFor(() => expect(toast).toHaveBeenCalledOnce());
  const mine = stored;
  const other = {...mine, id: 'other', name: 'Other', schema: {...mine.schema, properties: [column]}};
  const {getDatabase, listRows} = client;
  client.getDatabase = async (id?: string) => structuredClone(id === 'other' ? other : stored);
  client.listRows = async (id?: string) => (id === 'other' ? [] : [...rows]);
  try {
    rerender({id: 'other'});
    await waitFor(() => expect(result.current.database?.id).toBe('other'));
    await waitFor(() => expect(result.current.rows).toHaveLength(0));
    await act(async () => toast.mock.calls[0][0].onAction());
    await waitFor(() => expect(names()).toEqual(['Plan', 'One', 'Two']));
  } finally { Object.assign(client, {getDatabase, listRows}); }
  expect(new Set(tables)).toEqual(new Set(['db']));
  expect(client.updateDatabase.mock.calls.every(([id]) => id === 'db')).toBe(true);
  expect(stored.schema.properties.map(({name}) => name)).toEqual(['Notes', 'Size']);
  expect([result.current.database?.id, result.current.rows.length]).toEqual(['other', 0]);
});

it('is no failure if only the list can’t be read afterwards', async () => {
  const db = await load();
  const {listRows} = client;
  client.listRows = async () => { throw new TypeError('Failed to fetch'); };
  try {
    await act(() => db.current.duplicateRow('plan'));
    await act(() => db.current.importCsv('Name\nOne'));
  } finally { client.listRows = listRows; }
  expect(toast).not.toHaveBeenCalled();
  expect(names()).toEqual(['Plan', 'Plan (copy)', 'One']);
});

it.each(['lost', 'failed'] as const)('takes one answer to a form that is sent again (%s)', async (how) => {
  const sent: unknown[] = [];
  render(<DatabaseForm view={form} properties={[column]} canEdit onUpdateView={vi.fn()} onCreateProperty={vi.fn()} onAddOption={vi.fn()}
    onSubmit={async (properties, name) => { const {key, at} = submissionOf(properties); sent.push([key, at]); return (await client.createRow('db', {name, properties}, {idempotencyKey: key})).id; }} />);
  fireEvent.click(screen.getByRole('button', {name: 'Fill'}));
  const answer = (value: string) => {
    fireEvent.change(screen.getByRole('textbox', {name: 'Notes'}), {target: {value}});
    fireEvent.blur(screen.getByRole('textbox', {name: 'Notes'}));
  };
  const submit = () => act(async () => { fireEvent.click(screen.getByRole('button', {name: 'Submit'})); });
  next = [how];
  answer('a');
  await submit();
  expect(screen.queryByText('Received.')).toBeNull();
  await submit();
  expect(await screen.findByText('Received.')).toBeTruthy();
  expect(rows.slice(1).map(({properties}) => properties.p)).toEqual(['a']);
  expect(sent[1]).toEqual(sent[0]);

  // The same answer, by somebody who chose to give another one.
  fireEvent.click(screen.getByRole('button', {name: t('database.formView.submitAnother')}));
  answer('a');
  next = ['lost'];
  await submit();
  answer('b');
  await submit();
  expect(rows.slice(1).map(({properties}) => properties.p)).toEqual(['a', 'a', 'b']);

  // Twice with nothing filled in.
  for (let n = 4; n <= 5; n += 1) {
    fireEvent.click(await screen.findByRole('button', {name: t('database.formView.submitAnother')}));
    await submit();
    expect(rows).toHaveLength(n + 1);
  }
});
