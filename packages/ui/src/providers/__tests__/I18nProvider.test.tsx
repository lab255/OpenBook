import {act, cleanup, render, renderHook, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import WindowControls from '../../components/WindowControls';
import * as i18n from '../../i18n';
import {I18nProvider, useTranslation} from '../I18nProvider';

vi.mock('@/providers', () => ({usePlatformCapabilities: () => ({windowControls: {}})}));

afterEach(() => {
  cleanup();
  localStorage.removeItem('openbook.locale');
  vi.useRealTimers();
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
  expect(result.current.pendingLocale).toBe('ja');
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

it('shows English after one second, then adopts a late catalog without losing the preference', async () => {
  await i18n.loadLocale('de');
  vi.useFakeTimers();
  localStorage.setItem('openbook.locale', 'de');
  let finish!: () => void;
  vi.spyOn(i18n, 'loadLocale').mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const {result} = renderHook(useTranslation, {wrapper: I18nProvider});
  expect(screen.getByRole('status')).toBeTruthy();
  act(() => { vi.advanceTimersByTime(1000); });
  expect(result.current.t('common.cancel')).toBe('Cancel');
  expect(localStorage.getItem('openbook.locale')).toBe('de');
  await act(async () => { finish(); });
  expect(result.current.t('common.cancel')).toBe('Abbrechen');
  expect(result.current.pendingLocale).toBeNull();
});

it('retries a failed switch on reconnect or focus and stops retrying after success', async () => {
  localStorage.setItem('openbook.locale', 'en');
  const {result} = renderHook(useTranslation, {wrapper: I18nProvider});
  const load = vi.spyOn(i18n, 'loadLocale')
    .mockRejectedValueOnce(new Error('offline'));
  let reject!: (reason: Error) => void;
  load.mockReturnValueOnce(new Promise<void>((_, fail) => { reject = fail; }));
  await act(async () => { await result.current.setLocale('de'); });
  act(() => { window.dispatchEvent(new Event('online')); });
  expect(result.current.pendingLocale).toBe('de');
  expect(result.current.languageLoadFailed).toBe(true);
  await act(async () => { reject(new Error('not found')); });
  expect(result.current.languageLoadFailed).toBe(true);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => expect(result.current.locale).toBe('de'));
  expect(result.current.languageLoadFailed).toBe(false);
  expect(localStorage.getItem('openbook.locale')).toBe('de');
  window.dispatchEvent(new Event('focus'));
  expect(load).toHaveBeenCalledTimes(3);
});
