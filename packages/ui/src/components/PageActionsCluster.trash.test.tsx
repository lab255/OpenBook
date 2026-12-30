import {render, screen, cleanup, act, fireEvent, within} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import {registerPageDocActions} from '@/lib/pageDocActions';
import {setPageSaveStatus} from '@/lib/pageSaveStatus';
import type {NewPage} from '@/lib/newPage';
import {en} from '@/i18n/messages/en';
const nav = vi.hoisted(() => ({inWindowTabs: false}));
const forwarding = vi.hoisted(() => ({}) as {publishedHost?: string; siteVisibility?: string});
vi.mock('@/providers', () => ({
  useNavigation: () => ({pages: [], inWindowTabs: nav.inWindowTabs}), useHud: () => ({setHud: vi.fn()}),
  useForwarding: () => forwarding,
  useTranslation: () => ({t: (key: string, values?: {name: string}) => key === 'page.saveTrashed' ? en.page.saveTrashed : values?.name ? `${key} ${values.name}` : key}),
}));
const setActiveAccount = vi.hoisted(() => vi.fn());
const accounts = vi.hoisted(() => [] as Array<{id: string; subject: string; email: string}>);
vi.mock('@/providers/AccountProvider', async (original) => ({...await original<typeof import('@/providers/AccountProvider')>(), useOptionalAccount: () => ({accounts, activeAccountId: 'b', setActiveAccount})}));
const client = vi.hoisted(() => ({settings: {visibility: 'public'} as object, getPageVisibility: async () => client.settings}));
vi.mock('@/data', () => ({useData: () => client}));
vi.mock('@/components/NavContextMenu', () => ({default: ({forward}: {forward?: boolean}) => <i data-testid="menu" data-forward={forward} />}));
const sharing = vi.hoisted(() => ({supported: false as boolean | null}));
vi.mock('@/components/ShareDialog', () => ({useSharingCapability: () => sharing}));
const copyLink = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/lib/useCopyPageLink', () => ({useCopyPageLink: () => copyLink}));
import PageActionsCluster from './PageActionsCluster';
afterEach(() => {cleanup(); setPageSaveStatus('trash-status', null);});
test('R4 existing save status announces trash and unsaved changes', () => {
  setPageSaveStatus('trash-status', 'trashed');
  render(<PageActionsCluster pageId="trash-status" />);
  const message = screen.getByText('Page or containing page is in trash — latest changes are not saved');
  expect(message.getAttribute('aria-live')).toBe('polite');
});
test('Share is there before the server answers, and goes only if it says no', () => {
  sharing.supported = null;
  const view = render(<PageActionsCluster pageId="page" />);
  const share = () => screen.queryByRole<HTMLButtonElement>('button', {name: 'share.open'});
  expect(share()?.disabled).toBe(false);
  sharing.supported = true;
  view.rerender(<PageActionsCluster pageId="page" />);
  expect(share()?.disabled).toBe(false);
  sharing.supported = false;
  view.rerender(<PageActionsCluster pageId="page" />);
  expect(share()).toBeNull();
});
test('a new page has a place for every button before they can be used', () => {
  sharing.supported = true;
  const names = () => screen.getAllByRole<HTMLButtonElement>('button').map((button) => button.getAttribute('aria-label'));
  const arriving = {database: false} as NewPage;
  const view = render(<PageActionsCluster pageId={null} arriving={arriving} />);
  const early = names();
  expect(screen.getAllByRole<HTMLButtonElement>('button').every((button) => button.disabled)).toBe(true);
  view.rerender(<PageActionsCluster pageId="page" />);
  expect(names()).toEqual(early);
  expect(early).toContain('page.present');
  view.rerender(<PageActionsCluster pageId={null} arriving={{...arriving, database: true}} />);
  expect(names()).not.toContain('page.present');
  sharing.supported = false;
});
test('Copy link says for a moment that the link was copied, and nothing when it was not', async () => {
  vi.useFakeTimers();
  try {
    render(<PageActionsCluster pageId="page" />);
    const button = screen.getByRole('button', {name: 'menu.copyLink'});
    const press = async () => { fireEvent.click(button); await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };
    copyLink.mockResolvedValueOnce(false);
    await press();
    expect(screen.queryByText('share.copied')).toBeNull();
    expect(button.title).toBe('menu.copyLink');
    await press();
    expect(screen.getByText('share.copied').getAttribute('aria-live')).toBe('polite');
    expect(button.title).toBe('share.copied');
    // Copying again starts the time again.
    act(() => { vi.advanceTimersByTime(1000); });
    await press();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(button.title).toBe('share.copied');
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.queryByText('share.copied')).toBeNull();
    expect(button.title).toBe('menu.copyLink');
  } finally { vi.useRealTimers(); }
});
test('the save status sits left of every button, so none moves when it appears', () => {
  setPageSaveStatus('trash-status', 'saved');
  render(<PageActionsCluster pageId="trash-status"><button>Split view</button></PageActionsCluster>);
  const status = screen.getByText('page.saved');
  for (const button of screen.getAllByRole('button')) {
    expect(status.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
});
test('a save problem has an icon whose menu gives the message and the recovery actions', async () => {
  const exportLocal = vi.fn(async () => {});
  const unregister = registerPageDocActions('trash-status', {exportKinds: [], runExport: () => {}, conflict: {exportLocal, reload: async () => {}, confirmLeave: async () => true}});
  setPageSaveStatus('trash-status', 'conflict');
  render(<PageActionsCluster pageId="trash-status" />);
  fireEvent.keyDown(screen.getByRole('button', {name: 'page.saveConflict'}), {key: 'Enter'});
  expect(within(await screen.findByRole('menu')).getByText('page.saveConflict')).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', {name: 'page.conflictExport'}));
  expect(exportLocal).toHaveBeenCalledOnce();
  unregister();
});
test.each([['by its address while it is still listed here', true], ['without a name when it isn’t', false]])('changes of another account are said to be its, %s', async (_how, listed) => {
  accounts.splice(0, 9, ...(listed ? [{id: 'a', subject: 'i#mira', email: 'mira@example.com'}] : []));
  const reload = vi.fn<(whose?: string) => Promise<void>>(async () => {});
  const unregister = registerPageDocActions('trash-status', {exportKinds: [], runExport: () => {}, conflict: {exportLocal: async () => {}, reload, confirmLeave: async () => true, typedBy: 'i#mira'}});
  setPageSaveStatus('trash-status', 'not yours');
  render(<PageActionsCluster pageId="trash-status" />);
  const whole = listed ? 'unsaved.byAccount mira@example.com' : 'unsaved.otherAccount';
  expect(screen.getByText(whole).getAttribute('aria-live')).toBe('polite');
  expect(document.body.textContent).not.toContain('i#mira');
  fireEvent.keyDown(screen.getByRole('button', {name: listed ? 'unsaved.shortBy mira@example.com' : 'unsaved.shortOther'}), {key: 'Enter'});
  const menu = within(await screen.findByRole('menu'));
  expect(menu.getByText(whole)).toBeTruthy();
  expect(menu.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([...(listed ? ['account.switcher.switchTo mira@example.com'] : []), 'page.conflictExport', 'unsaved.discard']);
  fireEvent.click(menu.getByRole('menuitem', {name: 'unsaved.discard'}));
  await vi.waitFor(() => expect(reload.mock.calls).toEqual([[listed ? 'mira@example.com' : undefined]]));
  unregister();
});
test('leads back to the account the changes are from', async () => {
  accounts.splice(0, 9, {id: 'a', subject: 'i#mira', email: 'mira@example.com'});
  const unregister = registerPageDocActions('trash-status', {exportKinds: [], runExport: () => {}, conflict: {exportLocal: async () => {}, reload: async () => {}, confirmLeave: async () => true, typedBy: 'i#mira'}});
  setPageSaveStatus('trash-status', 'not yours');
  render(<PageActionsCluster pageId="trash-status" />);
  fireEvent.keyDown(screen.getByRole('button', {name: 'unsaved.shortBy mira@example.com'}), {key: 'Enter'});
  fireEvent.click(await screen.findByRole('menuitem', {name: 'account.switcher.switchTo mira@example.com'}));
  expect(setActiveAccount.mock.calls).toEqual([['a']]);
  unregister();
});
test('Share says a page is published, for headers too narrow for the globe button', async () => {
  Object.assign(forwarding, {publishedHost: 'example.test', siteVisibility: 'public'});
  sharing.supported = true;
  render(<PageActionsCluster pageId="page" />);
  expect(await screen.findByRole('button', {name: 'page.publishedAt'})).toBeTruthy();
  const share = screen.getByRole('button', {name: 'share.open'});
  expect(share.getAttribute('aria-description')).toBe('page.publishedAt');
  expect(share.querySelector('.lucide-globe, .lucide-earth')).toBeTruthy();
  forwarding.publishedHost = undefined;
});
test('a page that is public through a page above it is published too, unless it is kept separate', async () => {
  Object.assign(forwarding, {publishedHost: 'example.test', siteVisibility: 'public'});
  sharing.supported = true;
  const above = {visibility: 'public', page: null};
  for (const [settings, published] of [[{visibility: 'inherit', above}, true], [{visibility: 'inherit', above, ownAccess: true}, false], [{visibility: 'inherit', above: null}, false], [{visibility: 'members', above}, false]] as const) {
    client.settings = settings;
    render(<PageActionsCluster pageId="page" />);
    await act(async () => undefined);
    expect(!!screen.queryByRole('button', {name: 'page.publishedAt'}), JSON.stringify(settings)).toBe(published);
    cleanup();
  }
  Object.assign(client, {settings: {visibility: 'public'}});
  forwarding.publishedHost = undefined;
});
test('a failed save stays up while it retries, and goes when a save succeeds', () => {
  setPageSaveStatus('trash-status', 'save failed');
  render(<PageActionsCluster pageId="trash-status" />);
  act(() => setPageSaveStatus('trash-status', 'saving'));
  expect(screen.getByText('page.saveFailed')).toBeTruthy();
  act(() => setPageSaveStatus('trash-status', 'saved'));
  expect(screen.queryByText('page.saveFailed')).toBeNull();
  act(() => setPageSaveStatus('trash-status', 'saving'));
  expect(screen.getByText('page.saving')).toBeTruthy();
});
test('the menu offers Forward only when this header has it, not the title bar or a split pane', () => {
  const forward = () => screen.getByTestId('menu').dataset.forward;
  const view = render(<PageActionsCluster pageId="page"><button>Split view</button></PageActionsCluster>);
  expect(forward()).toBe('true');
  view.rerender(<PageActionsCluster pageId="page" />);
  expect(forward()).toBe('false');
  nav.inWindowTabs = true;
  view.rerender(<PageActionsCluster pageId="page"><button>Split view</button></PageActionsCluster>);
  expect(forward()).toBe('false');
  nav.inWindowTabs = false;
});
