import {describe, expect, it, vi} from 'vitest';
import type {AgentProposal, PageInput, PageSnapshot, StoredPage, StoredSuggestion} from '@book.dev/sdk';
import * as Y from 'yjs';
import {sharesHistory} from '@/blockeditor/jsonSeed';
import {buildsOnOtherHistory, convertLegacyPage, openLegacyPage} from '@/blockeditor/legacyPage';
import {blockId, blockText, blockType, createSeededDoc, decodeSnapshot, docToJSON, migrateLegacyBlocks, rootBlocks, type BlockDocSnapshot} from '@/blockeditor/model';
import {applyProposal, registerBlockEditorDoc, routeAiSuggestions, type ApplyClient, type PolicyClient} from '../aiBridge';

// A page as the app stored it before it had blocks.
const old = (): PageSnapshot => ({
  editorjs: {blocks: [
    {id: 'l-0', type: 'header', data: {text: 'Garden diary', level: 2}},
    {id: 'l-1', type: 'paragraph', data: {text: 'Written <b>long</b> ago'}},
    {id: 'l-2', type: 'table', data: {withHeadings: true, content: [['Month', 'Height'], ['April', '2 mm']]}},
    {id: 'l-3', type: 'slider', data: {cellId: 'c1', name: 'water', min: 0, max: 9, initial: 4}},
    {id: 'l-4', type: 'subpage', data: {pageId: 'linked'}},
  ]},
  values: [], names: [['water', 'c1']],
}) as unknown as PageSnapshot;

/** A store that keeps what it is given, as a server without live updates does. */
function storeWith(data: PageSnapshot) {
  let page = {id: 'diary', name: 'Diary', rev: 1, data} as unknown as StoredPage;
  const client = {
    getPage: vi.fn(async (id: string) => (id === 'linked' ? {id, name: 'Roses'} as StoredPage : page)),
    savePage: vi.fn(async (input: PageInput) => (page = {...page, ...input, rev: page.rev! + 1} as StoredPage)),
    applyPageUpdate: vi.fn(async () => false),
    getInstanceInfo: async () => ({agentEdits: 'direct'}), getPageAgentEdits: async () => 'inherit',
    updateSuggestion: async () => ({}), deleteSuggestion: async () => true,
  };
  return {client: client as unknown as ApplyClient & PolicyClient, saves: client.savePage, stored: () => page.data};
}
/** What someone sees who opens the page now. */
const shown = (data: PageSnapshot): string[] => [...rootBlocks(decodeSnapshot(data.blockdoc as BlockDocSnapshot))].map((block) => `${blockType(block)}: ${blockText(block)?.toString() ?? ''}`);
const OLD = ['heading: Garden diary', 'paragraph: Written long ago', 'table: ', 'slider: ', 'paragraph: 📄 Roses'];
const proposal = (kind: AgentProposal['kind'], payload: Record<string, unknown>): AgentProposal => ({id: 's', kind, summary: '', pageId: 'diary', before: '', after: '', payload});
const line = {type: 'paragraph', text: 'A new line'};
const idOf = async (at: number): Promise<string> => blockId(rootBlocks(await openLegacyPage('diary', old(), async () => null)).get(at));

describe('a proposal for a closed page in the old format', () => {
  it.each<[string, AgentProposal['kind'], () => Promise<Record<string, unknown>>, string[]]>([
    ['blocks at the end', 'append_blocks', async () => ({blocks: [line]}), [...OLD, 'paragraph: A new line']],
    ['blocks at the start', 'insert_blocks', async () => ({index: 0, blocks: [line]}), ['paragraph: A new line', ...OLD]],
    ['another text', 'update_block', async () => ({blockId: await idOf(1), text: 'Written today'}), [OLD[0], 'paragraph: Written today', ...OLD.slice(2)]],
    ['a deleted block', 'delete_block', async () => ({blockId: await idOf(1)}), [OLD[0], ...OLD.slice(2)]],
    ['a moved block', 'move_block', async () => ({blockId: await idOf(1), index: 0}), [OLD[1], OLD[0], ...OLD.slice(2)]],
    ['other properties', 'set_block_props', async () => ({blockId: await idOf(0), props: {level: 3}}), OLD],
    ['another value', 'set_kit_value', async () => ({name: 'water', value: 7}), OLD],
    ['a table row', 'table_insert_row', async () => ({tableId: await idOf(2), rowIndex: 1}), OLD],
  ])('%s: everything written before stays in sight', async (_, kind, payload, expected) => {
    const {client, saves, stored} = storeWith(old());
    await applyProposal(client, proposal(kind, await payload()));
    expect(saves).toHaveBeenCalledOnce();
    expect(shown(stored())).toEqual(expected);
    expect(stored().editorjs).toEqual(old().editorjs); // and the original is kept, as after opening the page
  });

  it('is refused, and changes nothing, when it is about a block that the page does not have', async () => {
    for (const [kind, payload] of [
      ['update_block', {blockId: 'l-1', text: 'x'}], ['delete_block', {blockId: 'l-1'}], ['set_block_props', {blockId: 'l-1', props: {level: 1}}], ['set_kit_value', {name: 'nothing', value: 1}],
      ['move_block', {blockId: 'l-1', index: 0}], ['insert_blocks', {afterId: 'l-1', blocks: [line]}], ['table_insert_row', {tableId: 'l-2', rowIndex: 0}],
    ] as const) {
      const {client, saves, stored} = storeWith(old());
      await expect(applyProposal(client, proposal(kind, payload)), kind).rejects.toThrow();
      expect(saves).not.toHaveBeenCalled();
      expect(stored()).toEqual(old());
    }
  });

  it('is converted for the assistant in Direct mode too', async () => {
    const {client, stored} = storeWith(old());
    const suggestion = {id: 's', pageId: 'diary', kind: 'insert', payload: {applyKind: 'append_blocks', blocks: [line]}} as unknown as StoredSuggestion;
    expect(await routeAiSuggestions(client, [suggestion])).toMatchObject({applied: 1, failed: []});
    expect(shown(stored())).toEqual([...OLD, 'paragraph: A new line']);
  });

  it('merges with someone who has the page open elsewhere: nothing twice, nothing gone', async () => {
    const {client, stored} = storeWith(old());
    const theirs = await openLegacyPage('diary', old(), async (id) => client.getPage(id));
    blockText(rootBlocks(theirs).get(1))!.insert(0, 'Not ');
    await applyProposal(client, proposal('append_blocks', {blocks: [line]}));
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(decodeSnapshot(stored().blockdoc as BlockDocSnapshot)));
    expect([...rootBlocks(theirs)].map((block) => blockText(block)?.toString() ?? '')).toEqual(['Garden diary', 'Not Written long ago', '', '', '📄 Roses', 'A new line']);
  });

  it('goes to the open editor as before', async () => {
    const {client, saves} = storeWith(old());
    const live = await openLegacyPage('diary', old(), async () => null);
    const close = registerBlockEditorDoc('diary', live);
    await applyProposal(client, proposal('append_blocks', {blocks: [line]}));
    close();
    expect(rootBlocks(live).length).toBe(6);
    expect(saves).not.toHaveBeenCalled();
  });
});

describe('the conversion of a page in the old format', () => {
  const titled = (title?: string) => convertLegacyPage('diary', old(), new Map(title ? [['linked', title]] : []));
  /** As every version up to 4.6.3 converts a page. */
  const before = (data: PageSnapshot, title: string) => createSeededDoc(migrateLegacyBlocks((data.editorjs as {blocks: never[]}).blocks, {values: data.values, names: data.names, pageLabels: new Map([['linked', title]])}), 'mig-diary');
  const bytes = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc);

  it('is the same as before, byte for byte, when the page links to nothing', () => {
    const data = old();
    (data.editorjs as {blocks: unknown[]}).blocks.pop();
    expect(bytes(convertLegacyPage('diary', data))).toEqual(bytes(before(data, 'Roses')));
  });

  it('has the same blocks as before, and the same ids, when it does', () => {
    expect(docToJSON(titled('Roses'))).toEqual(docToJSON(before(old(), 'Roses')));
  });

  it('is one history for the same names, and another for other names', () => {
    expect(bytes(titled('Roses'))).toEqual(bytes(titled('Roses')));
    for (const other of [titled('Red roses'), titled(), before(old(), 'Roses')]) {
      expect(sharesHistory(titled('Roses'), bytes(other))).toBe(false);
      expect(sharesHistory(other, bytes(titled('Roses')))).toBe(false);
    }
  });

  it('knows an edit that builds on it from one that builds on another', () => {
    const edits = (doc: Y.Doc, edit: () => void): Uint8Array[] => { const sent: Uint8Array[] = []; doc.on('update', (update) => sent.push(update)); edit(); return sent; };
    const text = (doc: Y.Doc) => blockText(rootBlocks(doc).get(1))!;
    const [mine, peer, other] = [titled('Roses'), titled('Roses'), titled('Red roses')];
    const [first, second, gone] = edits(peer, () => { text(peer).insert(0, 'a'); text(peer).insert(1, 'b'); text(peer).delete(5, 2); });
    expect([first, gone].map((update) => buildsOnOtherHistory(mine, update))).toEqual([false, false]);
    expect(buildsOnOtherHistory(mine, second)).toBe(true); // the first is still on its way
    Y.applyUpdate(mine, first);
    expect(buildsOnOtherHistory(mine, second)).toBe(false);
    for (const update of edits(other, () => { text(other).insert(0, 'a'); text(other).insert(1, 'b'); text(other).delete(5, 2); })) expect(buildsOnOtherHistory(mine, update)).toBe(true);
  });
});
