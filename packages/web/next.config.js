/** @type {import('next').NextConfig} */

// STAB-7 (LAN-hosted web UI): the SAME web app ships two ways.
//   • Default (unset): the SSR build for app.book.pub / a forwarded *.book.cloud
//     site — keeps `getServerSideProps` (reads the edge's x-openbook-prefix header)
//     and Next's server runtime.
//   • `NEXT_PUBLIC_OPENBOOK_SAMEORIGIN=1`: a CLIENT-ONLY static export (`out/`)
//     the sidecar serves on the LAN. The client talks to the sidecar's same-origin
//     `/api` (see `useWebClient`), so no Next server is needed — `output: 'export'`
//     emits a plain static bundle the sidecar's `mountUi` serves. gSSP is dropped
//     in this mode (it can't run in an export); the forwarded-prefix path is
//     irrelevant on the LAN (no edge in front).
const sameOrigin = process.env.NEXT_PUBLIC_OPENBOOK_SAMEORIGIN === '1';

const nextConfig = {
  reactStrictMode: true,
  // BUILD-5 CI: Next debug chrome intercepted app-layer/press-state hit tests.
  ...(process.env.CI ? {devIndicators: false} : {}),
  ...(sameOrigin
    ? {
        output: 'export',
        // No Next image optimizer in a static export (there's no server to run it).
        images: {unoptimized: true},
        // The labs are for development and their browser tests, which use the dev server.
        exportPathMap: async (pages) => {
          const {'/editor-lab': _editor, '/sandbox-lab': _sandbox, ...shipped} = pages;
          return shipped;
        },
      }
    : {
        // The sign-in return page. The sidecar sends the same for its static export.
        headers: async () => [{
          source: '/account/callback',
          headers: [
            {key: 'Content-Security-Policy', value: "frame-ancestors 'none'"},
            {key: 'Referrer-Policy', value: 'no-referrer'},
          ],
        }],
      }),
};

// Turbopack remembers a rejected chunk promise, and an old tab can outlive
// the hashed chunk itself. Give the three data-only modules stable URLs so
// the browser can preload them and retry against the current deployment.
module.exports = async (phase) => {
  if (phase === require('next/constants').PHASE_PRODUCTION_BUILD) {
    const fs = require('node:fs');
    const path = require('node:path');
    const ts = require('typescript');
    const {minify} = require('next/dist/compiled/terser');
    const dir = path.join(__dirname, 'public/openbook-locales');
    fs.mkdirSync(dir, {recursive: true});
    for (const locale of ['de', 'ja', 'zh']) {
      const source = fs.readFileSync(path.join(__dirname, `../ui/src/i18n/messages/${locale}.ts`), 'utf8');
      const {outputText} = ts.transpileModule('const __OB_SAFE_EXPORT_VIEWER__ = false;\n' + source, {
        compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020, removeComments: true},
      });
      const {code} = await minify(outputText, {module: true});
      fs.writeFileSync(path.join(dir, `${locale}.js`), code);
    }
  }
  return nextConfig;
};
