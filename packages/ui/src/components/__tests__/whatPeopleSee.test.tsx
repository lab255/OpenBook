import type {PropsWithChildren} from 'react';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {setIdentityToken, type DataClient, type InstanceInfo, type PageMeta} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import {personLeft} from '@/lib/person';
import {setHistoryTarget} from '@/lib/historyPane';
import {setReviewTarget} from '@/lib/reviewPane';
import {ConfirmProvider, HudProvider, I18nProvider, PlatformCapabilitiesProvider, PreferencesProvider, useHud} from '@/providers';
import {registerPageDocActions} from '@/lib/pageDocActions';
import {matchShortcut, SHORTCUTS} from '@/lib/shortcuts';
import {assetBridge} from '@/lib/assetBridge';
import {AssetBridgeHost} from '../AssetBridgeHost';
import GlobalShortcuts from '../GlobalShortcuts';
import {HistoryPaneBody} from '../history/HistoryPaneBody';
import HomeScreen from '@/screens/HomeScreen';
import LibraryNavigationTree from '../LibraryNavigationTree';
import PageActionsCluster from '../PageActionsCluster';
import {PageMenu, PageMenuItems} from '../PageContextMenu';
import {PageHeaderControls} from '../PageHeaderControls';
import {ReviewPaneBody} from '../review/ReviewPaneBody';
import SettingsPanel from '../SettingsPanel';
import SideNav from '../SideNav';
import TrashDialog from '../TrashDialog';
import {ContextMenu, ContextMenuContent, ContextMenuTrigger} from '../ui/context-menu';
import {TooltipProvider} from '../ui/tooltip';
import {useAppCommands} from '../useAppCommands';

/**
 * What each kind of person is offered, everywhere at once. Something new in a menu changes a
 * list here: decide who can do it, and give it that rule (lib/rights.ts).
 */
const h = vi.hoisted(() => ({toast: vi.fn(), nav: {} as Record<string, unknown>}));
vi.mock('@/components/ui/toast', async (original) => ({...await original<object>(), showToast: h.toast}));
vi.mock('@/providers/NavigationProvider', async (original) => ({...await original<object>(), useNavigation: () => h.nav}));
vi.mock('@/components/LibrarySelectMenu', () => ({default: () => null}));
vi.mock('@/components/ProfileMenu', () => ({default: () => null}));
vi.mock('@/components/OnboardingNudge', () => ({default: () => null}));
vi.mock('@/components/SidebarSections', () => ({SuggestedNav: () => null}));
vi.mock('@/components/FavoritesNav', () => ({default: () => null}));
vi.mock('@/lib/useOpenAddress', () => ({useOpenAddress: () => ({publishedHost: null, siteVisibility: null})}));

// Eight people one after another take a while on a busy machine.
vi.setConfig({testTimeout: 30_000});

const PAGE = {id: 'p1', name: 'Garden plan', parentId: null, listed: true, properties: {}} as unknown as PageMeta;
type Person = 'visitor' | 'stranger' | 'stranger who edits this page' | 'reader' | 'reader who edits this page' | 'connected computer' | 'admin' | 'owner';
const PEOPLE: Person[] = ['visitor', 'stranger', 'stranger who edits this page', 'reader', 'reader who edits this page', 'connected computer', 'admin', 'owner'];
const ROLE = {visitor: null, stranger: null, 'stranger who edits this page': null, reader: 'viewer', 'reader who edits this page': 'viewer', 'connected computer': null, admin: 'admin', owner: 'owner'} as const;
const edits = (who: Person) => who.endsWith('who edits this page') || who === 'connected computer' || who === 'admin' || who === 'owner';

const token = (sub: string) => `${btoa('{"alg":"EdDSA"}')}.${btoa(JSON.stringify({iss: 'i', sub}))}.s`;

function library(who: Person, {versions = [] as object[], suggestions = [] as object[], comments = [] as object[], trash = [] as object[]} = {}): DataClient {
  // A page's public isn't shown what others say about it, except by an older server.
  const review = (all: object[]) => async () => {
    if ((who === 'visitor' || who === 'stranger') && !suggestions.length) throw new Error('OpenBook request failed (403 Forbidden)');
    return all;
  };
  const known: Record<string, unknown> = {
    connectionBaseUrl: 'https://books.example',
    getInstanceInfo: async () => ({
      claimed: true, ownerSubject: who === 'visitor' ? null : 'i#owner', guestAccess: 'read', youRole: ROLE[who],
      // One of the owner's: it changes every page, and manages nothing.
      ...(who === 'connected computer' && {device: {everyPage: true, member: true}}),
      you: who === 'connected computer' ? {kind: 'user', verifiedVia: 'device', subject: 'i#owner'} : who === 'visitor' ? {kind: 'guest', verifiedVia: 'guest'} : {kind: 'user', verifiedVia: 'jws', subject: `i#${who}`},
    }) as unknown as InstanceInfo,
    getMyPageAccess: async () => ({edit: edits(who)}),
    getPage: async () => ({...PAGE, data: {}, properties: {'sys:owner': 'Mira'}}),
    getPageVisibility: async () => null,
    listVersions: async () => versions,
    listSuggestions: review(suggestions),
    listComments: review(comments),
    listBacklinks: async () => [],
    listTrash: async () => trash,
  };
  // Whatever else is asked is about something that no list here shows.
  return new Proxy(known, {get: (_, name) => name in known ? known[name as string]
    : String(name).startsWith('subscribe') ? () => () => undefined : String(name) === 'then' ? undefined : async () => { throw new Error(`no ${String(name)}`); }}) as unknown as DataClient;
}

const app = (client: DataClient, children: React.ReactNode) => (
  <PlatformCapabilitiesProvider value={{}}><I18nProvider><DataProvider client={client}><HudProvider><PreferencesProvider><ConfirmProvider><TooltipProvider>{children}</TooltipProvider></ConfirmProvider></PreferencesProvider></HudProvider></DataProvider></I18nProvider></PlatformCapabilitiesProvider>
);
async function show(who: Person, children: React.ReactNode, has: Parameters<typeof library>[1] = {}) {
  setIdentityToken(who === 'visitor' || who === 'connected computer' ? null : token(who));
  const view = render(app(library(who, has), children));
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  return view;
}
/** What a screen reader calls it. */
const nameOf = (element: Element) => element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '';
const names = (elements: Element[]) => elements.map(nameOf).join(' · ');
const buttons = (root: HTMLElement) => names(within(root).queryAllByRole('button'));

function Menu({children}: PropsWithChildren) {
  return <ContextMenu><ContextMenuTrigger asChild><button type="button">open</button></ContextMenuTrigger><ContextMenuContent>{children}</ContextMenuContent></ContextMenu>;
}
async function menu(who: Person, items: React.ReactNode): Promise<string> {
  // The page is open, so what somebody may do with it is known before a menu is opened.
  await show(who, <><Menu>{items}</Menu><PageHeaderControls pageId="p1" /></>);
  fireEvent.contextMenu(screen.getByRole('button', {name: 'open'}));
  return names([...document.querySelectorAll('[role^="menuitem"]')]);
}
let seen: Record<string, string> = {};
/** The same for each, unless it says otherwise. */
async function everybody(list: (who: Person) => Promise<string>): Promise<Record<string, string>> {
  seen = {};
  for (const who of PEOPLE) { seen[who] = await list(who); cleanup(); setIdentityToken(null); personLeft(); }
  return seen;
}

beforeEach(() => {
  localStorage.clear();
  const nothing = vi.fn();
  h.toast.mockClear();
  h.nav = {
    pages: [PAGE], panes: [{pageId: 'p1'}], currentPageId: 'p1', primaryPageId: 'p1', loading: false, asVisitor: false, inWindowTabs: true, splitOpen: false, canGoBack: false, canGoForward: false,
    pageLabel: () => 'Garden plan', openInNew: nothing, openInSplit: nothing, closeSplit: nothing, selectPage: nothing, selectPageInPane: nothing, reload: nothing,
    createPage: vi.fn(async () => 'new'), createDatabasePage: nothing, createSubpage: nothing, duplicatePage: nothing, deletePage: nothing, renamePage: nothing, movePage: nothing, goBack: nothing, goForward: nothing,
  };
});
let actions: (() => void) | undefined;
beforeEach(() => { actions = registerPageDocActions('p1', {exportKinds: ['md'], runExport: async () => undefined} as never) as unknown as () => void; });
afterEach(() => { cleanup(); actions?.(); setIdentityToken(null); personLeft(); setHistoryTarget(null as never); setReviewTarget(null as never); });

describe('each kind of person is offered what they can do', () => {
  it('in the sidebar', async () => {
    expect(await everybody(async (who) => buttons((await show(who, <SideNav />)).container))).toMatchInlineSnapshot(`
      {
        "admin": "Home · SearchCtrlK · SettingsCtrl, · Trash · Templates · New database · New page · Add subpage · More actions",
        "connected computer": "Home · SearchCtrlK · SettingsCtrl, · Trash · Templates · New database · New page · Add subpage · More actions",
        "owner": "Home · SearchCtrlK · SettingsCtrl, · Trash · Templates · New database · New page · Add subpage · More actions",
        "reader": "Home · SearchCtrlK · SettingsCtrl, · Trash · More actions",
        "reader who edits this page": "Home · SearchCtrlK · SettingsCtrl, · Trash · More actions",
        "stranger": "Home · SearchCtrlK · SettingsCtrl, · Trash · More actions",
        "stranger who edits this page": "Home · SearchCtrlK · SettingsCtrl, · Trash · More actions",
        "visitor": "Home · SearchCtrlK · SettingsCtrl, · More actions",
      }
    `);
  });

  it('in the menu of a page in the sidebar', async () => {
    expect(await everybody((who) => menu(who, <PageMenuItems pageId="p1" />))).toMatchInlineSnapshot(`
      {
        "admin": "Add to favorites · Rename · Duplicate · Move to… · Copy link · Open in new tab · Open in new window · Open in split view · Add subpage · Add database · Move to trash",
        "connected computer": "Add to favorites · Rename · Duplicate · Move to… · Copy link · Open in new tab · Open in new window · Open in split view · Add subpage · Add database · Move to trash",
        "owner": "Add to favorites · Rename · Duplicate · Move to… · Copy link · Open in new tab · Open in new window · Open in split view · Add subpage · Add database · Move to trash",
        "reader": "Add to favorites · Copy link · Open in new tab · Open in new window · Open in split view",
        "reader who edits this page": "Add to favorites · Rename · Move to… · Copy link · Open in new tab · Open in new window · Open in split view · Move to trash",
        "stranger": "Add to favorites · Copy link · Open in new tab · Open in new window · Open in split view",
        "stranger who edits this page": "Add to favorites · Rename · Move to… · Copy link · Open in new tab · Open in new window · Open in split view · Move to trash",
        "visitor": "Add to favorites · Copy link · Open in new tab · Open in new window · Open in split view",
      }
    `);
  });

  it('in the menu of the open page', async () => {
    expect(await everybody((who) => menu(who, <PageMenu pageId="p1" menu="context" />))).toMatchInlineSnapshot(`
      {
        "admin": "Add to favorites · Rename · Duplicate · Move to… · Share · Open in new tab · Open in new window · Open in split view · Add subpage · Add database · Full widthCtrl. · Customise page · Dataflow view · Review suggestions & comments · Version history · Present · Export · Move to trash",
        "connected computer": "Add to favorites · Rename · Duplicate · Move to… · Share · Open in new tab · Open in new window · Open in split view · Add subpage · Add database · Full widthCtrl. · Customise page · Dataflow view · Review suggestions & comments · Version history · Present · Export · Move to trash",
        "owner": "Add to favorites · Rename · Duplicate · Move to… · Share · Open in new tab · Open in new window · Open in split view · Add subpage · Add database · Full widthCtrl. · Customise page · Dataflow view · Review suggestions & comments · Version history · Present · Export · Move to trash",
        "reader": "Add to favorites · Share · Open in new tab · Open in new window · Open in split view · Dataflow view · Review suggestions & comments · Version history · Present · Export",
        "reader who edits this page": "Add to favorites · Rename · Move to… · Share · Open in new tab · Open in new window · Open in split view · Full widthCtrl. · Customise page · Dataflow view · Review suggestions & comments · Version history · Present · Export · Move to trash",
        "stranger": "Add to favorites · Open in new tab · Open in new window · Open in split view · Dataflow view · Version history · Present · Export",
        "stranger who edits this page": "Add to favorites · Rename · Move to… · Open in new tab · Open in new window · Open in split view · Full widthCtrl. · Customise page · Dataflow view · Review suggestions & comments · Version history · Present · Export · Move to trash",
        "visitor": "Add to favorites · Open in new tab · Open in new window · Open in split view · Dataflow view · Version history · Present · Export",
      }
    `);
  });

  it('in the header of a page', async () => {
    expect(await everybody(async (who) => buttons((await show(who, <PageActionsCluster pageId="p1" />)).container))).toMatchInlineSnapshot(`
      {
        "admin": "Present · Share · Copy link · Add to favorites · Page actions",
        "connected computer": "Present · Share · Copy link · Add to favorites · Page actions",
        "owner": "Present · Share · Copy link · Add to favorites · Page actions",
        "reader": "Present · Share · Copy link · Add to favorites · Page actions",
        "reader who edits this page": "Present · Share · Copy link · Add to favorites · Page actions",
        "stranger": "Present · Copy link · Add to favorites · Page actions",
        "stranger who edits this page": "Present · Copy link · Add to favorites · Page actions",
        "visitor": "Present · Copy link · Add to favorites · Page actions",
      }
    `);
    expect(await everybody(async (who) => buttons((await show(who, <PageHeaderControls pageId="p1" />)).container))).toMatchInlineSnapshot(`
      {
        "admin": "Customise page · Review suggestions & comments · Set owner · Verify · Linked references — No backlinks · Add cover · More actions · More actions",
        "connected computer": "Customise page · Review suggestions & comments · Set owner · Verify · Linked references — No backlinks · Add cover · More actions · More actions",
        "owner": "Customise page · Review suggestions & comments · Set owner · Verify · Linked references — No backlinks · Add cover · More actions · More actions",
        "reader": "Review suggestions & comments · Linked references — No backlinks · More actions",
        "reader who edits this page": "Customise page · Review suggestions & comments · Set owner · Verify · Linked references — No backlinks · Add cover · More actions · More actions",
        "stranger": "Linked references — No backlinks · More actions",
        "stranger who edits this page": "Customise page · Review suggestions & comments · Set owner · Verify · Linked references — No backlinks · Add cover · More actions · More actions",
        "visitor": "Linked references — No backlinks · More actions",
      }
    `);
  });

  it('at Home, in an empty library and in one with pages', async () => {
    const home = async (who: Person) => buttons((await show(who, <HomeScreen />)).container).replace(/ · 📄.*/, '');
    expect(await everybody(home)).toMatchInlineSnapshot(`
      {
        "admin": "Customize Home · New page · New database · Bring your content · Search",
        "connected computer": "Customize Home · New page · New database · Search",
        "owner": "Customize Home · New page · New database · Bring your content · Search",
        "reader": "Customize Home · Search",
        "reader who edits this page": "Customize Home · Search",
        "stranger": "Customize Home · Search",
        "stranger who edits this page": "Customize Home · Search",
        "visitor": "Customize Home · Search",
      }
    `);
    h.nav.pages = [];
    expect(await everybody(home)).toMatchInlineSnapshot(`
      {
        "admin": "Customize Home · New page · Start from a template · Explore the sample document · Bring your content",
        "connected computer": "Customize Home · New page · Start from a template · Explore the sample document",
        "owner": "Customize Home · New page · Start from a template · Explore the sample document · Bring your content",
        "reader": "Customize Home",
        "reader who edits this page": "Customize Home",
        "stranger": "Customize Home",
        "stranger who edits this page": "Customize Home",
        "visitor": "Customize Home",
      }
    `);
  });

  it('in the trash', async () => {
    expect(await everybody(async (who) => {
      await show(who, <TrashDialog />, {trash: [{...PAGE, deletedAt: '2026-01-01T00:00:00Z'}]});
      if (!screen.queryByRole('button', {name: 'Trash'})) return '';
      await act(async () => { fireEvent.click(screen.getByRole('button', {name: 'Trash'})); });
      return buttons(screen.getByRole('dialog'));
    })).toMatchInlineSnapshot(`
      {
        "admin": "Restore Garden plan · Delete Garden plan forever · Empty trash · Close",
        "connected computer": "Restore Garden plan · Close",
        "owner": "Restore Garden plan · Delete Garden plan forever · Empty trash · Close",
        "reader": "Close",
        "reader who edits this page": "Restore Garden plan · Delete Garden plan forever · Close",
        "stranger": "Close",
        "stranger who edits this page": "Restore Garden plan · Delete Garden plan forever · Close",
        "visitor": "Close",
      }
    `);
  });

  it('in the command palette', async () => {
    let commands: string[] = [];
    function Palette() { commands = useAppCommands().filter(({searchOnly}) => !searchOnly).map(({title}) => title); return null; }
    expect(await everybody(async (who) => { await show(who, <Palette />); return commands.join(' · '); })).toMatchInlineSnapshot(`
      {
        "admin": "New page · New database · New from template · Import content · Ask the assistant · Explore the sample document · Toggle sidebar · Toggle full width · Switch to dark mode · Dataflow view · Customise page · Review suggestions & comments · Page graph · Linked references · Version history · Present: full screen · Present: presenter view · Split view · Go back · Go forward · Add to favorites · Share this page · Open settings · Open trash",
        "connected computer": "New page · New database · New from template · Explore the sample document · Toggle sidebar · Toggle full width · Switch to dark mode · Dataflow view · Customise page · Review suggestions & comments · Page graph · Linked references · Version history · Present: full screen · Present: presenter view · Split view · Go back · Go forward · Add to favorites · Share this page · Open settings · Open trash",
        "owner": "New page · New database · New from template · Import content · Ask the assistant · Explore the sample document · Toggle sidebar · Toggle full width · Switch to dark mode · Dataflow view · Customise page · Review suggestions & comments · Page graph · Linked references · Version history · Present: full screen · Present: presenter view · Split view · Go back · Go forward · Add to favorites · Share this page · Open settings · Open trash",
        "reader": "Toggle sidebar · Switch to dark mode · Dataflow view · Review suggestions & comments · Page graph · Linked references · Version history · Present: full screen · Present: presenter view · Split view · Go back · Go forward · Add to favorites · Share this page · Open settings · Open trash",
        "reader who edits this page": "Toggle sidebar · Toggle full width · Switch to dark mode · Dataflow view · Customise page · Review suggestions & comments · Page graph · Linked references · Version history · Present: full screen · Present: presenter view · Split view · Go back · Go forward · Add to favorites · Share this page · Open settings · Open trash",
        "stranger": "Toggle sidebar · Switch to dark mode · Dataflow view · Page graph · Linked references · Version history · Present: full screen · Present: presenter view · Split view · Go back · Go forward · Add to favorites · Open settings · Open trash",
        "stranger who edits this page": "Toggle sidebar · Toggle full width · Switch to dark mode · Dataflow view · Customise page · Review suggestions & comments · Page graph · Linked references · Version history · Present: full screen · Present: presenter view · Split view · Go back · Go forward · Add to favorites · Open settings · Open trash",
        "visitor": "Toggle sidebar · Switch to dark mode · Dataflow view · Page graph · Linked references · Version history · Present: full screen · Present: presenter view · Split view · Go back · Go forward · Add to favorites · Open settings",
      }
    `);
  });

  it('in Settings, by its list and by the palette alike', async () => {
    let commands: string[] = [];
    function Palette() { commands = useAppCommands().filter(({id}) => id.startsWith('settings-')).map(({title}) => title.replace(/^Settings: /, '')); return null; }
    const tabs = await everybody(async (who) => {
      const {container} = await show(who, <><Palette /><SettingsPanel tab="general" onTabChange={() => undefined} mode="modal" onModeChange={() => undefined} onClose={() => undefined} /></>);
      const list = [...container.querySelectorAll('[data-settings-tab]')].map((tab) => tab.textContent);
      expect(new Set(commands)).toEqual(new Set(list));
      // No heading over an empty group.
      for (const heading of ['Preferences', 'You', 'Library', 'Advanced']) {
        const group = within(container.querySelector('nav')!).queryByText(heading)?.parentElement;
        expect(!group || !!group.querySelector('[data-settings-tab]'), heading).toBe(true);
      }
      return list.join(' · ');
    });
    expect(tabs).toMatchInlineSnapshot(`
      {
        "admin": "General · Appearance · Shortcuts · Profile · Account · Access · AI · Extensions · Backups & data · Libraries & servers · Agents & AI admin · Diagnostics",
        "connected computer": "General · Appearance · Shortcuts · Profile · Account · Libraries & servers · Diagnostics",
        "owner": "General · Appearance · Shortcuts · Profile · Account · Access · AI · Extensions · Backups & data · Libraries & servers · Agents & AI admin · Diagnostics",
        "reader": "General · Appearance · Shortcuts · AI · Profile · Account · Libraries & servers · Diagnostics",
        "reader who edits this page": "General · Appearance · Shortcuts · AI · Profile · Account · Libraries & servers · Diagnostics",
        "stranger": "General · Appearance · Shortcuts · Profile · Account · Libraries & servers · Diagnostics",
        "stranger who edits this page": "General · Appearance · Shortcuts · Profile · Account · Libraries & servers · Diagnostics",
        "visitor": "General · Appearance · Shortcuts · Profile · Account · Libraries & servers · Diagnostics",
      }
    `);
  });
});

describe('what is known only later', () => {
  /** The menu of a page that isn't open, whose access is answered when `say` is called. */
  async function menuOf(edit: boolean) {
    let say!: () => void;
    const client = library('reader');
    const asked = new Promise<{edit: boolean}>((resolve) => { say = () => resolve({edit}); });
    setIdentityToken(token('reader'));
    render(app(new Proxy(client, {get: (target, name, self) => name === 'getMyPageAccess' ? () => asked : Reflect.get(target, name, self) as unknown}), <Menu><PageMenuItems pageId="p1" /></Menu>));
    await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
    fireEvent.contextMenu(screen.getByRole('button', {name: 'open'}));
    return {say: () => act(async () => say()), items: () => names([...document.querySelectorAll('[role^="menuitem"]')])};
  }
  it('in a recording, which only members can have transcribed', async () => {
    expect(await everybody(async (who) => {
      await show(who, <AssetBridgeHost />);
      return assetBridge.canTranscribe() ? 'transcribes' : assetBridge.target()?.notAllowed ? 'says that they can’t' : 'nothing';
    })).toEqual({
      visitor: 'says that they can’t', stranger: 'says that they can’t', 'stranger who edits this page': 'says that they can’t',
      'connected computer': 'says that they can’t',
      reader: 'transcribes', 'reader who edits this page': 'transcribes', admin: 'transcribes', owner: 'transcribes',
    });
  });

  it('a library that can\'t be reached hides neither AI nor its other settings, and lets a recording go on', async () => {
    setIdentityToken(token('stranger'));
    const client = library('stranger');
    const knows = client.getInstanceInfo.bind(client);
    client.getInstanceInfo = async () => { throw new TypeError('Failed to fetch'); };
    let back = (): void => undefined;
    client.subscribeAccess = (listener) => { back = listener; return () => undefined; };
    render(app(client, <><AssetBridgeHost /><SettingsPanel tab="general" onTabChange={() => undefined} mode="modal" onModeChange={() => undefined} onClose={() => undefined} /></>));
    expect([assetBridge.canTranscribe(), assetBridge.target()?.notAllowed]).toEqual([true, false]); // not asked yet
    await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
    const tabs = () => [...document.querySelectorAll('[data-settings-tab]')].map((tab) => tab.getAttribute('data-settings-tab'));
    expect(tabs()).toEqual(expect.arrayContaining(['ai', 'extensions']));
    const before = assetBridge.target();
    expect([assetBridge.canTranscribe(), before?.notAllowed]).toEqual([true, false]);

    client.getInstanceInfo = knows;
    await act(async () => { back(); await new Promise((done) => setTimeout(done, 0)); });
    expect(tabs()).not.toContain('ai');
    expect([assetBridge.canTranscribe(), before?.notAllowed]).toEqual([false, true]);
    // The same one: a recording would take another for another library.
    expect(assetBridge.target()).toBe(before);
  });

  it('shows the items of a menu together, so that none moves', async () => {
    const {say, items} = await menuOf(true);
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(items()).toBe('');
    // Not an empty box, but open: the keyboard is in it.
    expect(menu.style.opacity).toBe('0');
    expect(menu.contains(document.activeElement)).toBe(true);
    await say();
    expect(menu.style.opacity).toBe('');
    expect(items()).toBe('Add to favorites · Rename · Move to… · Copy link · Open in new tab · Open in new window · Open in split view · Move to trash');
  });
  it('and shows them without what it waited for when that takes too long, for as long as the menu is open', async () => {
    const {say, items} = await menuOf(true);
    await waitFor(() => expect(items()).not.toBe(''), {timeout: 3000});
    const shown = 'Add to favorites · Copy link · Open in new tab · Open in new window · Open in split view';
    expect(items()).toBe(shown);
    await say();
    expect(items()).toBe(shown);
  });
  it('offers a page’s comments to somebody it is shared with, once the server has shown them', async () => {
    setReviewTarget('p1');
    await show('stranger', <><PageHeaderControls pageId="p1" /><ReviewPaneBody /></>, {suggestions: [{id: 's1', pageId: 'p1', status: 'open', target: {blockId: 'b1'}, payload: {}, authorName: 'Mira', authorKind: 'human', before: 'a', after: 'b', createdAt: '2026-01-01T00:00:00Z'}]});
    expect(screen.getByRole('button', {name: 'Review suggestions & comments'})).toBeTruthy();
  });
});

it('shows a reader their own part of AI among their preferences', async () => {
  const look = async (who: Person) => {
    const {container} = await show(who, <SettingsPanel tab="ai" onTabChange={() => undefined} mode="modal" onModeChange={() => undefined} onClose={() => undefined} />);
    const group = container.querySelector('[data-settings-tab="ai"]')?.parentElement?.firstElementChild?.textContent;
    const headings = [...container.querySelectorAll('h3, h4, h5')].map((heading) => heading.textContent).filter((text) => text !== 'Settings').join(' · ');
    cleanup(); setIdentityToken(null); personLeft();
    return `${group}: ${headings}`;
  };
  // AI works for no one who isn't a member, so they get the first tab instead.
  expect([await look('reader'), await look('stranger'), await look('visitor')]).toMatchInlineSnapshot(`
    [
      "Preferences: AI · Features",
      "undefined: General · Language · Behavior · Danger zone",
      "undefined: General · Language · Behavior · Danger zone",
    ]
  `);
  expect(await look('admin')).toMatch(/^Library: /);
});

it('says one thing about an empty trash to whoever can’t change the library', async () => {
  const lines = async (who: Person) => {
    await show(who, <TrashDialog />);
    await act(async () => { fireEvent.click(screen.getByRole('button', {name: 'Trash'})); });
    const line = screen.getByText(/^Deleted pages stay here/);
    const said = [line.classList.contains('sr-only'), !!screen.queryByText('Pages you move to the trash appear here.')];
    cleanup(); setIdentityToken(null); personLeft();
    return said;
  };
  expect(await lines('reader')).toEqual([true, true]);
  expect(await lines('admin')).toEqual([false, false]);
});

describe('a shortcut for what somebody can’t do', () => {
  /** Presses the key of every command that has one, and says what came of it. */
  async function press(who: Person): Promise<string> {
    let trash = false;
    let settings = false;
    function Watch() { const {hud} = useHud(); trash = hud.trash.open; settings = hud.settings.open; return null; }
    await show(who, <><GlobalShortcuts /><Watch /></>);
    const said: string[] = [];
    for (const name of ['newPage', 'toggleFullWidth', 'openTrash', 'openSettings'] as const) {
      h.toast.mockClear();
      const combo = SHORTCUTS[name];
      const event = new KeyboardEvent('keydown', {key: combo.key, code: (combo as {code?: string}).code, ctrlKey: true, shiftKey: !!(combo as {shift?: boolean}).shift, altKey: !!(combo as {alt?: boolean}).alt, bubbles: true, cancelable: true});
      expect(matchShortcut(event, combo), name).toBe(true);
      await act(async () => { document.dispatchEvent(event); });
      expect(event.defaultPrevented, name).toBe(true);
      said.push(`${name}: ${(h.toast.mock.calls[0]?.[0] as {message: string} | undefined)?.message ?? 'done'}`);
    }
    said.push(`trash ${trash ? 'open' : 'closed'}, settings ${settings ? 'open' : 'closed'}`);
    return said.join(' · ');
  }
  it('is answered in one line, and never does anything', async () => {
    expect(await everybody(press)).toMatchInlineSnapshot(`
      {
        "admin": "newPage: done · toggleFullWidth: done · openTrash: done · openSettings: done · trash open, settings open",
        "connected computer": "newPage: done · toggleFullWidth: done · openTrash: done · openSettings: done · trash open, settings open",
        "owner": "newPage: done · toggleFullWidth: done · openTrash: done · openSettings: done · trash open, settings open",
        "reader": "newPage: You can’t add or remove pages in this library. · toggleFullWidth: You can only read this page. · openTrash: done · openSettings: done · trash open, settings open",
        "reader who edits this page": "newPage: You can’t add or remove pages in this library. · toggleFullWidth: done · openTrash: done · openSettings: done · trash open, settings open",
        "stranger": "newPage: You can’t add or remove pages in this library. · toggleFullWidth: You can only read this page. · openTrash: done · openSettings: done · trash open, settings open",
        "stranger who edits this page": "newPage: You can’t add or remove pages in this library. · toggleFullWidth: done · openTrash: done · openSettings: done · trash open, settings open",
        "visitor": "newPage: You can’t add or remove pages in this library. · toggleFullWidth: You can only read this page. · openTrash: You can’t add or remove pages in this library. · openSettings: done · trash closed, settings open",
      }
    `);
  });

  it('does nothing until it is known who is here', async () => {
    setIdentityToken(token('admin'));
    const client = library('admin');
    render(app({...client, connectionBaseUrl: 'https://books.example', getInstanceInfo: () => new Promise(() => undefined), getMyPageAccess: () => new Promise(() => undefined)} as unknown as DataClient, <GlobalShortcuts />));
    fireEvent.keyDown(document, {key: SHORTCUTS.newPage.key, ctrlKey: true});
    expect(h.toast).not.toHaveBeenCalled();
    expect(h.nav.createPage).not.toHaveBeenCalled();
  });
});

describe('beside the page', () => {
  const VERSION = {id: 'v1', createdAt: new Date().toISOString(), authorName: 'Mira'};
  it('restores a version only for whoever may change the page', async () => {
    setHistoryTarget('p1');
    expect(await everybody(async (who) => (await show(who, <HistoryPaneBody />)).container.querySelector('[role="listbox"]')!.textContent!)).toMatchInlineSnapshot(`
      {
        "admin": "No saved versions yet.Versions are captured automatically as you edit and save this page.",
        "connected computer": "No saved versions yet.Versions are captured automatically as you edit and save this page.",
        "owner": "No saved versions yet.Versions are captured automatically as you edit and save this page.",
        "reader": "No earlier versions.",
        "reader who edits this page": "No saved versions yet.Versions are captured automatically as you edit and save this page.",
        "stranger": "No earlier versions.",
        "stranger who edits this page": "No saved versions yet.Versions are captured automatically as you edit and save this page.",
        "visitor": "No earlier versions.",
      }
    `);
    expect(await everybody(async (who) => {
      const {container} = await show(who, <HistoryPaneBody />, {versions: [VERSION]});
      const row = container.querySelector('#history-opt-v1')!;
      fireEvent.contextMenu(row);
      const inMenu = names([...document.querySelectorAll('[role="menuitem"]')]);
      fireEvent.keyDown(document.activeElement!, {key: 'Escape'});
      await waitFor(() => expect(document.querySelector('[role="menuitem"]')).toBeNull());
      return `${inMenu} | ${buttons(container)}`;
    })).toMatchInlineSnapshot(`
      {
        "admin": "Compare with current · Restore this version | Preview · Compare · Restore this version",
        "connected computer": "Compare with current · Restore this version | Preview · Compare · Restore this version",
        "owner": "Compare with current · Restore this version | Preview · Compare · Restore this version",
        "reader": "Compare with current | Preview · Compare",
        "reader who edits this page": "Compare with current · Restore this version | Preview · Compare · Restore this version",
        "stranger": "Compare with current | Preview · Compare",
        "stranger who edits this page": "Compare with current · Restore this version | Preview · Compare · Restore this version",
        "visitor": "Compare with current | Preview · Compare",
      }
    `);
  });

  it('lets everybody comment who can, and decide only whoever may change the page', async () => {
    setReviewTarget('p1');
    expect(await everybody(async (who) => (await show(who, <ReviewPaneBody />)).container.textContent!)).toMatchInlineSnapshot(`
      {
        "admin": "ReviewGarden planNo suggestions or comments yet.Select text or a block in the document and choose “Suggest edit”, or ask the assistant to propose changes.",
        "connected computer": "ReviewGarden planNo suggestions or comments yet.Select text or a block in the document and choose “Suggest edit”, or ask the assistant to propose changes.",
        "owner": "ReviewGarden planNo suggestions or comments yet.Select text or a block in the document and choose “Suggest edit”, or ask the assistant to propose changes.",
        "reader": "ReviewGarden planNo suggestions or comments yet.",
        "reader who edits this page": "ReviewGarden planNo suggestions or comments yet.Select text or a block in the document and choose “Suggest edit”, or ask the assistant to propose changes.",
        "stranger": "ReviewGarden planComments and suggestions are shown only to members of this library and people this page is shared with.",
        "stranger who edits this page": "ReviewGarden planNo suggestions or comments yet.Select text or a block in the document and choose “Suggest edit”, or ask the assistant to propose changes.",
        "visitor": "ReviewGarden planComments and suggestions are shown only to members of this library and people this page is shared with.",
      }
    `);
    const comment = {id: 'c1', pageId: 'p1', blockId: 'b1', suggestionId: null, body: [{t: 'Nice'}], authorName: 'Mira', authorKind: 'human', createdAt: '2026-01-01T00:00:00Z'};
    const suggestion = {id: 's1', pageId: 'p1', status: 'open', target: {blockId: 'b1'}, payload: {}, authorName: 'Mira', authorKind: 'human', before: 'a', after: 'b', createdAt: '2026-01-01T00:00:00Z'};
    expect(await everybody(async (who) => buttons((await show(who, <ReviewPaneBody />, {suggestions: [suggestion], comments: [comment]})).container))).toMatchInlineSnapshot(`
      {
        "admin": "Accept · Reject · Discuss · Delete comment · bold · italic · underline · link · Comment",
        "connected computer": "Accept · Reject · Discuss · Delete comment · bold · italic · underline · link · Comment",
        "owner": "Accept · Reject · Discuss · Delete comment · bold · italic · underline · link · Comment",
        "reader": "Discuss · bold · italic · underline · link · Comment",
        "reader who edits this page": "Accept · Reject · Discuss · Delete comment · bold · italic · underline · link · Comment",
        "stranger": "Discuss · bold · italic · underline · link · Comment",
        "stranger who edits this page": "Accept · Reject · Discuss · Delete comment · bold · italic · underline · link · Comment",
        "visitor": "Discuss · Sign in to comment",
      }
    `);
  });
});

it('the empty tree says nothing until it is known who is here', async () => {
  h.nav = {...h.nav, pages: []};
  setIdentityToken(token('reader'));
  const client = library('reader');
  let answer!: () => void;
  const info = client.getInstanceInfo();
  const slow = {...Object.fromEntries(['getMyPageAccess'].map((name) => [name, client[name as 'getMyPageAccess']])), connectionBaseUrl: 'https://books.example',
    getInstanceInfo: () => new Promise((resolve) => { answer = () => resolve(info); })} as unknown as DataClient;
  const {container} = render(app(slow, <LibraryNavigationTree />));
  await act(async () => {});
  expect(container.textContent).toBe('Pages');
  await act(async () => answer());
  await act(async () => {});
  expect(container.textContent).toBe('PagesThere are no pages here that you can open.');
});
