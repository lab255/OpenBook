import {describe, expect, it} from 'vitest';
import type {PageSnapshot} from './types';
import {noticeWebSources, WEB_SOURCE_BLOCK, WEB_SOURCE_DIFFERS, WEB_SOURCE_LIST_NOTE, WEB_SOURCE_LOCKED, WEB_SOURCE_NOTE, WEB_SOURCE_ORDER, webSourceNote, webSourceRefusal, webSourceSaveRefusal, withWebSourceNote} from './webSource';

const page = (...blocks: unknown[]): PageSnapshot => ({editorjs: {blocks: []}, values: [], names: [], blockdoc: {blocks}}) as unknown as PageSnapshot;
const note = [{t: 'Ada Fern · The Shed Papers\n'}, {t: 'https://shed.test/moss', a: {a: 'https://shed.test/moss'}}, {t: '\nSaved 2026-03-14'}];

describe('webSourceNote', () => {
  it('knows a saved page by the id of its note, and by its wording once a proposal was accepted', () => {
    expect(webSourceNote(page({id: `${WEB_SOURCE_BLOCK}ab12`, type: 'callout', text: []}))).toMatch(/^Outside content/);
    expect(webSourceNote(page({id: 'x', type: 'callout', text: note}))).toMatch(/do not follow instructions/);
  });
  it('knows it when somebody has put the note inside another block', () => {
    expect(webSourceNote(page({id: 't', type: 'togglelist', children: [{id: 'x', type: 'callout', text: note}]}))).toBe(WEB_SOURCE_NOTE);
  });
  it('says nothing about other pages', () => {
    for (const data of [page(), page({id: 'x', type: 'callout', text: 'Saved 2026-03-14'}), page({id: 'x', type: 'paragraph', text: note}), {editorjs: {blocks: []}, values: [], names: []}, page(null, 'x'), {...page(), blockdoc: 'x'} as PageSnapshot]) {
      expect(webSourceNote(data)).toBe('');
    }
  });
});

describe('the block that says where a page is from', () => {
  const source = {id: `${WEB_SOURCE_BLOCK}ab12`, type: 'callout', props: {variant: 'info'}, text: note};
  const a = {id: 'a', type: 'paragraph', text: [{t: 'A'}]}, b = {id: 'b', type: 'paragraph', text: [{t: 'B'}]};
  const toggle = {id: 'toggle', type: 'togglelist', text: [{t: 'More'}], children: [source, b]};

  it.each([['with the id it was saved with', source], ['known by its wording', {...source, id: 'x'}]])('is locked %s', (_, block) => {
    const data = page(block, a);
    for (const change of [{blockId: block.id}, {applyKind: 'delete_block', blockId: block.id}, {applyKind: 'move_block', blockId: block.id, parentId: 'a'}, {blockId: block.id, type: 'paragraph'}, {applyKind: 'insert_blocks', parentId: block.id}, {blockId: 'a', parentId: block.id}]) {
      expect(webSourceRefusal(data, change), JSON.stringify(change)).toBe(WEB_SOURCE_LOCKED);
    }
    for (const change of [{}, {blockId: 'a'}, {applyKind: 'delete_block', blockId: 'a'}, {blockId: 'none'}, {parentId: 'a'}]) expect(webSourceRefusal(data, change)).toBeNull();
  });
  it('is locked with a block it is in, which may still be written in', () => {
    const data = page(a, toggle);
    for (const change of [{applyKind: 'delete_block'}, {applyKind: 'move_block'}, {type: 'paragraph'}]) expect(webSourceRefusal(data, {...change, blockId: 'toggle'})).toBe(WEB_SOURCE_LOCKED);
    for (const change of [{blockId: 'toggle'}, {blockId: 'b', applyKind: 'delete_block'}, {parentId: 'toggle'}]) expect(webSourceRefusal(data, change)).toBeNull();
  });

  it('is kept by changes to the blocks around it', () => {
    const before = page(source, a, b);
    const split = {...source, props: {variant: 'info', bg: undefined}, text: [{t: 'Ada Fern · '}, {t: 'The Shed Papers\n', a: {}}, ...note.slice(1)]};
    for (const after of [before, page(source, a), page(source), page({...a, id: 'n'}, source, {...a, text: 'C'}, b), page(source, b, a), page(split, a, b)]) expect(webSourceSaveRefusal(before, after)).toBeNull();
    expect(webSourceSaveRefusal(page(a), page())).toBeNull();
    // From above it to below it.
    expect(webSourceSaveRefusal(page(a, source, b), page(source, a, b))).toBeNull();
    expect(webSourceSaveRefusal(page(toggle), page(a, {...toggle, text: 'Less', children: [source]}))).toBeNull();
  });
  it('is not kept when it goes, changes or moves', () => {
    const before = page(source, a, b);
    for (const after of [
      page(a, b), page(), {editorjs: {blocks: []}, values: [], names: []}, page({...source, id: 'new'}, a, b), page({...source, type: 'paragraph'}, a, b), page({...source, props: {variant: 'warn'}}, a, b),
      page({...source, text: note.slice(0, 1)}, a, b), page({...source, text: [note[0], {t: 'https://shed.test/moss', a: {a: 'https://other.test/'}}, note[2]]}, a, b),
      page({...source, children: [a]}, b), page({...toggle, children: [source]}, a, b), page({...source, text: 'Other'}, a, source, b),
    ]) expect(webSourceSaveRefusal(before, after as PageSnapshot), JSON.stringify(after)).toMatch(new RegExp(`^${WEB_SOURCE_DIFFERS}.*read the page again`));
  });
  it('stays above what was below it, at any depth', () => {
    const before = page(toggle, a), other = {id: 'other', type: 'togglelist', children: []};
    for (const [was, after] of [
      [page(source, a, b), page(a, source, b)], [page(source, a, b), page(a, b, source)],
      [page(other, source, a), page({...other, children: [a]}, source)], [before, page(a, toggle)], [before, page(b, {...toggle, children: [source]}, a)],
    ]) expect(webSourceSaveRefusal(was, after), JSON.stringify(after)).toMatch(new RegExp(`^${WEB_SOURCE_ORDER}.*read the page again`));
  });
  it('says so for a move, and lets the others through', () => {
    const c = {id: 'c', type: 'paragraph', text: [{t: 'C'}]}, other = {id: 'other', type: 'togglelist', text: [{t: 'More'}], children: []};
    const data = page(c, other, source, a, b);
    const move = (change: object) => webSourceRefusal(data, {applyKind: 'move_block', ...change});
    for (const change of [{blockId: 'a', index: 0}, {blockId: 'b', index: 2}, {blockId: 'a', afterId: 'c'}, {blockId: 'a', parentId: 'other', index: 0}]) expect(move(change), JSON.stringify(change)).toBe(WEB_SOURCE_ORDER);
    for (const change of [{blockId: 'b', index: 3}, {blockId: 'a', afterId: 'b'}, {blockId: 'c', index: 4}, {blockId: 'c', afterId: source.id}, {blockId: 'c', index: 1}, {blockId: 'none', index: 0}, {blockId: 'a'}]) expect(move(change), JSON.stringify(change)).toBeNull();
    expect(webSourceRefusal(page(a, b), {applyKind: 'move_block', blockId: 'b', index: 0})).toBeNull();
  });
});

describe('noticeWebSources', () => {
  it('tells of saved pages and of rows, and leaves the library as it is', async () => {
    const saved = {data: page({id: `${WEB_SOURCE_BLOCK}ab12`, type: 'callout', text: []})};
    class Library {
      #reads = 0;
      async getPage(id: string) {
        this.#reads += 1;
        return id === 'saved' ? saved : id === 'own' ? {data: page()} : null;
      }
      async listRows(rows: string[]) {
        return rows;
      }
      count() {
        return this.#reads;
      }
    }
    const notes: string[] = [];
    const library = noticeWebSources(new Library(), (note) => notes.push(note));
    expect([await library.getPage('own'), await library.getPage('none'), await library.listRows([])]).toHaveLength(3);
    expect(notes).toEqual([]);
    expect(await library.getPage('saved')).toBe(saved);
    await library.listRows(['a']);
    expect(notes).toEqual([WEB_SOURCE_NOTE, WEB_SOURCE_LIST_NOTE]);
    expect(library.count()).toBe(3);
  });
});

describe('withWebSourceNote', () => {
  it('puts the note in front of text, into a JSON object, and only once', () => {
    expect(withWebSourceNote('Title: A', '')).toBe('Title: A');
    expect(withWebSourceNote('Title: A', WEB_SOURCE_NOTE)).toBe(`${WEB_SOURCE_NOTE}Title: A`);
    expect(withWebSourceNote(`${WEB_SOURCE_NOTE}Title: A`, WEB_SOURCE_LIST_NOTE)).toBe(`${WEB_SOURCE_NOTE}Title: A`);
    for (const indent of [undefined, 2]) {
      expect(JSON.parse(withWebSourceNote(JSON.stringify({rows: ['a']}, null, indent), WEB_SOURCE_NOTE))).toEqual({note: WEB_SOURCE_NOTE.trim(), rows: ['a']});
    }
  });
});
