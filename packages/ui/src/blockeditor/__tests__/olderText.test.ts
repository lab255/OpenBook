import {describe, expect, it, vi} from 'vitest';
import * as Y from 'yjs';
import type {PageSnapshot, StoredPageVersion} from '@book.dev/sdk';
import {declineOlderText, findOlderText, isOlderTextSettled, openVersion, readOlderText, versionHidesOlderText, type OlderTextClient} from '../olderText';
import {convertLegacyPage} from '../legacyPage';
import {seedJsonPage} from '../jsonSeed';
import {blockText, createDoc, decodeSnapshot, docToJSON, encodeSnapshot, makeBlock, rootBlocks, type BlockDocSnapshot, type NewBlock} from '../model';
import {projectBlockPageSnapshot} from '../saveProjection';

const paragraph = (id: string, text: string) => ({id, type: 'paragraph', data: {text}});
const old = (...lines: string[]): PageSnapshot => ({editorjs: {blocks: lines.map((line, i) => paragraph(`o${i}`, line))}, values: [], names: []});
const OLD = old('First older line', 'Second older line', 'Third older line');

/** As 4.6.3 stored a page after a suggestion was accepted while it was closed. */
function accepted(page: PageSnapshot = OLD, block: NewBlock = {type: 'paragraph', text: 'Accepted suggestion'}): PageSnapshot {
  const doc = decodeSnapshot(undefined);
  doc.transact(() => rootBlocks(doc).push([makeBlock(block)]), 'local');
  return {...page, editor: 'blocks', blockdoc: encodeSnapshot(doc)};
}
const open = (page: PageSnapshot): Y.Doc => decodeSnapshot(page.blockdoc as BlockDocSnapshot);
/** An edit and the save that follows it. */
async function edited(page: PageSnapshot, text: string): Promise<PageSnapshot> {
  const doc = open(page);
  doc.transact(() => rootBlocks(doc).push([makeBlock({type: 'paragraph', text})]), 'local');
  return projectBlockPageSnapshot(doc, page);
}
const lines = (doc: Y.Doc): string[] => docToJSON(doc).map((block) => (block.text ?? []).map((run) => run.t).join('')).filter(Boolean);

/** History, newest first, as the server lists it. */
function client(...history: PageSnapshot[]) {
  const getVersion = vi.fn(async (_page: string, id: string) => ({id, data: history[Number(id)]}) as unknown as StoredPageVersion);
  const listVersions = vi.fn(async () => history.map((_, i) => ({id: String(i)})) as never);
  return {getPage: vi.fn(async () => null), listVersions, getVersion} satisfies OlderTextClient;
}
const find = (c: OlderTextClient, page: PageSnapshot, doc = open(page)) => findOlderText(c, 'page', page, doc);

describe('finding older text that is out of sight', () => {
  it('finds it on the page itself, without reading the history', async () => {
    const c = client(OLD), page = accepted();
    expect(await find(c, page)).toBe(page);
    expect(c.listVersions).not.toHaveBeenCalled();
  });

  it('finds it in the history once an edit has written over it', async () => {
    const page = accepted(), later = await edited(page, 'One'), latest = await edited(later, 'Two');
    expect(JSON.stringify(latest)).not.toContain('older line');
    expect(await find(client(later, page, OLD), latest)).toBe(page);
    // The state between the two was not kept: the history has one every 45 seconds at most.
    expect(await find(client(later, OLD), latest)).toBe(OLD);
    expect(await find(client(OLD), latest)).toBe(OLD);
  });

  it('takes the latest of many old states, and reads only a few of them', async () => {
    const page = accepted(old('Final wording', 'And more')), latest = await edited(page, 'One');
    const later: PageSnapshot[] = [];
    for (let i = 0, state = latest; i < 20; i++) { later.unshift(state); state = await edited(state, `Edit ${i}`); }
    const earlier = Array.from({length: 27}, (_, i) => old(`Draft ${i}`));
    const c = client(...later, old('Final wording', 'And more'), ...earlier, old());
    expect(await find(c, await edited(latest, 'Last'))).toEqual(old('Final wording', 'And more'));
    expect(c.getVersion.mock.calls.length).toBeLessThanOrEqual(8);
  });

  it('finds a page that only embeds something', async () => {
    const page = accepted({editorjs: {blocks: [{id: 'd', type: 'database', data: {pageId: 'tasks'}}]}, values: [], names: []});
    expect(await find(client(), page)).toBe(page);
  });

  it.each([
    ['a page that had no text before', accepted(old())],
    ['a page that had only empty lines', accepted(old('', ' '))],
    ['a page whose text was put back by hand', accepted(OLD, {type: 'callout', text: '', children: undefined})],
  ])('leaves %s alone', async (name, page) => {
    if (name.endsWith('hand')) {
      const doc = open(page);
      rootBlocks(doc).push(['First older line', 'Second older line'].map((text) => makeBlock({type: 'paragraph', text})));
      page = {...page, blockdoc: encodeSnapshot(doc)};
    }
    expect(await find(client(), page)).toBeNull();
  });

  it('leaves a converted page alone, also when all of its text was deleted since', async () => {
    const doc = convertLegacyPage('page', OLD);
    const first = {...OLD, editor: 'blocks', blockdoc: encodeSnapshot(doc)};
    rootBlocks(doc).delete(0, 3);
    rootBlocks(doc).push([makeBlock({type: 'paragraph', text: 'Something new'})]);
    const page = {...OLD, editor: 'blocks', blockdoc: encodeSnapshot(doc)};
    const c = client(first, OLD);
    expect(await find(c, page)).toBeNull();
    expect(c.listVersions).not.toHaveBeenCalled();
  });

  it('leaves a page with linked titles alone after it was converted', async () => {
    const linked = {editorjs: {blocks: [{id: 's', type: 'subpage', data: {pageId: 'other'}}]}, values: [], names: []} as PageSnapshot;
    const doc = convertLegacyPage('page', linked, new Map([['other', 'Its name']]));
    rootBlocks(doc).delete(0, 1);
    expect(await find(client(linked), {...linked, editor: 'blocks', blockdoc: encodeSnapshot(doc)})).toBeNull();
  });

  it('leaves an ordinary page alone, which keeps a copy of its own blocks', async () => {
    const own = createDoc([{type: 'heading', text: 'Title'}, {type: 'paragraph', text: 'Body'}, {type: 'divider'}]);
    const page = await projectBlockPageSnapshot(own, {editorjs: {blocks: []}, values: [], names: []});
    expect(await find(client(), page)).toBeNull();
    // Even when the copy is behind: someone's edit was stored live, and nobody has saved since.
    const changed = open(page);
    rootBlocks(changed).toArray().forEach((block) => { const text = blockText(block); text?.delete(0, text.length); text?.insert(0, 'Rewritten'); });
    expect(await find(client(page), {...page, blockdoc: encodeSnapshot(changed)}, changed)).toBeNull();
  });

  it('leaves a page alone that an app or an import wrote as a whole', async () => {
    const doc = await seedJsonPage('page', {...old(), editor: 'blocks', blockdoc: {blocks: [{id: 'n', type: 'paragraph', text: [{t: 'New text'}]}]}});
    expect(await find(client(OLD), {...OLD, editor: 'blocks', blockdoc: encodeSnapshot(doc)})).toBeNull();
  });

  it('leaves a page alone whose old text was edited away over time', async () => {
    // A document from before conversions had an author of their own.
    const first = await projectBlockPageSnapshot(createDoc(['First older line', 'Second older line', 'Third older line'].map((text) => ({type: 'paragraph', text}))), old());
    const doc = open(first);
    rootBlocks(doc).delete(0, 3);
    rootBlocks(doc).push([makeBlock({type: 'paragraph', text: 'Rewritten'})]);
    expect(await find(client(first, OLD), await projectBlockPageSnapshot(doc, first))).toBeNull();
  });

  it('leaves a page alone that is still in the old format', async () => {
    expect(await findOlderText(client(), 'page', OLD, convertLegacyPage('page', OLD))).toBeNull();
  });
});

describe('putting older text back', () => {
  const all = ['First older line', 'Second older line', 'Third older line', 'Accepted suggestion'];
  const editor = (doc: Y.Doc) => new Y.UndoManager(rootBlocks(doc), {trackedOrigins: new Set(['local'])});

  it('puts it above the rest, in one step that undo and redo know', async () => {
    const page = accepted(), doc = open(page), history = editor(doc);
    const updates = vi.fn();
    doc.on('update', updates);
    (await readOlderText(client(), 'page', page))(doc);
    expect(updates).toHaveBeenCalledTimes(1);
    expect(lines(doc)).toEqual(all);
    expect(await find(client(), page, doc)).toBeNull();

    history.undo();
    expect(lines(doc)).toEqual(['Accepted suggestion']);
    expect(isOlderTextSettled(doc)).toBe(false);
    expect(await find(client(), page, doc)).toBe(page);

    history.redo();
    expect(lines(doc)).toEqual(all);
    expect(isOlderTextSettled(doc)).toBe(true);
  });

  it('notes when, for the version that is kept 30 days from then', async () => {
    const page = accepted(), doc = open(page), history = editor(doc);
    const noted = () => doc.getMap('_olderText').get('shown'), from = Date.now();
    const now = () => { const at = noted() as number; expect(at).toBeGreaterThanOrEqual(from); expect(at).toBeLessThanOrEqual(Date.now()); };
    const hide = (await readOlderText(client(), 'page', page))(doc);
    now();
    history.undo();
    expect(noted()).toBe(false);
    history.redo();
    now();
    hide();
    expect(noted()).toBe(false);
  });

  it('is offered again after that undo, also when the page was saved in between', async () => {
    const page = accepted(), doc = open(page), history = editor(doc);
    (await readOlderText(client(), 'page', page))(doc);
    const shown = await projectBlockPageSnapshot(doc, page);
    history.undo();
    expect(await find(client(shown, page, OLD), await projectBlockPageSnapshot(doc, shown))).toBe(page);
  });

  it('is not offered again when something else is undone after it was deleted on purpose', async () => {
    const page = accepted(), doc = open(page), history = editor(doc);
    const step = (change: () => void) => { history.stopCapturing(); doc.transact(change, 'local'); };
    (await readOlderText(client(), 'page', page))(doc);
    step(() => rootBlocks(doc).delete(0, 3));
    step(() => rootBlocks(doc).push([makeBlock({type: 'paragraph', text: 'Typed'})]));
    history.undo(); // the typing
    expect([lines(doc), isOlderTextSettled(doc)]).toEqual([['Accepted suggestion'], true]);
    history.undo(); // the deletion
    expect([lines(doc), isOlderTextSettled(doc)]).toEqual([all, true]);
    history.redo();
    expect([lines(doc), isOlderTextSettled(doc)]).toEqual([['Accepted suggestion'], true]);
    history.undo(); history.undo(); // and the older text itself
    expect([lines(doc), isOlderTextSettled(doc)]).toEqual([['Accepted suggestion'], false]);
  });

  it('takes out only what it put in', async () => {
    const page = accepted(), doc = open(page);
    const hide = (await readOlderText(client(), 'page', page))(doc);
    doc.transact(() => rootBlocks(doc).insert(1, [makeBlock({type: 'paragraph', text: 'Typed in between'})]), 'local');
    hide();
    expect(lines(doc)).toEqual(['Typed in between', 'Accepted suggestion']);
    expect(isOlderTextSettled(doc)).toBe(false);
  });

  it('is not offered again after the text was deleted on purpose', async () => {
    const page = accepted(), doc = open(page);
    (await readOlderText(client(), 'page', page))(doc);
    doc.transact(() => rootBlocks(doc).delete(0, 3), 'local');
    const saved = await projectBlockPageSnapshot(doc, page);
    expect(await find(client(page, OLD), saved)).toBeNull();
  });

  it('adds nothing when someone else was faster', async () => {
    const page = accepted(), doc = open(page), other = open(page);
    (await readOlderText(client(), 'page', page))(other);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), 'server');
    (await readOlderText(client(), 'page', page))(doc)();
    expect(lines(doc)).toEqual(all);
  });

  it('gives every block a new id, and links their current titles', async () => {
    const page = accepted({editorjs: {blocks: [{id: 's', type: 'subpage', data: {pageId: 'other'}}, {id: 't', type: 'table', data: {content: [['a', 'b'], ['c', 'd']]}}]}, values: [], names: []});
    const doc = open(page);
    (await readOlderText({...client(), getPage: vi.fn(async () => ({id: 'other', name: 'Its name'}) as never)}, 'page', page))(doc);
    expect(lines(doc)[0]).toBe('📄 Its name');
    const ids = JSON.stringify(docToJSON(doc)).match(/"id":"[^"]+"/g)!;
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.join()).not.toContain('mig-');
  });
});

describe('older text that two devices put back before they heard of each other', () => {
  const rich = accepted({editorjs: {blocks: [
    paragraph('p', 'First <b>older</b> line'), {id: 't', type: 'table', data: {content: [['a', 'b'], ['c', 'd']]}}, {id: 'l', type: 'list', data: {items: ['One', 'Two']}},
  ]}, values: [], names: []});
  const twice = async (page: PageSnapshot) => {
    const docs = [open(page), open(page)];
    const hide = await Promise.all(docs.map(async (doc) => (await readOlderText(client(), 'page', page))(doc)));
    const meet = () => { for (const [to, from] of [[0, 1], [1, 0], [0, 1]]) Y.applyUpdate(docs[to], Y.encodeStateAsUpdate(docs[from]), 'net'); };
    return {docs, hide, meet};
  };
  it('is there once, in order, and goes and comes back as one', async () => {
    const {docs, hide, meet} = await twice(rich);
    const content = (doc: Y.Doc) => JSON.parse(JSON.stringify(docToJSON(doc), (key, value) => (key === 'id' ? undefined : value)));
    const once = docToJSON(docs[0]), all = content(docs[0]);
    expect(docToJSON(docs[1]).map(({id}) => id)).toEqual(once.map(({id}) => id));
    meet();
    expect(docToJSON(docs[1])).toEqual(docToJSON(docs[0]));
    for (const doc of docs) expect(content(doc)).toEqual(all);
    hide[1]();
    meet();
    for (const doc of docs) { expect(lines(doc)).toEqual(['Accepted suggestion']); expect(await find(client(), rich, doc)).toBe(rich); }
    (await readOlderText(client(), 'page', rich))(docs[0]);
    meet();
    for (const doc of docs) { expect(content(doc)).toEqual(all); expect(isOlderTextSettled(doc)).toBe(true); }
  });
  it('keeps both of a block that one of them has changed since', async () => {
    const {docs, meet} = await twice(accepted());
    docs[1].transact(() => blockText(rootBlocks(docs[1]).get(1))!.insert(0, 'My '), 'local');
    meet();
    for (const doc of docs) expect(lines(doc).sort()).toEqual(['Accepted suggestion', 'First older line', 'My Second older line', 'Second older line', 'Third older line']);
  });
});

describe('saying that older text is not needed', () => {
  it('ends the offer everywhere, changes no text, and can be taken back', async () => {
    const page = accepted(), doc = open(page), other = open(page);
    const undo = declineOlderText(doc);
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc), 'server');
    for (const each of [doc, other]) {
      expect(isOlderTextSettled(each)).toBe(true);
      expect(lines(each)).toEqual(['Accepted suggestion']);
      expect(await find(client(), page, each)).toBeNull();
    }
    expect(await find(client(page, OLD), await projectBlockPageSnapshot(doc, page))).toBeNull();
    undo();
    expect(await find(client(), page, doc)).toBe(page);
  });
});

describe('an entry of the history', () => {
  const read = async (data: PageSnapshot) => lines(await openVersion(client(), 'page', data));

  it('has all of its text', async () => {
    expect(await read(accepted())).toEqual(['First older line', 'Second older line', 'Third older line', 'Accepted suggestion']);
    expect(await read(OLD)).toEqual(['First older line', 'Second older line', 'Third older line']);
    expect([versionHidesOlderText(accepted()), versionHidesOlderText(OLD)]).toEqual([true, false]);
  });
  it('is shown as it was in every other case', async () => {
    const ordinary = await projectBlockPageSnapshot(createDoc([{type: 'paragraph', text: 'Body'}]), old());
    const decided = accepted(), doc = open(decided);
    declineOlderText(doc);
    const forReaders = {...accepted(), editorjs: {blocks: []}}; // how the server hands it to those who can't edit
    for (const [data, text] of [[ordinary, 'Body'], [forReaders, 'Accepted suggestion'], [{...decided, blockdoc: encodeSnapshot(doc)}, 'Accepted suggestion']] as const) {
      expect(versionHidesOlderText(data)).toBe(false);
      expect(await read(data)).toEqual([text]);
    }
  });
});
