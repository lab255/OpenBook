//vite.config.js
import {motionBoundary} from "./scripts/motionBoundary.mjs";
import {ableBoundary} from "./scripts/ableBoundary.mjs";
import {bundledLicences} from "./scripts/bundledLicences.mjs";
import { realpathSync } from "fs";
import { resolve, isAbsolute } from "path";
import { fileURLToPath, URL } from "url";
import { defineConfig } from "vite";

// In watch mode (`pnpm dev` → `vite build --watch`) Vite would empty `dist/`
// at startup before the first rebuild, briefly removing `dist/index.js`. The
// app and web dev servers resolve `@book.dev/ui` to that file, so a dep scan
// landing in that window fails with "could not be resolved". Keep the existing
// build in place while watching (overwrite in place); still clean for one-shot
// production builds.
const isWatch = process.argv.includes("--watch");
const quickJSPackageRoot = realpathSync(resolve(__dirname, "node_modules/@jitl/quickjs-wasmfile-release-sync"));

// The one exception to leaving dependencies external (see rollupOptions). Next keeps every
// React Aria component that Able's shared file imports, used or not; this build drops them.
// Bundled here, the on-demand controls are 59 KB gzip on web instead of 159 KB. Next 16.2
// has no setting that does it: turbopackTreeShaking crashes, optimizePackageImports does
// nothing. Try again after an upgrade.
const BUNDLED = /^(?:@able\.online|react-aria|react-stately|@internationalized)(?:$|[/-])/;
// What that brings in. The build fails if this changes, so a new copy is always a decision.
const BUNDLED_PACKAGES = ["@able.online/design", "@internationalized/date", "react-aria", "react-aria-components", "react-stately"];

export default defineConfig ({
  plugins: [motionBoundary("app"), ableBoundary("app"), bundledLicences(BUNDLED_PACKAGES)],
  define: {
    __OB_SAFE_EXPORT_VIEWER__: 'false',
  },
  build: {
    emptyOutDir: !isWatch,
    lib: {
      entry: resolve(__dirname, "src/index.ts"),
      name: "@book.dev/ui",
      fileName: "index",
      // ESM only. Every consumer (web/Next, app/Vite, desktop) imports the ESM
      // build; the old UMD output was unused and, under Vite 8 (Rolldown),
      // forced a `require()`-based interop shim for externals that Next 16's
      // Turbopack rejects ("dynamic usage of require is not supported").
      formats: ["es"],
      // Vite 6+ names the lib's CSS bundle after the entry (index.css) instead
      // of the old `style.css`. Pin it so `@book.dev/ui/style.css` keeps
      // resolving (see the "./style.css" export in package.json).
      cssFileName: "style",
    },
    rollupOptions: {
      // Externalize every bare (node_modules) import; bundle only ui's own
      // source (relative + the resolved `@/` alias). A library shouldn't inline
      // its deps, and bundling a CJS dep that `require()`s external react is
      // exactly what produced the Turbopack-incompatible require shim.
      external: (id) => !id.startsWith(".") && !id.startsWith("@/") && !isAbsolute(id) && !BUNDLED.test(id),
    },
  },
  resolve: {
    alias: [
      { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
    ],
    dedupe: ['react', 'react-dom'],
  },
  server: {
    // pnpm worktrees may link dependencies from the primary checkout. Vitest
    // must be allowed to transform the inlined QuickJS WASM at its real path.
    fs: {allow: [quickJSPackageRoot]},
  },
  test: {
    environment: 'happy-dom',
    globals: true,
    // Export CSS is a raw string payload. Vitest otherwise stubs CSS imports
    // to an empty string, hiding missing token transport in emitted-HTML tests.
    css: {include: [/exportTokens(?:Dark)?\.css/]},
  },
});
