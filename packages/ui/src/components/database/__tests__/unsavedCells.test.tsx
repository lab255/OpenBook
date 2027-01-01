// @ts-expect-error -- Vitest runs in Node; the browser package omits Node ambient types.
import {readFileSync} from 'node:fs';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {HttpDataClient, isNetworkViewOnly, TITLE_PROPERTY_ID, type DatabaseProperty} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import {RowValueCell} from '../RowValueCell';
import {KeptMark, UnsavedMark, useUnsavedCell} from '../unsavedCells';
import {useDatabase} from '../useDatabase';
import {ReadOnlyHere} from '@/lib/readOnlyHere';
import {WhenEditable} from '@/components/WhenEditable';
import {openForUnsaved} from '@/lib/unsavedPages';

vi.mock('@/providers', async () => {
  const {t} = await import('@/i18n');
  const setPageHint = vi.fn();
  return {
    useTranslation: () => ({t}),
    useIdentity: () => ({name: 'Ana'}),
    useNavigation: () => ({setPageHint, openInSplit: vi.fn(), openInNew: vi.fn(), primaryPageId: 'p', activeViewParam: null, setActiveViewParam: vi.fn(), pages: []}),
  };
});

let close = () => {};
afterEach(() => {
  cleanup();
  close();
  document.head.querySelector('style')?.remove();
  document.documentElement.classList.remove('ob-app');
});

const options = [{id: 'a', label: 'Open', color: 'gray'}, {id: 'b', label: 'Done', color: 'green'}];
const properties = [
  {id: 'text', name: 'Text', type: 'text'}, {id: 'number', name: 'Number', type: 'number'}, {id: 'url', name: 'Link', type: 'url'},
  {id: 'person', name: 'Person', type: 'person'}, {id: 'checkbox', name: 'Checkbox', type: 'checkbox'}, {id: 'rating', name: 'Rating', type: 'rating'},
  {id: 'select', name: 'Select', type: 'select', options}, {id: 'files', name: 'Files', type: 'files'},
  {id: 'relation', name: 'Relation', type: 'relation'},
] as DatabaseProperty[];
const values = {text: ' Read', number: 3, url: 'https://a.example', select: 'a', files: ['https://a.example/one.pdf'], relation: ['other']};

/** The library turns out to be view only when the first change is refused. */
function Database() {
  const db = useDatabase('p', 'db');
  const title = useUnsavedCell('row', TITLE_PROPERTY_ID);
  const row = db.rows[0];
  if (!row) return null;
  return (
    <>
      <output data-testid="library">{JSON.stringify([row.name, row.properties])}</output>
      <button onClick={() => void db.renameRow('row', 'New title')}>rename</button>
      <button onClick={() => void db.renameRow('row', 'Newer title')}>rename again</button>
      <div data-testid="title">{String(title?.value ?? row.name)}{title && <UnsavedMark />}</div>
      {properties.map((property) => (
        <div key={property.id} data-testid={property.id}>
          <RowValueCell rowId="row" property={property} value={row.properties[property.id]} onChange={(value) => void db.setRowProperty('row', property.id, value)} />
          <KeptMark rowId="row" propertyId={property.id} />
        </div>
      ))}
    </>
  );
}

async function open(answer: () => Promise<Response | void> = async () => {}): Promise<HttpDataClient> {
  const now = new Date(0).toISOString();
  const row = {id: 'row', name: 'Title', properties: values, exports: {}, parentId: null, createdAt: now, updatedAt: now};
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    if ((init.method ?? 'GET') !== 'GET') {
      return await answer() ?? Response.json({error: 'View only.', code: 'network-view-only'}, {status: 403});
    }
    if (input.endsWith('/rows')) return Response.json([row]);
    if (input.includes('/api/pages/')) return Response.json(row);
    return Response.json({id: 'db', pageId: 'p', name: 'Tasks', schema: {properties, views: []}, rev: 1, createdAt: now, updatedAt: now});
  };
  const client = new HttpDataClient('http://mac.local:4319', undefined, {
    fetchImpl: fetchImpl as never, createLiveSource: () => ({addEventListener: () => {}, close: () => {}}),
  });
  close = openForUnsaved({library: null, client, show: () => true, name: () => 'Title', offer: () => {}});
  render(<DataProvider client={client}><Database /></DataProvider>);
  await screen.findByTestId('text');
  return client;
}

const cell = (id: string): HTMLElement => screen.getByTestId(id);
const field = (id: string): HTMLInputElement => cell(id).querySelector('input')!;
const typeAndLeave = (id: string, value: string) => {
  fireEvent.change(field(id), {target: {value}});
  fireEvent.blur(field(id));
};
const marked = (): string[] => [...document.querySelectorAll('[data-unsaved], [data-kept]')].map((mark) => mark.closest('[data-testid]')!.getAttribute('data-testid')!);

it.each<[string, () => void, () => unknown, unknown]>([
  ['text', () => typeAndLeave('text', 'Lost?'), () => field('text').value, 'Lost?'],
  ['number', () => typeAndLeave('number', '12'), () => field('number').value, '12'],
  ['url', () => typeAndLeave('url', 'https://b.example'), () => field('url').value, 'https://b.example'],
  ['person', () => typeAndLeave('person', 'Jon'), () => field('person').value, 'Jon'],
  ['checkbox', () => fireEvent.click(field('checkbox')), () => field('checkbox').checked, true],
  ['rating', () => fireEvent.click(cell('rating').querySelectorAll('button')[1]), () => cell('rating').querySelectorAll('[aria-pressed=true]').length, 2],
  ['select', () => { fireEvent.keyDown(cell('select').querySelector('button')!, {key: 'Enter'}); fireEvent.click(screen.getByRole('menuitem', {name: 'Done'})); }, () => cell('select').querySelector('button')!.textContent, 'Done'],
  ['files', () => fireEvent.click(cell('files').querySelector('button[aria-label="Remove file"]')!), () => cell('files').querySelectorAll('a').length, 0],
  ['title', () => fireEvent.click(screen.getByText('rename')), () => cell('title').firstChild!.textContent, 'New title'],
])('keeps what was put into a %s cell, marked, when it was not saved', async (id, put, shown, expected) => {
  const client = await open();
  put();
  await waitFor(() => expect(marked()).toEqual([id]));
  expect(isNetworkViewOnly(client)).toBe(true);
  expect(shown()).toBe(expected);
  expect(cell(id).textContent).toContain('Not saved');
  // Everything else still uses what the library has.
  expect(JSON.parse(cell('library').textContent!)).toEqual(['Title', values]);
});

it('marks nothing in cells that are only visited, and leaves nothing to change', async () => {
  document.documentElement.classList.add('ob-app');
  document.head.append(Object.assign(document.createElement('style'), {textContent: readFileSync('src/lib/tableCells.css', 'utf8')}));
  const buttons = (id: string) => [...cell(id).querySelectorAll('button')].map((button) => getComputedStyle(button).display === 'none');
  await open();
  for (const id of ['files', 'relation']) expect(buttons(id), id).toEqual([false, false]);
  typeAndLeave('text', 'Lost?');
  await waitFor(() => expect(marked()).toEqual(['text']));
  for (const id of ['text', 'number', 'url', 'person']) {
    expect(field(id).readOnly, id).toBe(true);
    fireEvent.blur(field(id));
  }
  expect(marked()).toEqual(['text']);
  for (const id of ['checkbox', 'rating', 'select']) expect(cell(id).querySelector('[inert]'), id).not.toBeNull();
  for (const id of ['files', 'relation']) expect(buttons(id), id).toEqual([true, true]);
  expect(cell('files').querySelector('a')!.getAttribute('href')).toBe('https://a.example/one.pdf');
});

it.each<[string, (value: string) => void, () => unknown]>([
  ['text', (value) => typeAndLeave('text', value), () => field('text').value],
  ['title', (value) => fireEvent.click(screen.getByText(value)), () => cell('title').firstChild!.textContent],
])('goes back to the library’s %s when it was changed twice before the first refusal', async (id, put, shown) => {
  const refusals: (() => void)[] = [];
  await open(() => new Promise((resolve) => refusals.push(resolve)));
  const [first, second] = id === 'text' ? ['One', 'Two'] : ['rename', 'rename again'];
  put(first);
  put(second);
  // They go one after the other.
  await waitFor(() => expect(refusals).toHaveLength(1));
  for (const which of [0, 1]) {
    await waitFor(() => expect(refusals.length).toBeGreaterThan(which));
    await act(async () => refusals[which]());
    await waitFor(() => expect(marked()).toEqual([id]));
    expect(shown()).toBe(id === 'text' ? 'Two' : 'Newer title');
  }
  await waitFor(() => expect(JSON.parse(cell('library').textContent!)).toEqual(['Title', values]));
});

it('keeps what was put into a row that somebody may not change, and saves it when they may after all', async () => {
  let allowed = false;
  const put = vi.fn(async () => allowed ? Response.json({id: 'row'}) : Response.json({error: 'you do not have write access to this page'}, {status: 403}));
  const client = await open(put);
  typeAndLeave('text', 'Lost?');
  await waitFor(() => expect(marked()).toEqual(['text']));
  expect(isNetworkViewOnly(client)).toBe(false);
  expect(field('text').value).toBe('Lost?');
  expect(cell('text').querySelector('[data-unsaved]')!.getAttribute('title')).toBe('Not saved. You can only view this.');
  // The other rows of this database can still be changed, so this one can be tried again.
  expect(field('text').readOnly).toBe(false);
  allowed = true;
  typeAndLeave('text', 'Saved');
  await waitFor(() => expect(marked()).toEqual([]));
  expect(field('text').value).toBe('Saved');
  expect(JSON.parse(cell('library').textContent!)[1].text).toBe('Saved');
});

it.each([
  ['text', 'Two', () => { typeAndLeave('text', 'One'); typeAndLeave('text', 'Two'); }, () => field('text').value],
  ['title', 'Newer title', () => { fireEvent.click(screen.getByText('rename')); fireEvent.click(screen.getByText('rename again')); }, () => cell('title').firstChild!.textContent],
] as const)('keeps a %s that was refused when an older one is saved', async (id, expected, put, shown) => {
  const answers: ((response: Response) => void)[] = [];
  await open(() => new Promise((resolve) => answers.push(resolve)));
  const saveOlder = () => act(async () => answers[0](Response.json({id: 'row'})));
  put();
  // They go one after the other, so the older one is always answered first.
  await waitFor(() => expect(answers).toHaveLength(1));
  await saveOlder();
  await waitFor(() => expect(answers).toHaveLength(2));
  await act(async () => answers[1](Response.json({error: 'you do not have write access to this page'}, {status: 403})));
  await waitFor(() => expect(marked()).toEqual([id]));
  expect(shown()).toBe(expected);
});

it.each([['a page', true], ['nothing', false]])('leaves out what changes a page where %s can only be read', (_what, readOnly) => {
  render(<ReadOnlyHere.Provider value={readOnly}><WhenEditable>New row</WhenEditable></ReadOnlyHere.Provider>);
  expect(screen.queryByText('New row') === null).toBe(readOnly);
});
