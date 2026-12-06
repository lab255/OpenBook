import {describe, expect, it} from 'vitest';
import {COVER_GRADIENTS, buildPageAppearancePatch, movePageTool, PageToolError, type PageToolStore} from './pageTools';
import type {PageMeta, StoredPage} from './types';
import {COVER_PROPERTY_ID} from './pageProperties';

describe('buildPageAppearancePatch cover validation', () => {
  it('rejects arbitrary gradient css and resolves a curated gradient id', () => {
    expect(() => buildPageAppearancePatch({cover: {kind: 'gradient', css: 'url(https://beacon.invalid)'} as never})).toThrow();
    expect(buildPageAppearancePatch({cover: {kind: 'gradient', gradientId: 'ocean'}})[COVER_PROPERTY_ID]).toEqual({
      kind: 'gradient',
      css: COVER_GRADIENTS.find(({id}) => id === 'ocean')!.css,
    });
  });

  it.each(['http://example.com/cover.jpg', 'javascript:alert(1)'])('rejects unsafe image URL %s', (url) => {
    expect(() => buildPageAppearancePatch({cover: {kind: 'image', url}})).toThrow('cover.url must be https or an OpenBook asset URL');
  });

  it.each(['https://example.com/cover.jpg', '/api/assets/cover-id'])('accepts safe image URL %s', (url) => {
    expect(buildPageAppearancePatch({cover: {kind: 'image', url}})[COVER_PROPERTY_ID]).toEqual({kind: 'image', url});
  });
});

describe('movePageTool stale sibling list', () => {
  const meta = (id: string, parentId: string | null = null) => ({id, parentId}) as PageMeta;
  const stale = new Error('OpenBook request failed (400 Bad Request): Page order must contain unique live siblings; list pages again and retry');
  const fake = (lists: PageMeta[][], refusals: Error[]) => {
    const sent: string[][] = [];
    let listed = 0;
    const store: PageToolStore = {
      listPages: async () => lists[Math.min(listed++, lists.length - 1)],
      getPage: async (id) => ({id}) as StoredPage,
      setPageProperties: async () => null,
      movePage: async (id, move) => {
        sent.push(move.orderedIds);
        const refusal = refusals.shift();
        if (refusal) throw refusal;
        return {id, parentId: move.parentId} as StoredPage;
      },
    };
    return {store, sent, listed: () => listed};
  };

  it('lists again and retries once when a sibling was trashed after the list', async () => {
    const {store, sent, listed} = fake([[meta('x'), meta('p'), meta('a', 'p'), meta('gone', 'p')], [meta('x'), meta('p'), meta('a', 'p')]], [stale]);
    await expect(movePageTool(store, {pageId: 'x', parentId: 'p'})).resolves.toMatchObject({id: 'x', parentId: 'p'});
    expect(sent).toEqual([['a', 'gone', 'x'], ['a', 'x']]);
    expect(listed()).toBe(2);
  });

  it('does not retry a second stale refusal or any other failure', async () => {
    const twice = fake([[meta('x'), meta('p')]], [stale, stale]);
    await expect(movePageTool(twice.store, {pageId: 'x', parentId: 'p'})).rejects.toBe(stale);
    expect(twice.sent).toHaveLength(2);
    const denied = new Error('OpenBook request failed (403 Forbidden): Cannot reorder pages this token cannot read');
    const other = fake([[meta('x'), meta('p')]], [denied]);
    await expect(movePageTool(other.store, {pageId: 'x', parentId: 'p'})).rejects.toBe(denied);
    expect(other.sent).toHaveLength(1);
  });

  it('reports a typed refusal when the fresh list no longer supports the requested place', async () => {
    const {store, sent} = fake([[meta('x'), meta('p'), meta('gone', 'p')], [meta('x'), meta('p')]], [stale]);
    await expect(movePageTool(store, {pageId: 'x', parentId: 'p', position: {afterId: 'gone'}})).rejects.toBeInstanceOf(PageToolError);
    expect(sent).toHaveLength(1);
  });
});
