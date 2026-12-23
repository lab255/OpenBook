/** Able and React Aria are for the app's chrome. This keeps them out of the viewer,
 *  the export pipeline and the stylesheet exports share, and behind ui/able/ in the app.
 *  It runs in both builds, on resolved modules and emitted files, not on source text. */
const PACKAGE = /@able\.online|react-aria|react-stately/;
const WRAPPER = '/src/components/ui/able/';
const EXPORT_CODE = /\/src\/(?:export|viewer)\//;
const OUTPUT = /@able\.online|\bable-[A-Z]|--able-|data-able-|react-aria/;

const isAble = (id) => PACKAGE.test(id) || id.includes(WRAPPER);

/** @param {'app' | 'viewer'} lane
 *  @param {Map<string, string[]>} graph each module and everything it imports, lazily or not
 *  @param {Record<string, string>} files emitted files to scan */
export function assertAbleBoundary(lane, graph, files) {
  const modules = new Map([...graph].map(([id, imports]) => [id.replaceAll('\\', '/'), imports.map((i) => i.replaceAll('\\', '/'))]));
  if (lane === 'viewer') {
    const leaked = [...modules.keys()].find(isAble);
    if (leaked) throw new Error(`Able reached the viewer: ${leaked}`);
  }
  for (const [id, imports] of modules) {
    if (!isAble(id) && imports.some((i) => PACKAGE.test(i))) throw new Error(`Import Able through ui/choice-controls, not directly: ${id}`);
  }
  const queue = [...modules.keys()].filter((id) => EXPORT_CODE.test(id));
  const seen = new Set(queue);
  for (const id of queue) {
    if (isAble(id)) throw new Error(`Able is reachable from the export code: ${id}`);
    for (const next of modules.get(id) ?? []) if (!seen.has(next)) { seen.add(next); queue.push(next); }
  }
  for (const [name, text] of Object.entries(files)) {
    const found = OUTPUT.exec(text);
    if (found) throw new Error(`${name} contains ${found[0]}`);
  }
}

/** Checks the compiled styles of the Able controls: the build rewrites light-dark(), so
 *  reading the source shows neither mistake. @param {string} css */
export function assertControlStyles(css) {
  const has = (selector, scheme) =>
    new RegExp(`${selector}\\s*\\{[^}]*--lightningcss-${scheme}:\\s*initial`).test(css);
  if (css.includes('var(--lightningcss-') && !(has('(?:^|[^\\w ] *)\\.ob-able', 'light') && has('\\.dark \\.ob-able', 'dark'))) {
    throw new Error('Able colours have no scheme: set color-scheme on .ob-able and .dark .ob-able');
  }
  // A bare `:has()` styles whatever holds the match, so the browser watches every element
  // and any change restyles the page. Before a class, as in `:has(> a) > .tip`, it is cheap.
  const bare = /(?:^|[{},;`"'])\s*:has\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)\s*[{,]/;
  if (bare.test(css) || /@scope[^{]*[\s,(]:has\(/.test(css)) throw new Error('Able styles contain a bare :has()');
}

export function ableBoundary(lane) {
  return {
    name: `openbook-able-boundary-${lane}`,
    generateBundle(_options, bundle) {
      const graph = new Map([...this.getModuleIds()].map((id) => {
        const info = this.getModuleInfo(id);
        return [id, [...(info?.importedIds ?? []), ...(info?.dynamicallyImportedIds ?? [])]];
      }));
      // The app's scripts name Able on purpose. Its stylesheet is the one exports share.
      const files = Object.values(bundle).filter((file) => lane === 'viewer' || file.fileName.endsWith('.css'));
      assertAbleBoundary(lane, graph, Object.fromEntries(files.map((file) => [file.fileName, String(file.code ?? file.source)])));
      if (lane === 'app') {
        const controls = Object.values(bundle).find((file) => file.type === 'chunk' && file.code.includes('able-Segment-indicator'));
        if (!controls) throw new Error('The Able controls are missing from the build');
        assertControlStyles(controls.code);
      }
      this.info(`${lane} Able boundary passed`);
    },
  };
}
