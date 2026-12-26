import {Html, Head, Main, NextScript} from 'next/document';

// Mirror ThemeProvider before the browser can paint, including on static errors.
const initialTheme = `(function () {
  var mode;
  try { mode = localStorage.getItem('theme'); } catch {}
  var dark = mode === 'dark' || (mode !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.add(dark ? 'dark' : 'light');
})();`;

// Start before Next or React runs. A failed native import is cached by URL,
// so only retries use a fresh URL. No waiting on the critical rendering path.
const initialLanguage = `(function () {
  var tag;
  try { tag = localStorage.getItem('openbook.locale'); } catch {}
  var lang = (tag || navigator.language || 'en').toLowerCase().split('-')[0];
  var attempts = {};
  var first;
  function load(code) {
    var retry = attempts[code] || 0;
    var url = '/openbook-locales/' + code + '.js' + (retry ? '?retry=' + retry : '');
    return import(url).then(function (module) { return module[code]; }, function (error) {
      attempts[code] = retry + 1;
      throw error;
    });
  }
  window.__openbookLanguage = {
    started: performance.now(),
    load: function (code) {
      if (!first || code !== lang) return load(code);
      var request = first;
      first = null;
      return request;
    }
  };
  if (/^(de|ja|zh)$/.test(lang) && location.pathname === '/') {
    first = load(lang);
    first.catch(function () {});
  }
})();`;

export default function Document() {
  return (
    <Html lang="en" className="ob-app">
      <Head>
        <script dangerouslySetInnerHTML={{__html: initialTheme}} />
        {process.env.NODE_ENV === 'production' && <script dangerouslySetInnerHTML={{__html: initialLanguage}} />}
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
