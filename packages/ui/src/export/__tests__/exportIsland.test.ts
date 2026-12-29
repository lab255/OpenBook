import {describe, it, expect} from 'vitest';
import type {PageSnapshot, DatabaseSchema} from '@book.dev/sdk';
import {readIsland, readLibraryIsland, OPENBOOK_ISLAND_MARKER} from '@book.dev/sdk';
import {createDoc, encodeSnapshot, type NewBlock} from '../../blockeditor/model';
import {projectSnapshotForExport} from '../../blockeditor/exportBlocks';
import {projectBlockPageSnapshot} from '../../blockeditor/saveProjection';
import {toHtml, toSlideDeck} from '../toHtml';
import {toHtmlSite} from '../toHtml';
import type {SiteBundle} from '../exportSite';
import {PARITY_BLOCKS} from './parityFixtureDoc';

/**
 * Every standalone HTML export ALWAYS embeds its lossless `openbook+json` source
 * island (no toggle) — this is the export format's contract, consumed by the
 * future vendored viewer + island-first import. These guard the island's shape,
 * its lossless round-trip, and its immunity to hostile page content.
 */

const blockSnapshot = (blocks: NewBlock[]): PageSnapshot =>
  ({editorjs: {blocks: []}, values: [], names: [], editor: 'blocks', blockdoc: encodeSnapshot(createDoc(blocks))}) as never;

/** Count the source-island `<script>`s in a document. Matches the actual tag
 *  (`<script type="…"`), not any occurrence of the marker string — the vendored
 *  viewer's boot script legitimately mentions the marker in its selector. */
const islandCount = (html: string): number =>
  (html.match(new RegExp(`<script type="${OPENBOOK_ISLAND_MARKER.replace(/[/+]/g, '\\$&')}"`, 'g')) ?? []).length;

describe('single-page export island', () => {
  const snapshot = blockSnapshot([
    {type: 'heading', text: [{t: 'Hello'}], props: {level: 2}},
    {type: 'paragraph', text: [{t: 'World'}]},
    {type: 'image', props: {assetId: 'asset-123', alt: 'A cat'}},
  ]);

  it('embeds exactly one island that parses back to a snapshot deep-equal to the input', () => {
    const html = toHtml(snapshot, 'My Page', '📄', new Map(), {id: 'page-1', updatedAt: '2026-07-04T00:00:00.000Z'});
    expect(islandCount(html)).toBe(1);
    const island = readIsland<{version: number; id: string; name: string; icon: string; data: PageSnapshot}>(html)!;
    expect(island).not.toBeNull();
    expect(island.version).toBe(1);
    expect(island.id).toBe('page-1');
    expect(island.name).toBe('My Page');
    expect(island.icon).toBe('📄');
    // Lossless: the island's data deep-equals the raw input snapshot (block ids,
    // blockdoc, everything) — it is the source, not the flattened render.
    expect(island.data).toEqual(snapshot);
  });

  it('keeps image assetIds intact in the island (never rewritten to a data-URI)', () => {
    // The visible <img> carries the resolved data-URI; the island keeps the
    // assetId, so re-import preserves the content-addressed reference + read-gate.
    const html = toHtml(snapshot, 'My Page', '📄', new Map([['asset-123', 'data:image/png;base64,AQ==']]));
    expect(html).toContain('data:image/png;base64,AQ=='); // visible body resolved
    expect(JSON.stringify(readIsland(html))).toContain('asset-123'); // island faithful
    expect(JSON.stringify(readIsland(html))).not.toContain('data:image/png;base64,AQ==');
  });

  it('embeds the same lossless island in a slide deck', () => {
    const deck = toSlideDeck(snapshot, 'Deck', '🎞', new Map(), {id: 'page-1'});
    expect(islandCount(deck)).toBe(1);
    expect(readIsland<{data: PageSnapshot}>(deck)!.data).toEqual(snapshot);
  });
});

describe('site export island', () => {
  const dbSchema = {properties: [{id: 'p1', name: 'Status', type: 'text'}], views: []} as unknown as DatabaseSchema;
  const bundle: SiteBundle = {
    rootId: 'root',
    pages: [
      {id: 'root', title: 'Root', icon: '', snapshot: blockSnapshot([{type: 'paragraph', text: [{t: 'root'}]}])},
      {id: 'child', title: 'Child', icon: '', snapshot: blockSnapshot([{type: 'paragraph', text: [{t: 'child'}]}])},
    ],
    space: {
      pages: [
        {
          id: 'root', name: 'Root', data: blockSnapshot([{type: 'paragraph', text: [{t: 'root'}]}]),
          hostedDatabaseId: 'db-1', databaseId: null, parentId: null, properties: {},
          deletedAt: null, createdAt: '', updatedAt: '',
        },
        {
          id: 'child', name: 'Child', data: blockSnapshot([{type: 'paragraph', text: [{t: 'child'}]}]),
          hostedDatabaseId: null, databaseId: null, parentId: 'root', properties: {},
          deletedAt: null, createdAt: '', updatedAt: '',
        },
      ],
      databases: [{id: 'db-1', pageId: 'root', name: 'Tasks', schema: dbSchema, createdAt: '', updatedAt: ''}],
    },
  };

  it('embeds one island parsing to a space bundle listing every page + database', () => {
    const html = toHtmlSite(bundle);
    expect(islandCount(html)).toBe(1);
    const parsed = readLibraryIsland(html)!;
    expect(parsed).not.toBeNull();
    expect(parsed.rootId).toBe('root');
    expect(parsed.space.pages.map((p) => p.id).sort()).toEqual(['child', 'root']);
    expect(parsed.space.databases.map((d) => d.id)).toEqual(['db-1']);
    // Nesting survives (openbook.space.json structure — parentId preserved).
    expect(parsed.space.pages.find((p) => p.id === 'child')?.parentId).toBe('root');
  });
});

describe('a page that another page links to', () => {
  const NOTHING = {editorjs: {blocks: []}, values: [], names: []};
  /** A page as the app saves it and the server gives it back: with its keys in another order. */
  const saved = async (blocks: NewBlock[]): Promise<PageSnapshot> => {
    const page = await projectBlockPageSnapshot(createDoc(blocks), NOTHING);
    const reorder = (value: unknown): unknown => Array.isArray(value) ? value.map(reorder)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([key, entry]) => [key, reorder(entry)]))
        : value;
    return reorder(JSON.parse(JSON.stringify(page))) as PageSnapshot;
  };
  const site = (linked: PageSnapshot, root = blockSnapshot([])): SiteBundle => {
    const record = (id: string, data: PageSnapshot) => ({
      id, name: id, data, hostedDatabaseId: null, databaseId: null, parentId: null, properties: {}, deletedAt: null, createdAt: '', updatedAt: ''});
    return {
      rootId: 'root',
      pages: [{id: 'root', title: 'Root', icon: '', snapshot: root}, {id: 'linked', title: 'Linked', icon: '', snapshot: projectSnapshotForExport(linked)}],
      space: {pages: [record('root', root), record('linked', linked)], databases: []},
    } as SiteBundle;
  };
  const exported = (bundle: SiteBundle, id = 'linked'): PageSnapshot =>
    readLibraryIsland(toHtmlSite(bundle))!.space.pages.find((page) => page.id === id)!.data;

  const RESULT: NewBlock[] = [
    {id: 'price', type: 'slider', props: {name: 'price', label: 'Price', value: 21}},
    {id: 'group', type: 'group', children: [{id: 'total', type: 'formula', props: {name: 'total', source: 'price * 2'}}]},
  ];

  it('is exported as it is stored, down to the byte', async () => {
    const page = await saved([...PARITY_BLOCKS, ...RESULT,
      {id: 'cols', type: 'columns', children: [{id: 'c1', type: 'column', children: [{id: 'in', type: 'paragraph', text: [{t: 'Inside'}]}]}]}]);
    expect((page.editorjs as {blocks: unknown[]}).blocks.length).toBeGreaterThan(10);
    expect(JSON.stringify(exported(site(page)))).toBe(JSON.stringify(page));
  });

  it('is exported with what its document shows, and nothing else', async () => {
    const page = await saved(RESULT);
    const html = toHtmlSite(site({
      ...page,
      editorjs: {blocks: [{id: 'old', type: 'paragraph', data: {text: 'Only in the old format'}}]},
      values: [['old', 'Old result'], ...page.values],
      names: [['Old name', 'old'], ...page.names],
    }));
    for (const text of ['Only in the old format', 'Old result', 'Old name']) expect(html.includes(text), text).toBe(false);
    const {editorjs, values, names} = readLibraryIsland(html)!.space.pages.find((entry) => entry.id === 'linked')!.data;
    expect(editorjs).toEqual({blocks: []});
    expect(new Map(values).get('total')).toBe(42);
    expect({values, names}).toEqual({values: page.values, names: page.names});
    expect(html).toContain('42'); // in the page itself, before anything is calculated
  });

  it('is exported without what was deleted since the app last saved it', async () => {
    const before = await saved([{id: 'kept', type: 'paragraph', text: [{t: 'Kept'}]}, {id: 'gone', type: 'paragraph', text: [{t: 'Deleted text'}]}]);
    const html = toHtmlSite(site({...before, blockdoc: encodeSnapshot(createDoc([{id: 'kept', type: 'paragraph', text: [{t: 'Kept'}]}]))}));
    expect([html.includes('Kept'), html.includes('Deleted text')]).toEqual([true, false]);
  });

  it('can be exported when what it keeps beside its document is damaged', () => {
    const page = {...blockSnapshot([{id: 'a', type: 'paragraph', text: [{t: 'Text'}]}]), editorjs: null, values: [null, 'x'], names: 7} as never;
    expect(exported(site(page))).toMatchObject({editorjs: {blocks: []}, values: [], names: []});
  });

  it('leaves the open page as the editor made it, with the current data of its charts', () => {
    const doc = createDoc([{id: 'chart', type: 'kitchart', props: {sourceMode: 'database', kind: 'bar'}}]);
    const root = projectSnapshotForExport({...NOTHING, editor: 'blocks', blockdoc: encodeSnapshot(doc)} as PageSnapshot,
      new Map([['chart', {value: [7, 9], labels: ['Open', 'Done']}]]) as never);
    expect(JSON.stringify(root.editorjs)).toContain('Open');
    expect(exported(site(blockSnapshot([]), root), 'root').editorjs).toEqual(JSON.parse(JSON.stringify(root.editorjs)));
  });
});

describe('island escaping (hostile page content)', () => {
  const tricky = blockSnapshot([
    {type: 'heading', text: [{t: '</script><script>alert(1)</script>'}], props: {level: 1}},
    {type: 'paragraph', text: [{t: 'a </div> b </ c'}]},
  ]);

  it('a </script> / </ in content cannot break the island or the document', () => {
    const evilName = 'Pwn </script><img src=x onerror=alert(1)>';
    const html = toHtml(tricky, evilName, '', new Map(), {id: 'p'});
    // The island is escaped: literal `</` becomes `<\/`, so the tag never closes early.
    expect(html).toContain('<\\/script>');
    // Exactly one island, and it still round-trips the source losslessly.
    expect(islandCount(html)).toBe(1);
    expect(readIsland<{name: string; data: PageSnapshot}>(html)!.data).toEqual(tricky);
    expect(readIsland<{name: string}>(html)!.name).toBe(evilName);
    // The visible body escapes the same content as text (no raw executable tag).
    expect(html).toContain('&lt;/script&gt;');
  });
});
