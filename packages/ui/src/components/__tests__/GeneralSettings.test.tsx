import {expect, it, vi} from 'vitest';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import {I18nProvider, PreferencesProvider} from '@/providers';
import GeneralSettings from '../GeneralSettings';

vi.mock('@/lib/leaveBrowserPage', () => ({useReloadAfterSaving: () => async (change: () => void) => change()}));
vi.mock('@/providers', async (original) => ({
  ...await original<object>(), useConfirm: () => async () => true, useOptionalAccount: () => ({activeAccountId: 'ada'}),
}));

it('the reset removes this person’s unsent comments', async () => {
  localStorage.setItem('openbook.commentDraft.ada.local.p.b', '[{"t":"private"}]');
  localStorage.setItem('openbook.commentDraft.bea.local.p.b', '[{"t":"hers"}]');
  localStorage.setItem('openbook.libraries', '[]');
  render(<I18nProvider><PreferencesProvider><GeneralSettings /></PreferencesProvider></I18nProvider>);
  fireEvent.click(screen.getByRole('button', {name: 'Reset'}));
  await waitFor(() => expect(localStorage.getItem('openbook.commentDraft.ada.local.p.b')).toBeNull());
  expect(localStorage.getItem('openbook.commentDraft.bea.local.p.b')).not.toBeNull();
  expect(localStorage.getItem('openbook.libraries')).not.toBeNull();
});
