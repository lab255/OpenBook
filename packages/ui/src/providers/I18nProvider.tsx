import React, {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {LOCALES, getLocale, loadLocale, resolveLocale, setLocale, t, type Locale, type TKey} from '@/i18n';

interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: TKey, vars?: Record<string, string | number>) => string;
  locales: typeof LOCALES;
  languageLoadFailed: boolean;
  pendingLocale: Locale | null;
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

// Start desktop's local import during module evaluation, before React mounts.
// The web shell has already started the request in the head.
if (!__OB_SAFE_EXPORT_VIEWER__ && typeof window !== 'undefined') {
  const initial = storedLocale();
  if (initial !== 'en' && !window.__openbookLanguage) {
    void loadLocale(initial).catch(() => {
      // The provider handles errors, fallback and retries.
    });
  }
}

// Allow a normal ~46 KB catalog a round trip and transfer on mobile, but
// don't hold the workspace past the one-second interaction threshold.
const STARTUP_GRACE_MS = 1000;

/**
 * Provides the current display locale + a reactive `t`. Persists the choice and
 * keeps the module-level locale (used by non-React `t` callers) in sync so the
 * whole app — React and not — renders in the same language this render.
 *
 * Keep SSR and hydration identical. Normally direct t() callers mount in
 * the saved language. A stalled request must never block the workspace.
 */
export const I18nProvider: React.FC<React.PropsWithChildren<{fallback?: React.ReactNode}>> = ({children, fallback = null}) => {
  const [choice, setLocaleState] = useState<Locale | null>(null);
  const locale = choice ?? 'en';

  const [languageLoadFailed, setLanguageLoadFailed] = useState(false);
  const [pendingLocale, setPendingLocale] = useState<Locale | null>(null);
  const request = useRef(0);
  const failed = useRef<{locale: Locale; persist: boolean} | null>(null);

  const select = useCallback(async (next: Locale, persist: boolean) => {
    const id = ++request.current;
    // Keep the alert mounted across retries so focus doesn't announce it again.
    if (failed.current?.locale !== next) setLanguageLoadFailed(false);
    failed.current = null;
    setPendingLocale(next);
    try {
      if (next !== 'en') await loadLocale(next);
    } catch {
      if (id !== request.current) return;
      failed.current = {locale: next, persist};
      setLocaleState(previous => previous ?? 'en');
      setLanguageLoadFailed(true);
      setPendingLocale(null);
      return;
    }
    if (id !== request.current) return;
    setLanguageLoadFailed(false);
    setLocaleState(next);
    setPendingLocale(null);
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // The selection still works when browser storage is unavailable.
      }
    }
  }, []);

  useEffect(() => {
    const next = storedLocale();
    const started = window.__openbookLanguage?.started ?? performance.now();
    const remaining = Math.max(0, started + STARTUP_GRACE_MS - performance.now());
    const timer = next === 'en' ? undefined : window.setTimeout(() => {
      // Do not cancel the request or overwrite the stored language.
      setLocaleState(previous => previous ?? 'en');
    }, remaining);
    void select(next, false).finally(() => window.clearTimeout(timer));
    const retry = () => {
      if (failed.current) void select(failed.current.locale, failed.current.persist);
    };
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    return () => {
      request.current++;
      window.clearTimeout(timer);
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
    };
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
    () => ({locale, setLocale: changeLocale, t, locales: LOCALES, languageLoadFailed, pendingLocale}),
    [locale, changeLocale, languageLoadFailed, pendingLocale],
  );

  if (!choice) return fallback ?? (pendingLocale && (
    <div className="flex h-screen items-center justify-center text-sm text-muted-foreground" role="status" aria-busy="true">
      OpenBook
    </div>
  ));
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export const useTranslation = (): I18nContextValue => {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useTranslation must be used within an <I18nProvider>');
  return ctx;
};
