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

/** Cuts `text` at each separator that is outside brackets and quotes. */
function split(text, separators) {
  const parts = [''];
  let depth = 0;
  let quote = '';
  for (const char of text) {
    if (quote) quote = char === quote ? '' : quote;
    else if (char === '"' || char === "'") quote = char;
    else if ('(['.includes(char)) depth++;
    else if (')]'.includes(char)) depth--;
    if (!depth && !quote && separators.includes(char)) parts.push('');
    else parts[parts.length - 1] += char;
  }
  return parts;
}

/** Each outermost `:name(…)` or `@scope (…)`, as [name, what is inside]. */
const groups = (text) => split(text.replace(/(:[\w-]+)?\(/g, (open) => `\0${open}`), '\0')
  .map((part) => /^(:[\w-]+)?\(([^]*)\)[^)]*$/.exec(part)).filter(Boolean)
  .map(([, name, inner]) => [name, inner.replaceAll('\0', '')]);

/** Whether the element a selector styles is held to a class, id, attribute or tag. A bare
 *  `:has()` holds it to nothing, so the browser watches every element, and any change
 *  restyles the page. Earlier in a selector, as in `:has(> a) > .tip`, it is cheap. */
function named(selector) {
  const subject = split(selector.trim().replace(/\s*([>+~])\s*/g, '$1'), ' >+~').at(-1);
  const inside = groups(subject);
  const outside = inside.reduce((rest, [name, inner]) => rest.replace(`${name}(${inner})`, ''), subject);
  return /[.#[&]|^[a-z]/i.test(outside)
    || inside.some(([name, inner]) => /^:(?:is|where)$/.test(name) && split(inner, ',').every(named));
}

/** Checks the compiled styles of the Able controls: the build rewrites light-dark(), so
 *  reading the source shows neither mistake. @param {string} css */
export function assertControlStyles(css) {
  const has = (selector, scheme) =>
    new RegExp(`${selector}\\s*\\{[^}]*--lightningcss-${scheme}:\\s*initial`).test(css);
  if (css.includes('var(--lightningcss-') && !(has('(?:^|[^\\w ] *)\\.ob-able', 'light') && has('\\.dark \\.ob-able', 'dark'))) {
    throw new Error('Able colours have no scheme: set color-scheme on .ob-able and .dark .ob-able');
  }
  for (const [, text] of css.matchAll(/([^{};]*:has\([^{};]*)\{/g)) {
    const prelude = text.slice(text.lastIndexOf('`') + 1).trim();
    if (prelude.startsWith('@') && !prelude.startsWith('@scope')) continue;
    const selectors = prelude.startsWith('@') ? groups(prelude).flatMap(([, inner]) => split(inner, ',')) : split(prelude, ',');
    const bare = selectors.find((selector) => selector.includes(':has(') && !named(selector));
    if (bare) throw new Error(`Able styles contain a bare :has(): ${bare.trim()}`);
  }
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
