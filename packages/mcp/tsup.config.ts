import {defineConfig, type Options} from 'tsup';

type Plugin = NonNullable<Options['esbuildPlugins']>[number];

/** Puts the page reader into the build as text. See src/articleWorkerCode.ts. */
const articleWorkerText: Plugin = {
  name: 'article-worker-text',
  setup({onLoad, esbuild}) {
    onLoad({filter: /[\\/]articleWorkerCode\.ts$/}, async () => {
      const {outputFiles} = await esbuild.build({
        entryPoints: ['src/articleWorker.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node18', minify: true,
      });
      return {contents: `export const articleWorkerCode = ${JSON.stringify(outputFiles[0].text)};`, loader: 'js', watchDirs: ['src']};
    });
  },
};

// Two entrypoints: `bin` (the stdio MCP server program) and `index` (the
// programmatic API, for embedding the server elsewhere). Deps stay external —
// this runs under plain Node.
export default defineConfig({
  entry: {
    bin: 'src/bin.ts',
    index: 'src/index.ts',
  },
  format: ['esm'],
  target: 'node18',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  dts: {entry: {index: 'src/index.ts'}},
  esbuildPlugins: [articleWorkerText],
});
