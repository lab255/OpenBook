import {Html, Head, Main, NextScript} from 'next/document';

// Mirror ThemeProvider before the browser can paint, including on static errors.
const initialTheme = `(function () {
  var mode;
  try { mode = localStorage.getItem('theme'); } catch {}
  var dark = mode === 'dark' || (mode !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.add(dark ? 'dark' : 'light');
})();`;

export default function Document() {
  return (
    <Html lang="en" className="ob-app">
      <Head>
        <script dangerouslySetInnerHTML={{__html: initialTheme}} />
        {/* Next's built-in error page sets its own body colours based on system preference. */}
        <style>{`
          html.dark body.bg-background { background: hsl(var(--background, 0 0% 13%)); color: hsl(var(--foreground, 0 0% 100%)); }
          html.light body.bg-background { background: hsl(var(--background, 0 0% 100%)); color: hsl(var(--foreground, 0 0% 0%)); }
        `}</style>
      </Head>
      <body className="bg-background text-foreground">
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
