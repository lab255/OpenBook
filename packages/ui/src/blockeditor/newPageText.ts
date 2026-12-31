import * as Y from 'yjs';
import {PageRevisionConflictError, type DataClient, type StoredPage} from '@book.dev/sdk';
import {changeNewPage, hasContent, nameFor, type NewPage} from '@/lib/newPage';
import {sharesHistory} from './jsonSeed';
import {openLegacyPage} from './legacyPage';
import {TEXT_BLOCKS, blockChildren, blockId, blockText, blockType, decodeSnapshot, docToJSON, makeBlock, rootBlocks, turnInto, type BlockDocSnapshot, type NewBlock} from './model';
import {projectBlockPageSnapshot} from './saveProjection';

const written = (doc: Y.Doc): NewBlock[] => JSON.parse(JSON.stringify(docToJSON(doc))) as NewBlock[];
const isEmpty = (block: NewBlock): boolean => block.type === 'paragraph' && !block.text?.length && !block.children?.length;

/**
 * Puts what was written in `from` into `to`, before what that holds: it can have text already,
 * from a template or somebody else. Only an empty first line is written in, not replaced, so
 * that nothing typed there meanwhile is lost. Returns the block of `to` for each one of `from`.
 *
 * `lead` is a title that the page can't take, because somebody else gave it one.
 */
export function bringText(from: Y.Doc, to: Y.Doc, lead = ''): Map<string, string> {
  const own = written(from);
  const text = own.length < 2 && own.every(isEmpty) ? [] : own;
  const moved = new Map(text.map((block) => [block.id!, block.id!]));
  const blocks: NewBlock[] = [...lead ? [{type: 'paragraph' as const, text: lead}] : [], ...text];
  if (!blocks.length) return moved;
  to.transact(() => {
    const root = rootBlocks(to);
    const only = root.length === 1 ? root.get(0) : null;
    const line = only && blockType(only) === 'paragraph' && !blockText(only)?.length && !blockChildren(only)?.length ? only : null;
    const [first, ...rest] = blocks;
    if (line && TEXT_BLOCKS.has(first.type as never) && !first.children?.length) {
      const id = blockId(line);
      if (first.type !== 'paragraph' || first.props) turnInto(to, id, first.type as never, first.props);
      const target = blockText(line)!;
      for (const run of typeof first.text === 'string' ? [{t: first.text}] : first.text ?? []) target.insert(target.length, run.t, ('a' in run && run.a) || {});
      root.insert(1, rest.map(makeBlock));
      if (first.id) moved.set(first.id, id);
    } else root.insert(0, blocks.map(makeBlock));
  }, 'local');
  return moved;
}

/** Takes out of `to` what an earlier try brought there, if nobody changed it since. That try can
 *  have arrived although its answer didn't, and the text would be there twice. */
export function takeBack(to: Y.Doc, {sent}: Pick<NewPage, 'sent'>): void {
  const ours = written(to).flatMap((block, i) => sent?.blocks.includes(JSON.stringify(block)) ? [i] : []);
  if (!ours.length) return;
  to.transact(() => {
    const root = rootBlocks(to);
    for (const i of ours.reverse()) root.delete(i, 1);
    if (!root.length) root.insert(0, [makeBlock({type: 'paragraph'})]);
  }, 'local');
}

/** Puts what was written in a new page into its page in the library, once. */
export function bringPage(page: NewPage, to: Y.Doc, lead = ''): Map<string, string> {
  const update = Y.encodeStateAsUpdate(page.doc);
  if (!sharesHistory(to, update)) {
    takeBack(to, page);
    return bringText(page.doc, to, lead);
  }
  // It was in that page already, and wasn't stored. The two merge, whatever part of it arrived.
  Y.applyUpdate(to, update, 'local');
  if (lead) to.transact(() => rootBlocks(to).insert(0, [makeBlock({type: 'paragraph', text: lead})]), 'local');
  return new Map(written(page.doc).map(({id}) => [id!, id!]));
}

/** Call it before `bringPage`. Afterwards it tells what `to` has from this new page, if it is left
 *  before that is stored. What others wrote isn't ours to put away: then it is none of it. */
export function keepPage({doc: from, sent}: NewPage, to: Y.Doc): (title: string) => Pick<NewPage, 'doc' | 'title' | 'sent'> {
  const theirs = new Set(written(to).map((block) => JSON.stringify(block)));
  const known = new Set([to.clientID, ...to.store.clients.keys(), ...from.store.clients.keys()]);
  return (title) => {
    const blocks = [...to.store.clients.keys()].every((client) => known.has(client)) ? written(to).map((block) => JSON.stringify(block)) : [];
    return {doc: to, title, sent: {blocks: [...sent?.blocks ?? [], ...blocks.filter((block) => !theirs.has(block))], names: [...sent?.names ?? [], title.trim()]}};
  };
}

/** What changes in `from` after its text moved changes in `to` as well, unless it was changed there:
 *  a picture that took a moment to read, or settings that are open beside the page. */
export function followText(from: Y.Doc, to: Y.Doc, moved: Map<string, string>): void {
  const content = (block: NewBlock): string => JSON.stringify({...block, id: undefined});
  const last = new Map(written(from).map((block) => [block.id!, content(block)]));
  from.on('update', () => {
    let after = -1;
    for (const block of written(from)) {
      const root = rootBlocks(to);
      const known = moved.get(block.id!);
      if (known) {
        after = root.toArray().findIndex((one) => blockId(one) === known);
        const before = last.get(block.id!), now = content(block);
        last.set(block.id!, now);
        if (after >= 0 && now !== before && content(written(to)[after]) === before) {
          const at = after;
          to.transact(() => { root.delete(at, 1); root.insert(at, [makeBlock({...block, id: known})]); }, 'local');
        }
        continue;
      }
      if (isEmpty(block)) continue;
      moved.set(block.id!, block.id!);
      last.set(block.id!, content(block));
      after += 1;
      to.transact(() => root.insert(after, [makeBlock(block)]), 'local');
    }
  });
}

const docOf = async (client: DataClient, {id, data}: StoredPage): Promise<Y.Doc> => data.blockdoc
  ? decodeSnapshot(data.blockdoc as BlockDocSnapshot)
  : openLegacyPage(id, data, (linked) => client.getPage(linked));

/** Stores what was written in a new page that isn't on screen any more, in its own page. */
export async function storeNewPage(client: DataClient, page: NewPage): Promise<void> {
  if (!hasContent(page)) return;
  const id = page.pageId!;
  let {sent = {blocks: [], names: []}} = page;
  let stored: StoredPage | null = await client.getPage(id);
  for (let attempt = 0; ; attempt++) {
    if (!stored) throw new Error('The page is gone');
    const doc = await docOf(client, stored);
    const name = nameFor({...page, sent}, stored.name ?? '');
    const theirs = written(doc).map((block) => JSON.stringify(block));
    bringPage({...page, sent}, doc, name === undefined ? page.title : '');
    const ours = written(doc).map((block) => JSON.stringify(block)).filter((block) => !theirs.includes(block));
    sent = {blocks: [...sent.blocks, ...ours], names: [...sent.names, page.title.trim()]};
    changeNewPage(page.id, {sent}); // before the answer, which can get lost
    const data = await projectBlockPageSnapshot(doc, stored.data);
    doc.destroy();
    try {
      await client.savePage({id, name: (name ?? stored.name)?.trim() || null, data, revisionAware: true, expectedRev: stored.rev});
      return;
    } catch (error) {
      if (attempt >= 2 || !(error instanceof PageRevisionConflictError)) throw error;
      stored = error.page; // Somebody else was faster. It goes before their text.
    }
  }
}

/** Puts the page of a new page that was given up in the Trash, if it holds nothing but what was sent
 *  from here. With anything else in it, or pages or rows under it, it stays. */
export async function trashNewPage(client: DataClient, page: NewPage, id: string): Promise<void> {
  const [stored, pages] = await Promise.all([client.getPage(id), client.listPages()]);
  if (!stored || pages.some(({parentId}) => parentId === id) || Object.keys(stored.properties ?? {}).length) return;
  if (![page.name, ...page.sent?.names ?? []].includes(stored.name ?? '')) return;
  if (stored.hostedDatabaseId && (await client.listRows(stored.hostedDatabaseId)).length) return;
  const doc = await docOf(client, stored);
  takeBack(doc, page);
  const empty = written(doc).every(isEmpty);
  doc.destroy();
  if (empty) await client.deletePage(id);
}
