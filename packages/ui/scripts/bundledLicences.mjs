/** Writes the licence of every npm package this build carries a copy of. The library
 *  leaves its dependencies to whoever installs it, so that is only the few it bundles. */
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

export const LICENCES_FILE = 'THIRD-PARTY-LICENSES.txt';

/** The folder of the npm package a module belongs to. */
const packageOf = (id) => /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(id.replaceAll('\\', '/'))?.[1];

/** @param {string[]} ids the modules whose code is in the build
 *  @param {string[]} expected the packages it may copy, and must */
export function licencesFor(ids, expected) {
  const folders = new Set(ids.map(packageOf).filter((folder) => folder && existsSync(join(folder, 'package.json'))));
  const entries = new Map([...folders].map((folder) => {
    const {name, version, license} = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
    const texts = readdirSync(folder).filter((file) => /^(?:licen[cs]e|notice)/i.test(file)).sort();
    if (!texts.length) throw new Error(`${name} is bundled, but has no licence file to ship with it`);
    return [name, [`${name} ${version} (${license})`, ...texts.map((file) => readFileSync(join(folder, file), 'utf8').trim())].join('\n\n')];
  }));
  const found = [...entries.keys()].sort().join(', ');
  const wanted = [...expected].sort().join(', ');
  if (found !== wanted) throw new Error(`The build bundles ${found || 'nothing'}, not ${wanted}`);
  return [...entries].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, text]) => text).join(`\n\n${'-'.repeat(80)}\n\n`);
}

export function bundledLicences(expected) {
  return {
    name: 'openbook-bundled-licences',
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter((file) => file.type === 'chunk');
      const ids = chunks.flatMap((chunk) => Object.entries(chunk.modules).filter(([, module]) => module.renderedLength > 0).map(([id]) => id));
      this.emitFile({type: 'asset', fileName: LICENCES_FILE, source: `${licencesFor(ids, expected)}\n`});
    },
  };
}
