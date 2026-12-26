import {cleanup, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import WindowControls from '../../components/WindowControls';
import {setLocale} from '../../i18n';
import {I18nProvider} from '../I18nProvider';

vi.mock('@/providers', () => ({usePlatformCapabilities: () => ({windowControls: {}})}));

afterEach(() => {
  cleanup();
  localStorage.removeItem('openbook.locale');
  setLocale('en');
  document.documentElement.lang = 'en';
});

it('starts even non-subscribing window controls in the stored language', async () => {
  localStorage.setItem('openbook.locale', 'de');
  render(<I18nProvider><WindowControls /></I18nProvider>);
  expect(await screen.findByRole('button', {name: 'Minimieren'})).toBeTruthy();
});
