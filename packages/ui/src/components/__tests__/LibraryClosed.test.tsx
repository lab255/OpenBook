import {act, cleanup, render, screen, within} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {HttpDataClient, type PageMeta} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import {HOME_PAGE_ID} from '@/lib/homePage';
import {LibraryClosedProvider, useLibraryClosed} from '@/lib/libraryClosed';
import {registerPageDocActions} from '@/lib/pageDocActions';
import {ConfirmProvider} from '@/providers/ConfirmProvider';
import {I18nProvider, useNavigation} from '@/providers';
import {NavigationProvider} from '@/providers/NavigationProvider';
import {PlatformCapabilitiesProvider} from '@/providers/PlatformCapabilitiesProvider';

const h = vi.hoisted(() => ({
  account: null as null | {activeAccountId: string; accounts: Array<{id: string; subject: string}>},
}));
vi.mock('@/providers/AccountProvider', async (original) => ({...await original<object>(), useOptionalAccount: () => h.account}));
/** The start page welcomes only to a library without pages. */
function Home() {
  return <div>{useNavigation().pages.length ? 'Home' : 'Welcome'}</div>;
}
vi.mock('@/screens', () => ({
  PaneDocument: ({pageId}: {pageId: string}) => <div>Page {pageId}</div>,
  HomeScreen: () => <Home />,
  TrashScreen: () => <div>Trash</div>,
}));
import DocumentArea from '../DocumentArea';
import HomeButton from '../HomeButton';
import {LibraryClosed} from '../LibraryClosed';
import LibraryNavigationTree from '../LibraryNavigationTree';
import {SplitPane} from '../SplitPane';

const TITLE = 'This library isn’t accepting your sign-in';
const REASON = 'It only accepts sign-ins for a different web address, and that can only be changed on the computer that holds the library.';
const b64 = (value: object): string => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const identity = (sub: string, aud?: string) => `${b64({alg: 'EdDSA', typ: 'JWT'})}.${b64({iss: 'https://account.example', sub, aud})}.sig`;

const PAGE = {id: 'p1', name: 'Reading list', parentId: null, listed: true, properties: {}} as unknown as PageMeta;

/** Without the style sheet that a scroll area brings. */
const said = (element: HTMLElement) => element.textContent.replace(/^\[data-.*\}/, '');

/** A library with one page that takes only sign-ins for its address, until that is changed
 *  where it is. Somebody without a sign-in sees no page. */
function library({jws = identity('mira'), url = 'https://books.example', body = {error: 'identity rejected: wrong-audience'} as object, strict = true, tabs = false, app = false} = {}) {
  const changes: object[] = [];
  const server = {strict, jws};
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    if (init.method === 'PUT') {
      changes.push(JSON.parse(String(init.body)) as object);
      return Response.json({});
    }
    const signedIn = new Headers(init.headers).has('X-OpenBook-Identity');
    const {pathname} = new URL(input, 'http://here');
    if ('code' in body || (server.strict && signedIn)) return Response.json(body, {status: 401});
    if (pathname === '/api/pages/gone') return Response.json({error: 'not found'}, {status: 404});
    return Response.json(pathname === '/api/pages' ? signedIn ? [PAGE] : [] : {});
  };
  const client = new HttpDataClient(url, undefined, {
    fetchImpl: fetchImpl as never,
    getIdentity: () => ({jws: server.jws || undefined}),
    createLiveSource: () => ({addEventListener: () => undefined, close: () => undefined}) as never,
  });
  /** What stood in the page area at any time, each once. */
  const seen: string[] = [];
  let navigation!: ReturnType<typeof useNavigation>;
  function Window() {
    const {covers} = useLibraryClosed();
    navigation = useNavigation();
    return <>
      <nav><HomeButton /><LibraryNavigationTree /></nav>
      {!covers && <LibraryClosed />}
      <main ref={(main) => { const text = main && said(main); if (text && !seen.includes(text)) seen.push(text); }} key={Math.random()}><DocumentArea /></main>
      <SplitPane />
    </>;
  }
  const platform = {...(tabs ? {tabs: {inWindow: true, openWindow: () => undefined} as never} : {}), ...(app ? {serverControls: {} as never} : {})};
  const view = () => <PlatformCapabilitiesProvider value={platform}><I18nProvider><DataProvider client={client}><NavigationProvider><ConfirmProvider><LibraryClosedProvider><Window /></LibraryClosedProvider></ConfirmProvider></NavigationProvider></DataProvider></I18nProvider></PlatformCapabilitiesProvider>;
  const {rerender} = render(view());
  return {client, changes, server, seen, again: () => rerender(view()), open: (id: string) => act(async () => navigation.selectPage(id)), nav: () => navigation};
}
const read = (client: HttpDataClient) => act(async () => { await client.listPages().catch(() => undefined); });
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
/** The library was changed where it is, and somebody asks it again. */
const opens = async ({server, client}: Pick<ReturnType<typeof library>, 'server' | 'client'>) => {
  server.strict = false;
  await read(client);
};
const title = () => screen.queryByRole('heading')?.textContent;
const area = () => said(screen.getByRole('main'));
const offersPages = () => screen.queryAllByRole('button', {name: /New page|New database|Templates/}).length > 0;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  h.account = {activeAccountId: 'a', accounts: [{id: 'a', subject: 'https://account.example#mira'}, {id: 'b', subject: 'https://account.example#firm'}]};
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('stands in place of the start page, and offers nothing that only the library’s computer can do', async () => {
  const {changes, seen} = library();
  await settle();
  expect(title()).toBe(TITLE);
  expect(area()).toBe(`${TITLE}${REASON}`);
  expect(within(screen.getByRole('main')).queryByRole('button')).toBeNull();
  expect(offersPages()).toBe(false);
  expect(changes).toEqual([]);
  expect(seen).not.toContain('Welcome');
});

it('also when the library was opened before the sign-in arrived', async () => {
  const {client, server} = library({jws: ''});
  await settle();
  expect(area()).toBe('Welcome');
  server.jws = identity('mira');
  await read(client);
  expect(title()).toBe(TITLE);
  expect(offersPages()).toBe(false);
  await opens({server, client});
  expect(screen.queryByText(TITLE)).toBeNull();
});

it('leaves a page that is open where it is, and says so above it', async () => {
  const {client, server, open} = library({strict: false});
  await settle();
  expect(area()).toBe('Page p1');
  server.strict = true;
  await read(client);
  expect(area()).toBe('Page p1');
  expect(screen.getByRole('status').textContent).toBe(`${TITLE}${REASON}`);
  expect(offersPages()).toBe(false);
  await opens({server, client});
  expect(screen.queryByRole('status')).toBeNull();

  server.strict = true;
  await read(client);
  await open(HOME_PAGE_ID);
  expect(area()).toContain(TITLE);
  await open('p1'); // it would have to be loaded again, which is refused
  expect(area()).toContain(TITLE);
});

it('leaves everything open that is beside the start page or in another tab', async () => {
  const {client, server, open, nav} = library({strict: false, tabs: true});
  await settle();
  await act(async () => nav().openInNew('p2', 'tab'));
  await open(HOME_PAGE_ID);
  await act(async () => nav().openInSplit('gone')); // the library doesn't have it any more
  const confirmLeave = vi.fn(async () => false);
  const done = registerPageDocActions('gone', {exportKinds: [], runExport: () => undefined, conflict: {exportLocal: async () => undefined, confirmLeave}});
  const before = {tabs: nav().tabs, panes: nav().panes};
  expect(before.tabs).toHaveLength(2);
  const beside = screen.getByText('Page gone');
  server.strict = true;
  await read(client);
  expect(area()).toContain(TITLE);
  await opens({server, client});
  expect(area()).toBe('Home');
  expect(screen.getByText('Page gone')).toBe(beside); // with what was typed there
  expect({tabs: nav().tabs, panes: nav().panes}).toEqual(before);
  expect(confirmLeave).not.toHaveBeenCalled();
  done();
});

it('marks no start page while it isn’t shown', async () => {
  const {client, server, open} = library({strict: false});
  await settle();
  await open(HOME_PAGE_ID);
  const home = () => within(screen.getByRole('navigation')).getByRole('button', {name: 'Home'}).className;
  const marked = home();
  server.strict = true;
  await read(client);
  expect(home()).not.toBe(marked);
  await opens({server, client});
  expect(home()).toBe(marked);
});

it.each([
  ['this computer’s own library', {url: '', app: true}, true],
  // Nothing says so here, but nobody can add a page to a library that lets them in for nothing.
  ['a sign-in that was refused for another reason', {body: {error: 'identity rejected: expired'}}, false],
  ['nobody', {jws: ''}, true],
])('is not there for %s', async (_who, options, offers) => {
  const {client} = library(options);
  await read(client);
  await settle();
  expect(screen.queryByText(TITLE)).toBeNull();
  expect(offersPages()).toBe(offers);
});

it('says that an address is only for apps, also to somebody without an account', async () => {
  h.account = null;
  library({jws: '', url: 'http://localhost:4319', body: {error: 'no', code: 'agent-token-required'}});
  await settle();
  expect(area()).toBe('This address is only for appsIf it belongs to this computer, choose this computer’s library in the library menu.');
  expect(within(screen.getByRole('main')).queryByRole('button')).toBeNull();
  expect(offersPages()).toBe(false);
});

it('is not there for anybody but the person who was refused', async () => {
  const {again} = library();
  await settle();
  expect(title()).toBe(TITLE);
  h.account = {...h.account!, activeAccountId: 'b'};
  again();
  expect(screen.queryByText(TITLE)).toBeNull();
  h.account = null;
  again();
  expect(screen.queryByText(TITLE)).toBeNull();
});
