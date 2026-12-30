import {expect, test} from 'vitest';
import * as Y from 'yjs';
import {emptyPageSnapshot, type PageMeta, type StoredPage} from '@book.dev/sdk';
import {tableMergeCells, docToJSON, encodeSnapshot, create, operations, findBlock, blockText, seed, projectCanvas, registerPropsProjection} from '@book.dev/ui/verification';
import {createApp} from './app';
import {PgliteDb} from './db';
import {PageHub} from './hub';
import {LocalDataClient} from './localClient';
import {mergePageContent} from './pageContent';
import {PageStore} from './store';

const page = (doc: Y.Doc): StoredPage => ({id: 'p', rev: 1, name: 'p', data: {...emptyPageSnapshot(), editor: 'blocks', blockdoc: encodeSnapshot(doc)}, properties: {}, parentId: null, databaseId: null, hostedDatabaseId: null, deletedAt: null, createdAt: '', updatedAt: ''});
const reload = (data: StoredPage['data']) => { const doc = new Y.Doc(); Y.applyUpdate(doc, Buffer.from((data.blockdoc as {update: string}).update, 'base64')); return doc; };

test('JSON table subtree seed round-trips sorted cells, spans and generated ids', () => {
  for (let n = 0; n < 24; n++) {
    const doc = create(0);
    for (let i = 0; i < n % 5; i++) operations.row(doc);
    if (n % 2) operations.rowMove(doc);
    if (n % 3) operations.column(doc);
    if (n % 4 === 0) tableMergeCells(doc, 'table', {top: 0, left: 0, bottom: 0, right: 1});
    const before = page(doc);
    const blocks = docToJSON(doc);
    const table = blocks.find(block => block.id === 'table')!;
    table.props = {...table.props, test: n};
    const changed = mergePageContent(before, {...before.data, blockdoc: {blocks}});
    const fresh = reload(changed);
    expect(docToJSON(fresh)).toEqual(blocks);
    fresh.destroy(); doc.destroy();
  }
});

test.each(['constant', 'variable'] as const)('canvas subtree reseeding retains %s pressure; shared server projection matches the client', mode => {
  const unregister = registerPropsProjection('canvas', projectCanvas);
  const doc = new Y.Doc(); Y.applyUpdate(doc, seed(mode));
  try {
    const before = page(doc), blocks = docToJSON(doc);
    blocks[0].props = {...blocks[0].props, width: 777};
    const changed = mergePageContent(before, {...before.data, blockdoc: {blocks}});
    const fresh = reload(changed);
    try {
      expect(docToJSON(fresh)).toEqual(blocks); // editor seed/project round-trip
      const plain = JSON.parse(JSON.stringify(changed.blockdoc)).blocks;
      expect(plain).toEqual(blocks); // existing C7-SERVER-PROJECTION, separate worker
    } finally { fresh.destroy(); }
  } finally { doc.destroy(); unregister(); }
});

test('KNOWN VIOLATION C5-JSON-LEGACY table JSON replacement loses unconfirmed edits inside that block, even with a current revision', () => {
  const doc = create(0), before = page(doc), peer = reload(before.data);
  const table = findBlock(peer, 'table')!.block;
  const row = (table.get('children') as Y.Array<Y.Map<unknown>>).get(0);
  const cell = (row.get('children') as Y.Array<Y.Map<unknown>>).get(0);
  (cell.get('text') as Y.Text).insert(0, 'unconfirmed');
  blockText(findBlock(peer, 'a')!.block)!.insert(0, 'outside ');
  const blocks = docToJSON(doc); blocks.find(b => b.id === 'table')!.props = {tool: true};
  const accepted = mergePageContent(before, {...before.data, blockdoc: {blocks}});
  const late = mergePageContent({...before, data: accepted}, {...before.data, blockdoc: encodeSnapshot(peer)});
  const fresh = reload(late);
  try {
    expect(JSON.stringify(docToJSON(fresh))).not.toContain('unconfirmed');
    expect(blockText(findBlock(fresh, 'a')!.block)!.toString()).toBe('outside abc');
  } finally { fresh.destroy(); doc.destroy(); peer.destroy(); }
});

test('H1 historical surrogate splits never make a lineage foreign to itself',()=>{
  const alphabet=['😀','😁','👩‍🚀','👨‍👩‍👧‍👦','é','è','𐐀','𐐁','a'];
  const count=process.env.OPENBOOK_VERIFY_LARGE?16800:600;
  for(let i=0;i<count;i++){
    const doc=new Y.Doc(),block=new Y.Map<unknown>(),text=new Y.Text();
    block.set('id','p');block.set('type','paragraph');block.set('text',text);doc.getArray('blocks').push([block]);
    let state=i+1;const next=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state;};
    text.insert(0,'x'+Array.from({length:3+next()%12},()=>alphabet[next()%alphabet.length]).join('')+'y');
    const before=page(doc),peer=reload(before.data);
    // Pre-upgrade clients/Yjs can split at any UTF-16 offset. The new server
    // must accept that actual history even when Yjs repaired a split surrogate.
    const at=1+next()%(text.length-1);text.delete(at,1+next()%Math.min(5,text.length-at));
    if(i%2)text.insert(at,alphabet[next()%alphabet.length]);
    const capture={...before.data,blockdoc:encodeSnapshot(doc)};
    expect(()=>mergePageContent(before,capture),`seed ${i}`).not.toThrow();
    const peerText=blockText(findBlock(peer,'p')!.block)!;peerText.insert(peerText.length,' PEER');
    const merged=mergePageContent({...before,data:page(peer).data},capture),fresh=reload(merged);
    expect(JSON.stringify(docToJSON(fresh))).toContain('PEER');
    fresh.destroy();peer.destroy();doc.destroy();
  }
});

test('KNOWN VIOLATION C5-SURROGATE-COLLISION split erased pair hides a forced client-id collision',()=>{
  const make=(value:string)=>{const doc=new Y.Doc();doc.clientID=1;const b=new Y.Map<unknown>();b.set('id','p');b.set('type','paragraph');b.set('text',new Y.Text(value));doc.getArray('blocks').push([b]);return doc;};
  const stored=make('x😀y'),foreign=make('x😁y');
  try{
    blockText(findBlock(stored,'p')!.block)!.delete(1,1);
    const accepted=mergePageContent(page(stored),page(foreign).data),fresh=reload(accepted);
    try{expect(docToJSON(fresh)).toEqual(docToJSON(stored));}finally{fresh.destroy();}
  }finally{stored.destroy();foreign.destroy();}
});

test('KNOWN VIOLATION C5-MALFORMED-UTF16 raw edits of malformed text can be false-foreign',()=>{
  let refusals=0;
  for(let seed=0;seed<200;seed++){
    const doc=new Y.Doc(),b=new Y.Map<unknown>(),t=new Y.Text();b.set('id','p');b.set('type','paragraph');b.set('text',t);doc.getArray('blocks').push([b]);
    let state=seed+1;const next=()=>state=(Math.imul(state,1664525)+1013904223)>>>0;
    const alphabet=['😀','\ud800','\udc00','\ufffd','x'];
    t.insert(0,Array.from({length:8},()=>alphabet[next()%alphabet.length]).join(''));
    const before=page(doc);
    for(let i=0;i<5;i++){const at=next()%(t.length+1);t.insert(at,alphabet[next()%alphabet.length]);}
    try{mergePageContent(before,page(doc).data);}catch(error){expect(error).toMatchObject({reason:'foreign-history'});refusals++;}
    doc.destroy();
  }
  expect(refusals).toBeGreaterThan(0);
  process.stdout.write(JSON.stringify({probe:'malformed UTF16 residual',sessions:200,refusals})+'\n');
});

test('the page list says which pages without a title have nothing in them', async () => {
  const db = await PgliteDb.create('memory://');
  const store = new PageStore(db);
  await store.migrate();
  try {
    const blocks = (...list: unknown[]) => ({...emptyPageSnapshot(), editor: 'blocks', blockdoc: {blocks: list}});
    const paragraph = (text: string) => ({id: `b${text.length}`, type: 'paragraph', text: text ? [{t: text}] : []});
    const add = async (data: StoredPage['data'], name: string | null = null, parentId: string | null = null) => (await store.upsertPage({name, data, parentId})).id;
    const empty = [
      await add(emptyPageSnapshot()),
      // As the editor saves a page whose text was deleted.
      await add(blocks(paragraph(''))),
      await add(blocks(paragraph('')), '  '),
    ];
    await add(blocks(paragraph('')), 'Titled');
    await add(blocks(paragraph('a word')));
    await add(blocks({id: 'd', type: 'divider'}));
    // Saving doesn't keep blocks inside a paragraph, so this one is put straight into the database.
    const nested = await add(blocks(paragraph('')));
    await db.query('UPDATE pages SET data = $2::jsonb WHERE id = $1', [nested, JSON.stringify(blocks({...paragraph(''), children: [paragraph('inside')]}))]);
    await add({...emptyPageSnapshot(), values: [['cell', 3]]});
    await add({...emptyPageSnapshot(), names: [['total', 'cell']]});
    await add({...emptyPageSnapshot(), editorjs: {blocks: [{type: 'paragraph', data: {text: 'from an old version'}}]}});
    const host = await add(emptyPageSnapshot());
    await store.createDatabase({pageId: host, name: null, schema: {properties: [], views: []}});
    const listed = async () => (await store.listPages()).filter((entry) => entry.empty).map((entry) => entry.id);
    expect(await listed()).toEqual(empty);
    expect((await store.listPages()).filter((entry) => 'empty' in entry)).toHaveLength(empty.length);

    await store.upsertPage({id: empty[1], name: null, data: blocks(paragraph('now something'))});
    expect(await listed()).toEqual([empty[0], empty[2]]);
  } finally { await db.close(); }
});

test.each<[string, Record<string, unknown>, boolean]>([
  ['an icon', {sys_icon: '🚀'}, false],
  ['a cover', {sys_cover: {kind: 'gradient', css: 'linear-gradient(red, blue)'}}, false],
  ['an owner', {sys_owner: 'Mira'}, false],
  ['a verification', {sys_verification: {verified: true, by: 'Mira'}}, false],
  ['a theme', {sys_theme: {themeId: 'ocean'}}, false],
  ['other properties', {status: 'open', due: '2027-01-15'}, false],
  ['a number that is zero', {count: 0}, false],
  ['a value beside cleared ones', {sys_icon: null, sys_owner: 'Mira'}, false],
  ['cleared properties', {sys_icon: null, sys_cover: null, sys_owner: '', tags: [], sys_fonts: {}, sys_verification: {verified: false}}, true],
  ['full width', {sys_fullwidth: true}, true],
  ['no full width', {sys_fullwidth: false}, true],
])('an untitled page without text but with %s', async (_what, properties, empty) => {
  const db = await PgliteDb.create('memory://');
  const store = new PageStore(db);
  await store.migrate();
  try {
    const {id} = await store.upsertPage({name: null, data: emptyPageSnapshot()});
    await store.setPageProperties(id, properties);
    expect((await store.listPages()).map((entry) => entry.empty ?? false)).toEqual([empty]);
    expect(await store.isEmptyPage(id)).toBe(empty);
  } finally { await db.close(); }
});

test('a property sends the page list again only when the page starts or stops being empty', async () => {
  const db = await PgliteDb.create('memory://');
  const store = new PageStore(db);
  await store.migrate();
  const hub = new PageHub();
  const app = createApp(store, undefined, hub);
  const local = new LocalDataClient(store);
  const lists: boolean[][] = [];
  const seen = (pages: PageMeta[]) => lists.push(pages.map((entry) => entry.empty ?? false));
  hub.subscribeList((event) => seen(event.pages));
  const stop = local.subscribePages(seen);
  try {
    const {id} = await store.upsertPage({name: null, data: emptyPageSnapshot()});
    const overHttp = async (properties: Record<string, unknown>) => {
      const response = await app.request(`/api/pages/${id}/properties`, {
        method: 'PATCH', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1'}, body: JSON.stringify({properties}),
      });
      expect(response.status).toBe(200);
    };
    for (const set of [overHttp, (properties: Record<string, unknown>) => local.setPageProperties(id, properties)]) {
      const sent = async (properties: Record<string, unknown>) => { lists.length = 0; await set(properties); return [...lists]; };
      expect(await sent({sys_fullwidth: true})).toEqual([]);
      expect(await sent({sys_cover: {kind: 'gradient', css: 'red'}})).toEqual([[false]]);
      expect(await sent({sys_cover: {kind: 'gradient', css: 'blue'}, sys_owner: 'Mira'})).toEqual([]);
      expect(await sent({sys_cover: null})).toEqual([]);
      expect(await sent({sys_owner: null})).toEqual([[true]]);
    }
  } finally { stop(); await db.close(); }
});
