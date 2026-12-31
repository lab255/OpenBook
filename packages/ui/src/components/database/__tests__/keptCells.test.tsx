import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {decodeIdentity, getIdentityCredential, getServerUrlOverride, HttpDataClient, setIdentityToken, setServerUrlOverride, type DatabaseProperty, type DatabaseRow} from '@book.dev/sdk';
import {ToastHost} from '@/components/ui/toast';
import {DataProvider} from '@/data';
import {saveWhenPageCloses} from '@/lib/leaveBrowserPage';
import {openPageIds, pageHasUnsavedEdits} from '@/lib/pageSaveStatus';
import {personLeft} from '@/lib/person';
import {saveBeforeLeaving} from '@/lib/saveBeforeLeaving';
import {openForUnsaved} from '@/lib/unsavedPages';
import {openForProperties} from '@/lib/unsavedProperties';
import {DatabaseRowProperties} from '../DatabaseRowProperties';
import {RowValueCell} from '../RowValueCell';
import {KeptMark, RowName} from '../unsavedCells';
import {useDatabase, type UseDatabase} from '../useDatabase';

const navigation = vi.hoisted(() => ({
  setPageHint: () => {}, openInSplit: () => {}, openInNew: () => {}, primaryPageId: 'p', activeViewParam: null, setActiveViewParam: () => {}, pages: [],
}));
vi.mock('@/providers', async () => {
  const {t} = await import('@/i18n');
  return {useTranslation: () => ({t}), useIdentity: () => ({name: 'Ana'}), useNavigation: () => navigation, useConfirm: () => async () => true};
});
vi.setConfig({testTimeout: 20_000});

const options = [{id: 'a', label: 'Open', color: 'gray'}, {id: 'b', label: 'Done', color: 'green'}];
const properties = [
  {id: 'text', name: 'Text', type: 'text'}, {id: 'number', name: 'Number', type: 'number'}, {id: 'url', name: 'Link', type: 'url'},
  {id: 'person', name: 'Person', type: 'person'}, {id: 'checkbox', name: 'Checkbox', type: 'checkbox'}, {id: 'rating', name: 'Rating', type: 'rating'},
  {id: 'select', name: 'Select', type: 'select', options}, {id: 'files', name: 'Files', type: 'files'},
  {id: 'start', name: 'Start', type: 'date'}, {id: 'end', name: 'End', type: 'date'}, {id: 'place', name: 'Place', type: 'location'},
  {id: 'before', name: 'Before', type: 'dependency', syncedPropertyId: 'after'}, {id: 'after', name: 'After', type: 'dependency', syncedPropertyId: 'before'},
] as DatabaseProperty[];
const values = {text: 'Read', number: 3, url: 'https://a.example', select: 'a', files: ['https://a.example/one.pdf'], start: '2026-01-01', end: '2026-01-02', place: {lat: 1, lng: 2, label: 'Old'}};

/** A library that answers over HTTP, kept in memory. */
let answers: 'ok' | 'lost' | 'silent' | 'offline' | number;
let rows: DatabaseRow[];
/** Every change that was asked for. */
let sent: {path: string; by?: string; body: {name?: string | null; properties?: Record<string, unknown>}}[];
/** The same for another library, which has rows with the same ids, like one restored from a backup. */
let sentElsewhere: string[];
let silent: (() => void)[];
let push: (next: DatabaseRow[]) => void;
const row = (id: string, properties: Record<string, unknown>, name: string | null = id): DatabaseRow =>
  ({id, name, properties, exports: {}, parentId: null, createdAt: '', updatedAt: ''}) as unknown as DatabaseRow;
const library = () => [row('row', values, 'Plan'), row('other', {}), row('third', {})];
const there = () => rows;
const has = (id = 'row') => rows.find((one) => one.id === id)!.properties;
const put = (id: string, change: Record<string, unknown>) => {
  rows = rows.map((one) => one.id === id ? {...one, properties: {...one.properties, ...change}} : one);
};
const say = (status: number) => Response.json({error: 'no'}, {status, statusText: 'No'});
const fetchImpl = async (input: string, init: RequestInit = {}): Promise<Response> => {
  const {pathname: path, host} = new URL(input), id = path.split('/')[5];
  const elsewhere = host !== 'library.test';
  if (elsewhere && (init.method ?? 'GET') !== 'GET') { sentElsewhere.push(path); return Response.json({}); }
  if ((init.method ?? 'GET') === 'GET') {
    const rows = elsewhere ? library() : there();
    if (!elsewhere && answers === 'offline') throw new TypeError('Failed to fetch');
    if (path.endsWith('/rows')) return Response.json(rows);
    if (path.startsWith('/api/pages/')) return Response.json(rows.find((one) => one.id === path.split('/')[3]) ?? null);
    return Response.json({id: 'db', pageId: 'p', name: 'Tasks', schema: {properties, views: [{id: 'v', name: 'All', type: 'table', filters: [], sorts: []}]}, rev: 1, createdAt: '', updatedAt: ''});
  }
  const body = JSON.parse(String(init.body)) as {name?: string | null; properties?: Record<string, unknown>; propertyId: string; add?: string[]; remove?: string[]};
  sent.push({path, by: decodeIdentity(new Headers(init.headers).get('X-OpenBook-Identity') ?? '')?.claims.sub, body});
  if (answers === 'offline') throw new TypeError('Failed to fetch');
  if (answers === 'silent') await new Promise<void>((done) => { silent.push(done); });
  if (typeof answers === 'number') return say(answers);
  let answer: unknown;
  if (path.endsWith('/links')) {
    const {propertyId, add = [], remove = []} = body, back = propertyId === 'before' ? 'after' : 'before';
    const list = (one: string, key: string) => (has(one)[key] ?? []) as string[];
    put(id, {[propertyId]: [...list(id, propertyId).filter((one) => !remove.includes(one)), ...add]});
    for (const other of add) put(other, {[back]: [...list(other, back), id]});
    for (const other of remove) put(other, {[back]: list(other, back).filter((one) => one !== id)});
    answer = {row: rows.find((one) => one.id === id), linked: rows.filter((one) => [...add, ...remove].includes(one.id))};
  } else if (init.method === 'POST') {
    const made = row(`new-${sent.length}`, body.properties ?? {}, body.name ?? null);
    rows = [...rows, made];
    answer = made;
  } else {
    put(id, body.properties!);
    answer = rows.find((one) => one.id === id);
  }
  if (answers === 'lost') { answers = 'ok'; return say(502); }
  return Response.json(answer);
};

let db: UseDatabase;
function Table() {
  db = useDatabase('p', 'db');
  const first = db.rows.find((one) => one.id === 'row');
  return first ? <div data-testid="table">{properties.map((property) => (
    <div key={property.id} data-testid={property.id}>
      <RowValueCell rowId="row" property={property} value={first.properties[property.id]} onChange={(value) => void db.setRowProperty('row', property.id, value)} />
      <KeptMark rowId="row" propertyId={property.id} />
    </div>
  ))}<div data-testid="card"><RowName row={first} /></div></div> : null;
}
let client: HttpDataClient;
let view: ReturnType<typeof render>;
const page = (what: 'table' | 'row' | 'nothing') => (
  <DataProvider key={getServerUrlOverride()} client={client}>{what === 'table' ? <Table /> : what === 'row' ? <DatabaseRowProperties pageId="row" databaseId="db" /> : null}<ToastHost /></DataProvider>
);
const show = async (what: 'table' | 'row' | 'nothing') => {
  view.rerender(page(what));
  if (what !== 'nothing') await waitFor(() => expect(what === 'table' ? screen.getByTestId('text') : screen.getByText('Number')).toBeTruthy());
};
const cell = (id: string): HTMLElement => screen.getByTestId(id);
const field = (id: string): HTMLInputElement => cell(id).querySelector('input')!;
const typeAndLeave = (id: string, value: string) => { fireEvent.change(field(id), {target: {value}}); fireEvent.blur(field(id)); };
const settle = (ms = 30) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const again = () => act(async () => { answers = 'ok'; silent.splice(0).forEach((done) => done()); window.dispatchEvent(new Event('online')); });
const shown = (id: string, of = 'row') => db.rows.find((one) => one.id === of)!.properties[id];
const kept = () => [...document.querySelectorAll('[data-kept]')].map((mark) => mark.closest('[data-testid]')!.getAttribute('data-testid'));
const signIn = (sub: string | null) => act(async () => { setIdentityToken(null); personLeft(); if (sub) setIdentityToken(`${btoa('{}')}.${btoa(JSON.stringify({iss: 'i', sub}))}.s`); });
const failed = () => waitFor(() => expect(sent.length).toBeGreaterThan(0)).then(() => settle());
/** The browser asks by its own event, the Mac app when something is still unsaved. */
const closing = () => [!window.dispatchEvent(new Event('beforeunload', {cancelable: true})), openPageIds().some(pageHasUnsavedEdits)].map((asks) => asks ? 'asks' : 'closes').join(' ');
const stored = () => waitFor(() => expect(closing()).toBe('closes closes'));

let stops: (() => void)[];
const connect = (url: string) => {
  client = new HttpDataClient(url, undefined, {fetchImpl: fetchImpl as never, getIdentity: () => getIdentityCredential(), createLiveSource: () => ({addEventListener: () => {}, close: () => {}})});
  client.subscribeRows = (_id, listener) => { push = (next) => { rows = next; listener(next); }; return () => {}; };
  stops.push(
    openForProperties(client, true),
    openForUnsaved({library: getServerUrlOverride(), client, show: () => true, name: (id) => rows.find((one) => one.id === id)?.name ?? 'Untitled', offer: () => {}}),
  );
};
/** Another library opens in this window, or the first one again. */
const open = async (url: string | null) => {
  await act(async () => {
    setServerUrlOverride(url);
    stops.splice(1).forEach((stop) => stop());
    connect(url ?? 'http://library.test');
  });
  await show('table');
};
beforeEach(async () => {
  localStorage.clear();
  [answers, rows, sent, sentElsewhere, silent] = ['ok', library(), [], [], []];
  stops = [saveWhenPageCloses()];
  connect('http://library.test');
  view = render(page('table'));
  await screen.findByTestId('text');
});
afterEach(async () => {
  await again();
  await stored();
  stops.forEach((stop) => stop());
  cleanup();
});

it.each<[string, () => void, () => unknown, unknown, unknown]>([
  ['text', () => typeAndLeave('text', 'Mine'), () => field('text').value, 'Mine', 'Mine'],
  ['number', () => typeAndLeave('number', '12'), () => field('number').value, '12', 12],
  ['url', () => typeAndLeave('url', 'https://b.example'), () => field('url').value, 'https://b.example', 'https://b.example'],
  ['person', () => typeAndLeave('person', 'Jon'), () => field('person').value, 'Jon', 'Jon'],
  ['checkbox', () => fireEvent.click(field('checkbox')), () => field('checkbox').checked, true, true],
  ['rating', () => fireEvent.click(cell('rating').querySelectorAll('button')[1]), () => cell('rating').querySelectorAll('[aria-pressed=true]').length, 2, 2],
  ['select', () => { fireEvent.keyDown(cell('select').querySelector('button')!, {key: 'Enter'}); fireEvent.click(screen.getByRole('menuitem', {name: 'Done'})); }, () => cell('select').querySelector('button')!.textContent, 'Done', 'b'],
  ['files', () => fireEvent.click(cell('files').querySelector('button[aria-label="Remove file"]')!), () => cell('files').querySelectorAll('a').length, 0, []],
])('keeps what was put into a %s cell while the library can’t be reached, and saves it when it can', async (id, change, display, expected, saved) => {
  answers = 503;
  change();
  await failed();
  // Rows that arrive meanwhile still have the old value.
  act(() => push([...rows]));
  expect(display()).toBe(expected);
  await show('nothing');
  await show('table');
  expect(display()).toBe(expected);
  expect(closing()).toBe('asks asks');
  await again();
  await stored();
  expect(has()[id]).toEqual(saved);
  expect(display()).toBe(expected);
});

it('keeps a value that was changed on the row’s own page', async () => {
  await show('row');
  answers = 503;
  const input = () => screen.getByRole<HTMLInputElement>('spinbutton', {name: 'Number'});
  fireEvent.change(input(), {target: {value: '12'}});
  fireEvent.blur(input());
  await failed();
  act(() => push([...rows]));
  await show('nothing');
  await show('row');
  expect(input().value).toBe('12');
  await again();
  await stored();
  expect(has().number).toBe(12);
});

it('keeps where a card or bar was dragged to, and saves all of it together', async () => {
  answers = 'offline';
  await act(async () => { await db.setRowProperties('row', {start: '2026-02-01', end: '2026-02-02'}); });
  act(() => push([...rows]));
  expect([shown('start'), shown('end')]).toEqual(['2026-02-01', '2026-02-02']);
  sent.length = 0;
  await again();
  await stored();
  expect(sent.map(({body}) => body.properties)).toEqual([{start: '2026-02-01', end: '2026-02-02'}]);
  expect(has()).toMatchObject({start: '2026-02-01', end: '2026-02-02'});
});

it('keeps a link between two rows, and saves it at both ends', async () => {
  answers = 503;
  await act(async () => { await db.setRowProperty('row', 'before', ['other']); });
  await settle();
  expect(shown('before')).toEqual(['other']);
  await again();
  await stored();
  expect([has().before, has('other').after]).toEqual([['other'], ['row']]);
  expect([shown('before'), shown('after', 'other')]).toEqual([['other'], ['row']]);
});

it('leaves a newer value of somebody else, and offers this one', async () => {
  answers = 503;
  typeAndLeave('text', 'Mine');
  await failed();
  act(() => push(rows.map((one) => one.id === 'row' ? {...one, properties: {...one.properties, text: 'Theirs'}} : one)));
  await again();
  await stored();
  expect(has().text).toBe('Theirs');
  await waitFor(() => expect(field('text').value).toBe('Theirs'));
  const message = await screen.findByText('A change to “Plan” couldn’t be saved');
  await act(async () => { fireEvent.click(within(message.closest<HTMLElement>('[data-toast-id]')!).getByRole('button', {name: 'Try again'})); });
  await waitFor(() => expect(has().text).toBe('Mine'));
  expect(field('text').value).toBe('Mine');
});

it('sends nothing for a cell that was only visited, and never puts an older text back', async () => {
  typeAndLeave('text', 'Mine');
  await waitFor(() => expect(has().text).toBe('Mine'));
  sent.length = 0;
  act(() => push(rows.map((one) => one.id === 'row' ? {...one, properties: {...one.properties, text: 'Theirs'}} : one)));
  for (const id of ['text', 'number', 'url', 'person']) fireEvent.blur(field(id));
  await settle();
  expect(sent).toEqual([]);
  expect(field('text').value).toBe('Theirs');
});

it('marks a value that isn’t valid, and doesn’t try it again', async () => {
  answers = 422;
  typeAndLeave('text', 'Bad');
  await waitFor(() => expect(cell('text').textContent).toContain('Not saved'));
  expect(field('text').value).toBe('Bad');
  await act(async () => { window.dispatchEvent(new Event('online')); });
  await settle(1200);
  expect(sent).toHaveLength(1);
  expect(shown('text')).toBe('Read');
});

it('keeps a new row that couldn’t be added, and adds it once', async () => {
  answers = 503;
  await act(async () => { await db.addRow({start: '2026-03-01'}).catch(() => undefined); });
  await screen.findByText(/wasn’t saved/);
  expect(closing()).toBe('asks asks');
  await again();
  await stored();
  expect(rows.filter((one) => one.properties.start === '2026-03-01')).toHaveLength(1);
  await waitFor(() => expect(db.rows).toHaveLength(4));
});

it('asks about a half-typed cell when a tab closes without a connection, and keeps it', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  answers = 'offline';
  try {
    act(() => field('text').focus());
    expect(closing()).toBe('closes closes');
    fireEvent.change(field('text'), {target: {value: 'Half'}});
    act(() => { expect(closing()).toBe('asks asks'); });
  } finally { online.mockRestore(); }
  await settle();
  expect(field('text').value).toBe('Half');
  await again();
  await stored();
  expect(has().text).toBe('Half');
});

it('tells the Mac app that a cell isn’t saved, until it is', async () => {
  answers = 503;
  fireEvent.change(field('text'), {target: {value: 'Mine'}});
  act(() => field('text').focus());
  await expect(act(() => saveBeforeLeaving())).resolves.toBe('failed');
  // The next time it isn't new any more.
  await expect(act(() => saveBeforeLeaving())).resolves.toBe('failed');
  answers = 'ok';
  await expect(act(() => saveBeforeLeaving())).resolves.toBe('saved');
  expect(has().text).toBe('Mine');
});

it('marks only what isn’t saved, and tries it again when asked', async () => {
  typeAndLeave('number', '4');
  expect(kept()).toEqual([]); // on its way
  await waitFor(() => expect(has().number).toBe(4));
  sent.length = 0;
  answers = 503;
  typeAndLeave('text', 'Mine');
  await waitFor(() => expect(kept()).toEqual(['text']));
  expect(field('text').getAttribute('aria-invalid')).toBe('true');
  expect(cell('card').textContent).toBe('Plan, Not saved');
  answers = 'ok';
  fireEvent.click(within(cell('text')).getByRole('button', {name: 'Not saved. Try again'}));
  await waitFor(() => expect(kept()).toEqual([]));
  expect(has()).toMatchObject({number: 4, text: 'Mine'});
  expect(cell('card').textContent).toBe('Plan');
});

it('marks a value that gets no answer, and saves the last one of several', async () => {
  answers = 'silent';
  typeAndLeave('text', 'One');
  await settle(2200);
  expect(kept()).toEqual(['text']);
  typeAndLeave('text', 'Two');
  await again();
  await stored();
  expect(has().text).toBe('Two');
  expect(field('text').value).toBe('Two');
});

it('says so, once, when a value that was kept is refused later', async () => {
  answers = 503;
  typeAndLeave('text', 'Mine');
  fireEvent.click(field('checkbox'));
  await waitFor(() => expect(kept()).toEqual(['text', 'checkbox']));
  answers = 403;
  await act(async () => { window.dispatchEvent(new Event('online')); });
  await waitFor(() => expect(cell('text').textContent).toContain('Not saved'));
  await screen.findByText('A change to “Plan” couldn’t be saved');
  expect([kept(), field('text').value, shown('text'), shown('checkbox')]).toEqual([[], 'Mine', 'Read', undefined]);
  sent.length = 0;
  await act(async () => { window.dispatchEvent(new Event('online')); });
  await settle(1200);
  expect(sent).toEqual([]);
});

it('keeps a drag whole when somebody else has changed one end of it', async () => {
  answers = 503;
  await act(async () => { await db.setRowProperties('row', {start: '2026-02-01', end: '2026-02-02'}); });
  put('row', {end: '2026-05-05'});
  await again();
  await stored();
  expect(has()).toMatchObject({start: '2026-01-01', end: '2026-05-05'});
  await screen.findByText('A change to “Plan” couldn’t be saved');
});

it('never shows or saves a value for somebody else', async () => {
  stops.push(openForProperties(client, false));
  await signIn('ana');
  answers = 503;
  typeAndLeave('text', 'Mine');
  await waitFor(() => expect(kept()).toEqual(['text']));
  await signIn('ben');
  answers = 'ok';
  await act(async () => { window.dispatchEvent(new Event('online')); });
  await settle();
  expect([shown('text'), field('text').value, has().text, kept()]).toEqual(['Read', 'Read', 'Read', []]);
  await signIn('ana');
  await waitFor(() => expect(has().text).toBe('Mine'));
  await signIn(null);
});

it('saves a cell that is still being typed in when its view goes away', async () => {
  act(() => field('number').focus());
  fireEvent.change(field('number'), {target: {value: '7'}});
  await show('nothing');
  await waitFor(() => expect(has().number).toBe(7));
});

it('says that a row can’t be added, and doesn’t keep it, when that isn’t allowed', async () => {
  answers = 403;
  await act(async () => { await db.addRow(); });
  await screen.findByText('You don’t have permission to do this here.');
  expect(closing()).toBe('closes closes');
});

const drag = {before: ['other'], start: '2026-02-01', end: '2026-02-02'};
it.each<[string, () => void, Record<string, unknown>, 'ok' | 'silent' | number]>([
  ['a text', () => typeAndLeave('text', 'Mine'), {text: 'Mine'}, 'ok'],
  ['a link', () => void db.setRowProperty('row', 'before', ['other']), {before: ['other']}, 'silent'],
  ['a drag', () => void db.setRowProperties('row', drag), drag, 'silent'],
  ['a drag', () => void db.setRowProperties('row', drag), drag, 'ok'],
  ['a drag', () => void db.setRowProperties('row', drag), drag, 403],
])('keeps %s for the library it was made in, when another one opens meanwhile', async (_, change, expected, then) => {
  const messages = () => [...document.querySelectorAll('[data-toast-id]')].map((one) => one.textContent);
  const before = messages();
  answers = 'silent';
  act(change);
  await settle(300);
  await open('http://second.test');
  if (then !== 'silent') {
    answers = then;
    silent.splice(0).forEach((done) => done());
  }
  await settle(then === 'silent' ? 2200 : 300);
  expect(sentElsewhere).toEqual([]);
  expect(db.rows).toEqual(library());
  expect([kept(), screen.getByTestId('table').textContent, messages().filter((one) => !before.includes(one))]).toEqual([[], expect.not.stringContaining('Not saved'), []]);
  answers = 'ok';
  await open(null);
  await again();
  await stored();
  expect(has()).toMatchObject(expected);
  expect(sentElsewhere).toEqual([]);
});

it('keeps links and a drag for the person who made them, when somebody else signs in meanwhile', async () => {
  stops.push(openForProperties(client, false));
  await signIn('ana');
  answers = 'silent';
  act(() => { void db.setRowProperties('row', drag); void db.setRowProperty('third', 'after', ['other']); });
  await settle(300);
  expect(shown('before')).toEqual(['other']);
  await signIn('ben');
  expect([db.rows, kept()]).toEqual([library(), []]);
  await again(); // the first link arrives now, and what waited for it could go
  await settle(300);
  expect(sent.map(({by}) => by)).toEqual(['ana']);
  expect([shown('start'), shown('after', 'third'), kept()]).toEqual(['2026-01-01', undefined, []]);
  await signIn('ana');
  await stored();
  expect([has(), has('third').after]).toEqual([expect.objectContaining(drag), ['other']]);
  expect(new Set(sent.map(({by}) => by))).toEqual(new Set(['ana']));
  await signIn(null);
});

it('shows a value that was refused only to who typed it', async () => {
  stops.push(openForProperties(client, false));
  await signIn('ana');
  answers = 422;
  typeAndLeave('text', 'Bad');
  await waitFor(() => expect(cell('text').textContent).toContain('Not saved'));
  await signIn('ben');
  expect([field('text').value, cell('text').textContent]).toEqual(['Read', expect.not.stringContaining('Not saved')]);
  await signIn('ana');
  expect(field('text').value).toBe('Bad');
  await signIn(null);
});

it('sends nothing for a cell that shows its value in another way and was only visited', async () => {
  for (const change of [{text: 3, number: '3', url: ' https://a.example ', person: ' Jon '}, {text: ['a'], number: 'three'}]) {
    act(() => push(rows.map((one) => one.id === 'row' ? {...one, properties: {...one.properties, ...change}} : one)));
    for (const id of ['text', 'number', 'url', 'person']) { act(() => field(id).focus()); act(() => field(id).blur()); }
  }
  await settle();
  expect(sent).toEqual([]);
  typeAndLeave('text', 'b');
  await waitFor(() => expect(has().text).toBe('b'));
});

it('shows the latest place, and sends nothing for one that was only looked at', async () => {
  const place = (label: string) => ({lat: 3, lng: 4, label});
  const input = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
  act(() => push(rows.map((one) => one.id === 'row' ? {...one, properties: {...one.properties, place: place('New')}} : one)));
  fireEvent.click(cell('place').querySelector('button')!);
  for (const name of ['Latitude', 'Longitude', 'Label', 'Address']) { act(() => input(name).focus()); act(() => input(name).blur()); }
  act(() => push(rows.map((one) => one.id === 'row' ? {...one, properties: {...one.properties, place: place('Newer')}} : one)));
  act(() => input('Latitude').focus());
  act(() => input('Latitude').blur());
  await settle();
  expect([sent, input('Latitude').value, input('Label').value]).toEqual([[], '3', 'Newer']);
  fireEvent.change(input('Address'), {target: {value: 'Here'}});
  fireEvent.blur(input('Address'));
  await waitFor(() => expect(has().place).toEqual({...place('Newer'), address: 'Here'}));
});

it('says once that a value can’t be saved when its row is gone from the table', async () => {
  answers = 404;
  typeAndLeave('text', 'Mine');
  const message = await screen.findByText('A change to “Plan” couldn’t be saved');
  expect(within(message.closest<HTMLElement>('[data-toast-id]')!).queryByRole('button', {name: 'Try again'})).toBeNull();
  await stored();
  const tries = sent.length;
  await act(async () => { window.dispatchEvent(new Event('online')); });
  await settle(1200);
  expect([sent.length, field('text').value, kept()]).toEqual([tries, 'Read', []]);
  expect(screen.getAllByText('A change to “Plan” couldn’t be saved')).toHaveLength(1);
});
