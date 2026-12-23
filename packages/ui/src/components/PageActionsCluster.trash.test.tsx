import {render, screen, cleanup} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import {setPageSaveStatus} from '@/lib/pageSaveStatus';
import {en} from '@/i18n/messages/en';
vi.mock('@/providers', () => ({
  useNavigation: () => ({pages: []}), useHud: () => ({setHud: vi.fn()}),
  useForwarding: () => ({}),
  useTranslation: () => ({t: (key: string) => key === 'page.saveTrashed' ? en.page.saveTrashed : key}),
}));
vi.mock('@/data', () => ({useData: () => ({})}));
vi.mock('@/components/NavContextMenu', () => ({default: () => null}));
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
