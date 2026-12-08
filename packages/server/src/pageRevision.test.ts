import {racePageWrites} from './testUtils/pageRevisionScenarios';
import {afterAll, beforeAll, expect, test} from 'vitest';
import {emptyPageSnapshot} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {runMigrations} from './migrations';

let db: PgliteDb;
let store: PageStore;
beforeAll(async () => { db = await PgliteDb.create('memory://'); store = new PageStore(db); await store.migrate(); });
afterAll(async () => { await db.close(); });

test('page revisions survive reload, no-op saves, and concurrent writes', async () => {
  const page = await store.upsertPage({name: 'revision', data: emptyPageSnapshot()});
  expect(page.rev).toBe(1);
  expect((await store.upsertPage(page)).rev).toBe(1);
  const writes = await Promise.all(['first', 'second'].map(name => store.upsertPage({...page, name})));
  expect(writes.map(p => p.rev)).toEqual([2, 3]);
  expect((await new PageStore(db).getPage(page.id))?.rev).toBe(3);
  expect((await store.renamePage(page.id, 'renamed'))?.rev).toBe(4);
});

test('migration backfills existing pages and remains idempotent', async () => {
  const old = await PgliteDb.create('memory://');
  try {
    await runMigrations(old);
    await old.query('DROP TRIGGER IF EXISTS page_revision ON pages');
    await old.query('ALTER TABLE pages DROP COLUMN rev');
    await old.query('ALTER TABLE pages DROP COLUMN content_epoch');
    await old.query('DROP TABLE page_revision_watermarks');
    await old.query('DELETE FROM _migrations WHERE name = \'0033_page_revision_watermarks\'');
    await old.query('DELETE FROM _migrations WHERE name = \'0032_page_revision\'');
    await old.query('INSERT INTO pages (id, name) VALUES (\'00000000-0000-0000-0000-000000000001\', \'old\')');
    await runMigrations(old);
    await runMigrations(old);
    expect((await new PageStore(old).getPage('00000000-0000-0000-0000-000000000001'))?.rev).toBe(1);
  } finally { await old.close(); }
});

test.each([false, true])('binary captures merge in either forced commit order (reverse=%s)', async reverse => {
  const Y = await import('yjs');
  const {encodeServerBlockDoc} = await import('./collabPersist');
  const seed = new Y.Doc();
  const block = new Y.Map(); block.set('id', 'p'); block.set('type', 'paragraph');
  block.set('text', new Y.Text('base')); seed.getArray('blocks').push([block]);
  const snap = (doc: InstanceType<typeof Y.Doc>) => ({...emptyPageSnapshot(), editor: 'blocks', blockdoc: encodeServerBlockDoc(doc)});
  const page = await store.upsertPage({name: 'merge', data: snap(seed)});
  const peers = [new Y.Doc(), new Y.Doc()];
  for (const peer of peers) Y.applyUpdate(peer, Y.encodeStateAsUpdate(seed));
  for (const [i, peer] of peers.entries()) (peer.getArray<InstanceType<typeof Y.Map>>('blocks').get(0).get('text') as InstanceType<typeof Y.Text>).insert(4, ` edit${i}`);
  const captures = peers.map(snap);
  const {racePageWrites} = await import('./testUtils/pageRevisionScenarios');
  const result = await racePageWrites([db, db], captures.map(data => ({...page, data, expectedRev: page.rev})), reverse ? 1 : 0);
  expect(result.every(item => item.status === 'fulfilled')).toBe(true);
  const loaded = (await new PageStore(db).getPage(page.id))!;
  const fresh = new Y.Doc(); Y.applyUpdate(fresh, Buffer.from((loaded.data.blockdoc as {update: string}).update, 'base64'));
  const text = (fresh.getArray<InstanceType<typeof Y.Map>>('blocks').get(0).get('text') as InstanceType<typeof Y.Text>).toString();
  expect(text).toContain('edit0'); expect(text).toContain('edit1');
  expect(loaded.rev).toBe(3);
  for (const doc of [seed, ...peers, fresh]) doc.destroy();
});

test('C5-JSON stale tool write is refused; re-read/reapply keeps user and tool edits', async () => {
  const {appendTextToSnapshot, textSnapshot, snapshotText, PageRevisionConflictError, modifyPage} = await import('@book.dev/sdk');
  const Y = await import('yjs');
  const {encodeServerBlockDoc} = await import('./collabPersist');
  const doc = new Y.Doc(), block = new Y.Map();
  block.set('id', 'p'); block.set('type', 'paragraph'); block.set('text', new Y.Text('base'));
  doc.getArray('blocks').push([block]);
  const stale = await store.upsertPage({name: 'json', data: {...textSnapshot(), blockdoc: encodeServerBlockDoc(doc)}});
  (block.get('text') as InstanceType<typeof Y.Text>).insert(4, ' user edit');
  const user = await store.upsertPage({...stale, data: {...stale.data, blockdoc: encodeServerBlockDoc(doc)}});
  await expect(store.upsertPage({...stale, expectedRev: stale.rev, data: appendTextToSnapshot(stale.data, 'agent', 'agent')})).rejects.toBeInstanceOf(PageRevisionConflictError);
  expect((await store.getPage(stale.id))?.rev).toBe(user.rev);
  await modifyPage({getPage: id => store.getPage(id), savePage: input => store.upsertPage(input)}, stale.id,
    page => ({...page, data: appendTextToSnapshot(page.data, 'agent', 'agent')}));
  const reload = (await new PageStore(db).getPage(stale.id))!;
  expect(snapshotText(reload.data)).toBe('base user edit\nagent');
  const binary = new Y.Doc(); Y.applyUpdate(binary, Buffer.from((reload.data.blockdoc as {update: string}).update, 'base64'));
  expect(encodeServerBlockDoc(binary).blocks).toEqual((reload.data.blockdoc as {blocks: unknown}).blocks);
  doc.destroy(); binary.destroy();
});

test('explicit reseed replaces history; pre-epoch captures and corrupt/foreign updates are refused without revision changes', async () => {
  const Y = await import('yjs');
  const {encodeServerBlockDoc} = await import('./collabPersist');
  const {PageRevisionConflictError} = await import('@book.dev/sdk');
  const doc = new Y.Doc(), block = new Y.Map();
  block.set('id', 'p'); block.set('type', 'paragraph'); block.set('text', new Y.Text('base'));
  doc.getArray('blocks').push([block]);
  const page = await store.upsertPage({name: 'restore', data: {...emptyPageSnapshot(), blockdoc: encodeServerBlockDoc(doc)}});
  const restored = await store.upsertPage({...page, data: {...page.data, blockdoc: {...encodeServerBlockDoc(doc), blocks: [{id: 'p', type: 'paragraph', text: [{t: 'restored'}]}]}}}, undefined, {captureMode: 'force'});
  expect(restored.rev).toBe(2); expect(restored.contentEpoch).toBe(2);
  await expect(store.upsertPage({...page, expectedRev: page.rev})).rejects.toBeInstanceOf(PageRevisionConflictError);
  for (const update of ['!!!!', 'YWJj', (page.data.blockdoc as {update: string}).update]) {
    await expect(store.upsertPage({...restored, expectedRev: restored.rev, data: {...restored.data, blockdoc: {update}}})).rejects.toBeInstanceOf(PageRevisionConflictError);
    expect(await new PageStore(db).getPage(page.id)).toMatchObject(restored);
  }
  doc.destroy();
});

test('KNOWN VIOLATION C5-JSON-LEGACY stale revision-less JSON visibly removes an edit it never read', async () => {
  const Y = await import('yjs');
  const {encodeServerBlockDoc} = await import('./collabPersist');
  const {appendTextToSnapshot, snapshotText} = await import('@book.dev/sdk');
  const doc = new Y.Doc(), block = new Y.Map();
  block.set('id', 'p'); block.set('type', 'paragraph'); block.set('text', new Y.Text('base'));
  doc.getArray('blocks').push([block]);
  const stale = await store.upsertPage({name: 'legacy', data: {...emptyPageSnapshot(), editor: 'blocks', blockdoc: encodeServerBlockDoc(doc)}});
  (block.get('text') as InstanceType<typeof Y.Text>).insert(4, ' user');
  const edited = await store.upsertPage({...stale, data: {...stale.data, blockdoc: encodeServerBlockDoc(doc)}});
  const legacy = await store.upsertPage({...stale, data: appendTextToSnapshot(stale.data, 'agent', 'agent')});
  expect(legacy.rev).toBe(edited.rev! + 1);
  Y.applyUpdate(doc, Buffer.from((legacy.data.blockdoc as {update: string}).update, 'base64'));
  expect((block.get('text') as InstanceType<typeof Y.Text>).toString()).toBe('base');
  expect(snapshotText((await new PageStore(db).getPage(stale.id))!.data)).toBe('base\nagent');
  doc.destroy();
});

test('bounded deletion/insert corpus matches CRDT union rather than replacement', async () => {
  const {revisionFuzz} = await import('./testUtils/pageRevisionScenarios');
  await revisionFuzz(db, process.env.OPENBOOK_VERIFY_LARGE ? 300 : 30);
}, 90_000);

test('large-page merge cost is measured, not a CI timing gate', async () => {
  const {revisionCost} = await import('./testUtils/pageRevisionScenarios');
  await revisionCost(db);
}, 90_000);

test('KNOWN VIOLATION C5-EDITORJS-LEGACY a revision-less pre-restore capture replaces an EditorJS-only restore; strict mode closes it', async () => {
  const {revisionDoc} = await import('./testUtils/pageRevisionScenarios');
  const {encodeServerBlockDoc} = await import('./collabPersist');
  const {snapshotText, PageRevisionConflictError} = await import('@book.dev/sdk');
  const doc = revisionDoc();
  const old = await store.upsertPage({name: 'old binary', data: {...emptyPageSnapshot(), editor: 'blocks', blockdoc: encodeServerBlockDoc(doc)}});
  const legacy = {...emptyPageSnapshot(), editorjs: {blocks: [{id: 'restored', type: 'paragraph', data: {text: 'restored legacy'}}]}};
  const restored = await store.upsertPage({...old, data: legacy}, undefined, {captureMode: 'force'});
  expect(restored.contentEpoch).toBe(2);
  await expect(store.upsertPage({...old, expectedRev: old.rev})).rejects.toBeInstanceOf(PageRevisionConflictError);
  const strict = new PageStore(db, undefined, false, true);
  await expect(strict.upsertPage(old)).rejects.toMatchObject({reason: 'revision-required'});
  expect(snapshotText((await store.getPage(old.id))!.data)).toBe('restored legacy');
  await store.upsertPage(old); // explicit compatibility exception, same as main
  expect(snapshotText((await new PageStore(db).getPage(old.id))!.data)).toBe('base 0');
  doc.destroy();
});

test.each([false, true])('independent modern JSON seeds converge in either commit order (reverse=%s)', async reverse => {
  const {seedJsonPage} = await import('@book.dev/ui/verification');
  const {encodeSnapshot, blockText, findBlock, decodeSnapshot} = await import('@book.dev/ui/verification');
  const initial = {...emptyPageSnapshot(), editor: 'blocks', blockdoc: {blocks: [{id: 'p', type: 'paragraph', text: [{t: 'base'}]}]}};
  const page = await store.upsertPage({name: 'same JSON', data: initial});
  const docs = await Promise.all([seedJsonPage(page.id, initial, page.rev), seedJsonPage(page.id, initial, page.rev)]);
  docs.forEach((doc, i) => blockText(findBlock(doc, 'p')!.block)!.insert(4, ` writer${i}`));
  const writes = await racePageWrites([db, db], docs.map(doc => ({...page, expectedRev: page.rev, data: {...initial, blockdoc: encodeSnapshot(doc)}})), reverse ? 1 : 0);
  expect(writes.every(write => write.status === 'fulfilled')).toBe(true);
  const fresh = decodeSnapshot((await new PageStore(db).getPage(page.id))!.data.blockdoc as ReturnType<typeof encodeSnapshot>);
  const text = blockText(findBlock(fresh, 'p')!.block)!.toString();
  expect(text).toContain('writer0'); expect(text).toContain('writer1');
  expect(fresh.getArray('blocks').length).toBe(1);
  docs.forEach(doc => doc.destroy()); fresh.destroy();
});

test.each([false, true])('KNOWN VIOLATION C5-BINARY-LEGACY mixed-version random seed replaces modern typing or fences its pending save (reverse=%s)', async reverse => {
  const {seedJsonPage} = await import('@book.dev/ui/verification');
  const {encodeSnapshot, blockText, findBlock, decodeSnapshot} = await import('@book.dev/ui/verification');
  const initial = {...emptyPageSnapshot(), editor: 'blocks', blockdoc: {v: 1 as const, update: '', blocks: [{id: 'p', type: 'paragraph', text: [{t: 'base'}]}]}};
  const page = await store.upsertPage({name: 'mixed JSON', data: initial});
  const docs = [decodeSnapshot(initial.blockdoc), await seedJsonPage(page.id, initial, page.rev)];
  docs.forEach((doc, i) => blockText(findBlock(doc, 'p')!.block)!.insert(4, ` writer${i}`));
  const [first, second] = reverse ? [1, 0] : [0, 1];
  const writes = await racePageWrites([db, db], docs.map((doc, i) => ({...page, expectedRev: i ? page.rev : undefined, data: {...initial, blockdoc: encodeSnapshot(doc)}})), first);
  expect(writes[first].status).toBe('fulfilled');
  if (second === 0) expect(writes[second].status).toBe('fulfilled'); // legacy writer replaces compatibly
  else expect(writes[second]).toMatchObject({status: 'rejected', reason: {reason: 'stale-base'}});
  const fresh = decodeSnapshot((await new PageStore(db).getPage(page.id))!.data.blockdoc as ReturnType<typeof encodeSnapshot>);
  expect(fresh.getArray('blocks').length).toBe(1);
  expect(blockText(findBlock(fresh, 'p')!.block)!.toString()).toBe('base writer0');
  expect(blockText(findBlock(docs[second], 'p')!.block)!.toString()).toBe(`base writer${second}`); // retained for explicit recovery
  docs.forEach(doc => doc.destroy()); fresh.destroy();
});

test('overlapping JSON CAS writes in both orders re-read/reapply and reload both edits', async () => {
  const {jsonCasRace} = await import('./testUtils/pageRevisionScenarios');
  await jsonCasRace(db);
});

test.each([0, 1])('explicit replacement and stale binary race refuse the loser and reload the winner (first=%s)', async first => {
  const {revisionDoc} = await import('./testUtils/pageRevisionScenarios');
  const {encodeServerBlockDoc} = await import('./collabPersist');
  const {snapshotText} = await import('@book.dev/sdk');

  const doc = revisionDoc();
  const page = await store.upsertPage({data: {...emptyPageSnapshot(), blockdoc: encodeServerBlockDoc(doc)}});
  (doc.getArray<import('yjs').Map<unknown>>('blocks').get(0).get('text') as import('yjs').Text).insert(0, 'late ');
  const result = await racePageWrites([db, db], [
    {...page, expectedRev: page.rev, replace: true, data: {...page.data, blockdoc: {blocks: [{id: 'replacement', type: 'paragraph', text: [{t: 'restored'}]}]}}},
    {...page, expectedRev: page.rev, data: {...page.data, blockdoc: encodeServerBlockDoc(doc)}},
  ], first);
  expect(result[first].status).toBe('fulfilled');
  expect(result[1 - first]).toMatchObject({status: 'rejected', reason: {code: 'page-revision-conflict'}});
  const fresh = (await new PageStore(db).getPage(page.id))!;
  expect(fresh.rev).toBe(2);
  expect(snapshotText(fresh.data)).toBe(first === 0 ? 'restored' : 'late base 0');
  doc.destroy();
});

test.each(['!!!!', 'YWJj'])('a corrupt binary cannot create a new durable page (%s)', async update => {
  const id = crypto.randomUUID();
  await expect(store.upsertPage({id, data: {...emptyPageSnapshot(), blockdoc: {update, blocks: []}}})).rejects.toMatchObject({status: 400});
  expect(await new PageStore(db).getPage(id)).toBeNull();
});

test('KNOWN VIOLATION C5-EDITORJS-WRITE a revision-less EditorJS body visibly replaces binary; forced history makes the exact prior state recoverable', async () => {
  const {revisionDoc} = await import('./testUtils/pageRevisionScenarios');
  const {encodeServerBlockDoc} = await import('./collabPersist');
  const {snapshotText} = await import('@book.dev/sdk');
  const doc = revisionDoc();
  const first = await store.upsertPage({data: {...emptyPageSnapshot(), blockdoc: encodeServerBlockDoc(doc)}});
  const text = doc.getArray<import('yjs').Map<unknown>>('blocks').get(0).get('text') as import('yjs').Text;
  text.insert(0, 'confirmed ');
  const before = await store.upsertPage({...first, data: {...first.data, blockdoc: encodeServerBlockDoc(doc)}});
  const input = {...before, data: {...emptyPageSnapshot(), editorjs: {blocks: [{type: 'paragraph', data: {text: 'legacy write'}}]}}};
  await expect(new PageStore(db, undefined, false, true).upsertPage(input)).rejects.toMatchObject({reason: 'revision-required'});
  expect((await store.getPage(first.id))?.rev).toBe(before.rev);
  const replaced = await store.upsertPage(input);
  expect(replaced.contentEpoch).toBe(replaced.rev);
  expect(snapshotText((await new PageStore(db).getPage(first.id))!.data)).toBe('legacy write');
  const versions = await store.listPageVersions(first.id);
  const captured = await Promise.all(versions.map(version => store.getPageVersion(first.id, version.id)));
  const exact = captured.find(version => version && snapshotText(version.data) === 'confirmed base 0');
  expect(exact, 'replacement must bypass the normal history coalesce window').toBeDefined();
  await store.upsertPage({...replaced, data: exact!.data}, undefined, {captureMode: 'force'});
  expect(snapshotText((await new PageStore(db).getPage(first.id))!.data)).toBe('confirmed base 0');
  doc.destroy();
});


test('M6 binary and JSON mirror patches survive compatible checkpoints, both forced orders and reload', async () => {
  const {mirrorCheckpointRace} = await import('./testUtils/pageRevisionScenarios');
  await mirrorCheckpointRace(db);
});
