import {act, cleanup, render, renderHook, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import WindowControls from '../../components/WindowControls';
import * as i18n from '../../i18n';
import {I18nProvider, useTranslation} from '../I18nProvider';

vi.mock('@/providers', () => ({usePlatformCapabilities: () => ({windowControls: {}})}));

afterEach(() => {
  cleanup();
  localStorage.removeItem('openbook.locale');
  vi.restoreAllMocks();
  i18n.setLocale('en');
  document.documentElement.lang = 'en';
});

it('starts even non-subscribing window controls in the stored language', async () => {
  localStorage.setItem('openbook.locale', 'de');
  render(<I18nProvider><WindowControls /></I18nProvider>);
  expect(await screen.findByRole('button', {name: 'Minimieren'})).toBeTruthy();
});

it('keeps the active language while loading and ignores a stale response', async () => {
  localStorage.setItem('openbook.locale', 'en');
  const {result} = renderHook(useTranslation, {wrapper: I18nProvider});
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  vi.spyOn(i18n, 'loadLocale').mockReturnValueOnce(pending);
  act(() => { result.current.setLocale('ja'); });
  expect(result.current.locale).toBe('en');
  expect(localStorage.getItem('openbook.locale')).toBe('en');
  await act(async () => { await result.current.setLocale('de'); });
  await act(async () => { finish(); });
  expect(result.current.t('common.cancel')).toBe('Abbrechen');
  expect(localStorage.getItem('openbook.locale')).toBe('de');
});

it('falls back to English offline without overwriting a stored preference or a working selection', async () => {
  localStorage.setItem('openbook.locale', 'ja');
  const load = vi.spyOn(i18n, 'loadLocale').mockRejectedValueOnce(new Error('offline'));
  const {result} = renderHook(useTranslation, {wrapper: I18nProvider});
  await waitFor(() => expect(result.current.languageLoadFailed).toBe(true));
  expect(result.current.t('common.cancel')).toBe('Cancel');
  expect(localStorage.getItem('openbook.locale')).toBe('ja');
  await act(async () => { await result.current.setLocale('de'); });
  expect(result.current.languageLoadFailed).toBe(false);
  load.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { await result.current.setLocale('zh'); });
  expect(result.current.languageLoadFailed).toBe(true);
  expect(result.current.t('common.cancel')).toBe('Abbrechen');
  expect(localStorage.getItem('openbook.locale')).toBe('de');
});
