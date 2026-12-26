import React, {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {LOCALES, getLocale, loadLocale, resolveLocale, setLocale, t, type Locale, type TKey} from '@/i18n';

interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: TKey, vars?: Record<string, string | number>) => string;
  locales: typeof LOCALES;
  languageLoadFailed: boolean;
}

const I18nContext = createContext<I18nContextValue | null>(null);

const STORAGE_KEY = 'openbook.locale';

// The persisted choice, else the browser's preferred locale, resolved to one we
// support. Only meaningful on the client — the server has no localStorage and
// renders the deterministic default so hydration matches (see below).
function storedLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) return resolveLocale(stored);
  } catch {
    // ignore
  }
  return resolveLocale(navigator.language);
}

/**
 * Provides the current display locale + a reactive `t`. Persists the choice and
 * keeps the module-level locale (used by non-React `t` callers) in sync so the
 * whole app — React and not — renders in the same language this render.
 *
 * Keep SSR and hydration identical. Mount children only once the choice is
 * known, since direct t() callers don't subscribe to context updates.
 */
export const I18nProvider: React.FC<React.PropsWithChildren<{fallback?: React.ReactNode}>> = ({children, fallback = null}) => {
  const [choice, setLocaleState] = useState<Locale | null>(null);
  const locale = choice ?? 'en';

  const [languageLoadFailed, setLanguageLoadFailed] = useState(false);
  const request = useRef(0);

  const select = useCallback(async (next: Locale, persist: boolean) => {
    const id = ++request.current;
    setLanguageLoadFailed(false);
    try {
      if (next !== 'en') await loadLocale(next);
    } catch {
      if (id !== request.current) return;
      // Keep the previous choice during a switch. On cold start fall back to
      // English without losing the saved preference for the next launch.
      setLocaleState(previous => previous ?? 'en');
      setLanguageLoadFailed(true);
      return;
    }
    if (id !== request.current) return;
    setLocaleState(next);
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // The selection still works when browser storage is unavailable.
      }
    }
  }, []);

  useEffect(() => {
    void select(storedLocale(), false);
    return () => { request.current++; };
  }, [select]);

  // Sync the singleton synchronously (cheap, idempotent) so `t()` called during
  // this render — here or in non-context consumers — uses the right locale.
  if (getLocale() !== locale) setLocale(locale);

  // Reflect the active locale on <html lang> for a11y / the browser.
  useEffect(() => {
    if (typeof document !== 'undefined') document.documentElement.lang = locale;
  }, [locale]);

  const changeLocale = useCallback((next: Locale) => select(next, true), [select]);

  const value = useMemo<I18nContextValue>(
    () => ({locale, setLocale: changeLocale, t, locales: LOCALES, languageLoadFailed}),
    [locale, changeLocale, languageLoadFailed],
  );

  if (!choice) return fallback;
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export const useTranslation = (): I18nContextValue => {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useTranslation must be used within an <I18nProvider>');
  return ctx;
};
