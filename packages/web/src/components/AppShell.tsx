import type {AppProps} from 'next/app';
import {useRouter} from 'next/router';
import {ErrorBoundary} from 'next/dist/client/components/error-boundary';
import {
  AccountProvider,
  HudProvider,
  I18nProvider,
  PreferencesProvider,
  ThemeProvider,
  LibraryProvider,
  t,
} from '@book.dev/ui';

// Keep one surface from the initial response until both the active catalog
// and the local or remote data client are ready.
export function WorkspaceLoading() {
  return (
    <div className="flex h-screen items-center justify-center text-sm text-muted-foreground" role="status" aria-busy="true">
      OpenBook
    </div>
  );
}

export default function AppShell({Component, pageProps}: AppProps) {
  const router = useRouter();
  // On statically rendered pages the router may already be ready on the
  // first client render. Match the language provider's initial HTML either way.
  if (!(pageProps as {publicForm?: unknown}).publicForm && !router.isReady) return <WorkspaceLoading />;

  // The public database-form query is a pre-auth shell route. Keep it outside
  // Library/Account/Hud providers so opening a fill capability cannot initialize
  // navigation, search, page lists, or sign-in chrome before rendering the form.
  const publicForm = Boolean(
    (pageProps as {publicForm?: unknown}).publicForm
    || (typeof router.query.form === 'string' && router.query.form.trim()
      && typeof router.query.view === 'string' && router.query.view.trim())
    || (typeof window !== 'undefined' && (() => {
      const params = new URLSearchParams(window.location.search);
      return Boolean(params.get('form')?.trim() && params.get('view')?.trim());
    })()),
  );
  if (publicForm) {
    return (
      <ErrorBoundary
        errorComponent={() => <div role="alert">{t('database.publicForm.unavailableDescription')}</div>}
      >
        <ThemeProvider>
          <Component {...pageProps} />
        </ThemeProvider>
      </ErrorBoundary>
    );
  }

  return (
    <>
      <ErrorBoundary
        errorComponent={() => (
          <div role="alert">
            <strong>{t('errorBoundary.title')}</strong>
            <p>{t('errorBoundary.message')}</p>
          </div>
        )}
      >
        <ThemeProvider>
          <I18nProvider fallback={<WorkspaceLoading />}>
            <PreferencesProvider>
              <LibraryProvider>
                <AccountProvider>
                  <HudProvider>
                    <Component {...pageProps} />
                  </HudProvider>
                </AccountProvider>
              </LibraryProvider>
            </PreferencesProvider>
          </I18nProvider>
        </ThemeProvider>
      </ErrorBoundary>
    </>
  );
}
