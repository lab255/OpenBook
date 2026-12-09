import ts from 'typescript';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve, join} from 'node:path';
import {mkdtempSync, mkdirSync, symlinkSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
const main = 'a99c1acbf0a8d1f6a4031e47410494e11d35c210';
const reviewed = 'f57ee2ac6f4b8a031fc3096b551899e112649923';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const src = resolve(root, 'packages/server/src');
const prelude = `const measureRevisionCost = (key, fn) => {const meter = globalThis.__revisionCost; if (!meter) return fn(); const start = performance.now(); try {return fn();} finally {meter[key] = (meter[key] ?? 0) + performance.now() - start;}};\n`;

let mainTree;
function cleanupMain() {
  if (!mainTree) return;
  rmSync(mainTree, {recursive:true, force:true}); mainTree = undefined;
}
process.once('exit', cleanupMain);
function archiveMain() {
  if (mainTree) return mainTree;
  mainTree = realpathSync(mkdtempSync(join(tmpdir(), 'openbook-main-parity-')));
  const archive = execFileSync('git', ['archive', main, 'packages/server/src', 'packages/server/package.json', 'packages/sdk'], {cwd: root, maxBuffer: 64*1024*1024});
  execFileSync('tar', ['-x', '-C', mainTree], {input: archive});
  for (const pkg of ['server', 'sdk']) {
    mkdirSync(join(mainTree, 'packages', pkg), {recursive:true});
    symlinkSync(join(root, 'packages', pkg, 'node_modules'), join(mainTree, 'packages', pkg, 'node_modules'), 'dir');
  }
  return mainTree;
}

/** Test-only instrumentation and actual pinned-main source loading. No vendored store. */
export function revisionCostPlugin() {
  return {name: 'revision-cost-probe', enforce: 'pre',
    closeBundle() { cleanupMain(); },
    async resolveId(id, importer) {
      if(id==='virtual:revision-main-provenance')return '\0'+id;
      // Every relative server dependency and the SDK come from one git archive,
      // not head modules under a pinned store.ts wrapper.
      const mainEntry = id.match(/^virtual:revision-main-(\w+)$/);
      if (mainEntry) return join(archiveMain(), 'packages/server/src', `${mainEntry[1]}.ts`);
      if (id === '@book.dev/sdk' && importer?.startsWith(mainTree ?? '\0never'))
        return join(archiveMain(), 'packages/sdk/src/index.ts');
      if (/^virtual:revision-(main|reviewed)-/.test(id) && !id.startsWith('virtual:revision-main-ui-')) return `\0${id}.ts`;
      if (importer?.startsWith('\0virtual:revision-') && !importer.startsWith('\0virtual:revision-main-ui-')) return this.resolve(id, resolve(src, 'store.ts'), {skipSelf:true});
    },
    load(id) {
      if(id==='\0virtual:revision-main-provenance'){
        const tree=archiveMain(),paths=['packages/server/src/collabPersist.ts','packages/server/src/store.ts','packages/server/src/migrations.ts','packages/sdk/src/index.ts'];
        return `export default ${JSON.stringify(Object.fromEntries(paths.map(path=>[path,{path:join(tree,path),source:readFileSync(join(tree,path),'utf8')}])))};`;
      }
      const match = id.match(/^\0virtual:revision-(main|reviewed)-(\w+)\.ts$/);
      if (!match) return;
      const variant = match[1], file = `${match[2]}.ts`, commit = variant === 'main' ? main : reviewed;
      let source;
      try {source = execFileSync('git', ['show', `${commit}:packages/server/src/${file}`], {cwd: root, encoding: 'utf8'});}
      catch {throw new Error(`Revision cost baseline requires git fetch origin ${commit}`);}
      source = source.replace(/from '(\.\/[^']+)'/g, (_, path) => {
        const pinned = path === './migrations' || (variant === 'reviewed' && ['./pageContent', './collabPersist'].includes(path));
        return `from '${pinned ? `virtual:revision-${variant}-${path.slice(2)}` : resolve(src, path)}'`;
      });
      source = instrument(source, `/server/src/${file}`) ?? source;
      return ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022}}).outputText;
    },
    transform(code, id) {return instrument(code, id);},
  };
}
function instrument(code, id) {
      if (id.endsWith('/server/src/pageContent.ts')) {
        code = code.replace('function decode(value: string): Y.Doc {', 'function decode(value: string): Y.Doc {return measureRevisionCost("decode",()=>decodeRaw(value));}\nfunction decodeRaw(value: string): Y.Doc {');
        code = code.replace('function sameHistory(a:ReturnType<typeof updateEvidence>,b:ReturnType<typeof updateEvidence>):number {', 'function sameHistory(a:ReturnType<typeof updateEvidence>,b:ReturnType<typeof updateEvidence>):number {return measureRevisionCost("history",()=>sameHistoryRaw(a,b));}\nfunction sameHistoryRaw(a:ReturnType<typeof updateEvidence>,b:ReturnType<typeof updateEvidence>):number {');
        code = code.replace('function updateEvidence(update: Uint8Array) {', 'function updateEvidence(update: Uint8Array) {return measureRevisionCost("decode",()=>evidenceRaw(update));}\nfunction evidenceRaw(update: Uint8Array) {');
        code = code.replace('const bytes = (value: string) => Uint8Array.from(atob(value), ch => ch.charCodeAt(0));', 'const bytes = (value: string) => measureRevisionCost("decode",()=>Uint8Array.from(atob(value), ch => ch.charCodeAt(0)));');
        code = code.replace('Y.applyUpdate(doc, covers(sent, stored) ? sentBytes : Y.mergeUpdates([storedBytes, sentBytes]));', 'const combined = covers(sent, stored) ? sentBytes : measureRevisionCost("merge",()=>Y.mergeUpdates([storedBytes, sentBytes])); measureRevisionCost("decode",()=>Y.applyUpdate(doc, combined));');
        code = code.replace('Y.applyUpdate(doc, Y.encodeStateAsUpdate(next));', 'const encoded = measureRevisionCost("encode",()=>Y.encodeStateAsUpdate(next)); measureRevisionCost("merge",()=>Y.applyUpdate(doc, encoded));');
        return prelude + code;
      }
      if (id.endsWith('/server/src/collabPersist.ts')) {
        code = code.replace('export function docToBlocksJSON(doc: Y.Doc): ServerBlockJSON[] {', 'export function docToBlocksJSON(doc: Y.Doc): ServerBlockJSON[] {return measureRevisionCost("projection",()=>projectRaw(doc));}\nfunction projectRaw(doc: Y.Doc): ServerBlockJSON[] {');
        code = code.replace('update: (() => {', 'update: measureRevisionCost("encode",() => {').replace('})(),\n    blocks,', '}),\n    blocks,');
        return prelude + code;
      }
}
