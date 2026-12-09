/** Reproduce the two-seed race using the pinned main store/migrations, not a
 * vendored implementation. Temporary source files are always removed. */
import {execFileSync} from 'node:child_process';
import {writeFile, unlink} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import * as Y from 'yjs';
import {PgliteDb} from '../src/db';
import {emptyPageSnapshot, snapshotText} from '@book.dev/sdk';

const main = 'a99c1acbf0a8d1f6a4031e47410494e11d35c210';
const storeFile = new URL('../src/.revision-main-store.ts', import.meta.url);
const migrationsFile = new URL('../src/.revision-main-migrations.ts', import.meta.url);
let db: PgliteDb | undefined;
try {
  const source = (path: string) => execFileSync('git', ['show', `${main}:${path}`], {encoding: 'utf8'});
  await writeFile(storeFile, source('packages/server/src/store.ts').replace("from './migrations'", "from './.revision-main-migrations'"));
  await writeFile(migrationsFile, source('packages/server/src/migrations.ts'));
  const {PageStore} = await import(storeFile.href);
  Object.assign(globalThis, {__OB_SAFE_EXPORT_VIEWER__: false});
  const {decodeSnapshot, encodeSnapshot, blockText, findBlock} = await import('../../ui/src/blockeditor/model');
  db = await PgliteDb.create('memory://'); const store = new PageStore(db); await store.migrate();
  const cases: unknown[] = [];
  for (const relay of [false, true]) for (const reverse of [false, true]) {
    const initial = {...emptyPageSnapshot(), editor: 'blocks', blockdoc: {v: 1, update: '', blocks: [{id: 'p', type: 'paragraph', text: [{t: 'base'}]}]}};
    const page = await store.upsertPage({name: 'two seeds', data: initial});
    const docs = [decodeSnapshot(initial.blockdoc), decodeSnapshot(initial.blockdoc)];
    docs.forEach((doc, i) => blockText(findBlock(doc, 'p')!.block)!.insert(4, i ? ' B' : ' A'));
    if (relay) { const captures = docs.map(doc => Y.encodeStateAsUpdate(doc)); Y.applyUpdate(docs[0], captures[1]); Y.applyUpdate(docs[1], captures[0]); }
    for (const i of reverse ? [1, 0] : [0, 1]) await store.upsertPage({...page, data: {...initial, blockdoc: encodeSnapshot(docs[i])}});
    const saved = await new PageStore(db).getPage(page.id);
    const fresh = decodeSnapshot(saved.data.blockdoc);
    const texts = fresh.getArray<Y.Map<unknown>>('blocks').toArray().map(block => (block.get('text') as Y.Text).toString()).sort();
    cases.push({relay, reverse, texts, blocks: texts.length});
    docs.forEach(doc => doc.destroy()); fresh.destroy();
  }
  const priorDoc = decodeSnapshot({v: 1, update: '', blocks: [{id: 'p', type: 'paragraph', text: [{t: 'pre-restore'}]}]});
  const prior = await store.upsertPage({name: 'restore', data: {...emptyPageSnapshot(), editor: 'blocks', blockdoc: encodeSnapshot(priorDoc)}});
  await store.upsertPage({...prior, data: {...emptyPageSnapshot(), editorjs: {blocks: [{id: 'legacy', type: 'paragraph', data: {text: 'restored'}}]}}}, undefined, {captureMode: 'force'});
  await store.upsertPage(prior);
  const restored = decodeSnapshot((await store.getPage(prior.id)).data.blockdoc);
  const legacyRestore = blockText(findBlock(restored, 'p')!.block)!.toString();
  restored.destroy(); priorDoc.destroy();
  const writerDoc = decodeSnapshot({v: 1, update: '', blocks: [{id: 'p', type: 'paragraph', text: [{t: 'base'}]}]});
  const writerBase = await store.upsertPage({name: 'legacy write', data: {...emptyPageSnapshot(), blockdoc: encodeSnapshot(writerDoc)}});
  blockText(findBlock(writerDoc, 'p')!.block)!.insert(0, 'confirmed ');
  await store.upsertPage({...writerBase, data: {...writerBase.data, blockdoc: encodeSnapshot(writerDoc)}});
  await store.upsertPage({...writerBase, data: {...emptyPageSnapshot(), editorjs: {blocks: [{type: 'paragraph', data: {text: 'legacy write'}}]}}});
  const history = await Promise.all((await store.listPageVersions(writerBase.id)).map((version: {id: string}) => store.getPageVersion(writerBase.id, version.id)));
  const legacyWrite = {text: snapshotText((await store.getPage(writerBase.id)).data),
    exactPriorCaptured: history.some((version: {data: import('@book.dev/sdk').PageSnapshot}) => snapshotText(version.data) === 'confirmed base')};
  writerDoc.destroy();
  const destination = new URL('../../ui/src/blockeditor/__tests__/fixtures/revision-main-seeds.json', import.meta.url);
  await writeFile(destination, JSON.stringify({main, cases, legacyRestore, legacyWrite}, null, 2) + '\n');
  console.log(fileURLToPath(destination), JSON.stringify(cases));
} finally {
  await db?.close();
  await Promise.all([storeFile, migrationsFile].map(path => unlink(path).catch(() => undefined)));
}
