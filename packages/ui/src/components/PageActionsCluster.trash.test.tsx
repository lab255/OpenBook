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
vi.mock('@/components/ShareDialog', () => ({useSharingCapability: () => false}));
vi.mock('@/lib/useCopyPageLink', () => ({useCopyPageLink: () => vi.fn()}));
import PageActionsCluster from './PageActionsCluster';
afterEach(() => {cleanup(); setPageSaveStatus('trash-status', null);});
test('R4 existing save status announces trash and unsaved changes', () => {
  setPageSaveStatus('trash-status', 'trashed');
  render(<PageActionsCluster pageId="trash-status" />);
  const message = screen.getByText('Page or containing page is in trash — latest changes are not saved');
  expect(message.getAttribute('aria-live')).toBe('polite');
});
