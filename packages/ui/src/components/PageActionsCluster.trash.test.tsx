import {render, screen, cleanup, act, fireEvent, within} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import {registerPageDocActions} from '@/lib/pageDocActions';
import {setPageSaveStatus} from '@/lib/pageSaveStatus';
import {en} from '@/i18n/messages/en';
const nav = vi.hoisted(() => ({inWindowTabs: false}));
const forwarding = vi.hoisted(() => ({}) as {publishedHost?: string; siteVisibility?: string});
vi.mock('@/providers', () => ({
  useNavigation: () => ({pages: [], inWindowTabs: nav.inWindowTabs}), useHud: () => ({setHud: vi.fn()}),
  useForwarding: () => forwarding,
  useTranslation: () => ({t: (key: string) => key === 'page.saveTrashed' ? en.page.saveTrashed : key}),
}));
const client = vi.hoisted(() => ({getPageVisibility: async () => ({visibility: 'public'})}));
vi.mock('@/data', () => ({useData: () => client}));
vi.mock('@/components/NavContextMenu', () => ({default: ({forward}: {forward?: boolean}) => <i data-testid="menu" data-forward={forward} />}));
const sharing = vi.hoisted(() => ({supported: false as boolean | null}));
vi.mock('@/components/ShareDialog', () => ({useSharingCapability: () => sharing}));
vi.mock('@/lib/useCopyPageLink', () => ({useCopyPageLink: () => vi.fn()}));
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
