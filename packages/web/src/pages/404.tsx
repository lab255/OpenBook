import Head from 'next/head';
import {ThemeProvider} from '@book.dev/ui';

// Next's default error page sets body colours from the OS. Use the app's
// saved appearance here without starting account or workspace providers.
export default function NotFound() {
  return (
    <ThemeProvider>
      <Head><title>404 — Page not found</title></Head>
      <main className="flex min-h-screen items-center justify-center gap-4 bg-background text-foreground">
        <h1 className="border-r border-border pr-4 text-xl font-medium">404</h1>
        <p className="text-sm">This page could not be found.</p>
      </main>
    </ThemeProvider>
  );
}
