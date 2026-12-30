import * as Y from 'yjs';
import {PageRevisionConflictError, type DataClient, type StoredPage} from '@book.dev/sdk';
import {hasContent, nameFor, type NewPage} from '@/lib/newPage';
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

/** What `from` still gets after its text moved, such as a pasted picture that took a moment to
 *  read, moves too. */
export function followText(from: Y.Doc, to: Y.Doc, moved: Map<string, string>): void {
  from.on('update', () => {
    let after = -1;
    for (const block of written(from)) {
      const root = rootBlocks(to);
      const known = moved.get(block.id!);
      if (known) {
        after = root.toArray().findIndex((one) => blockId(one) === known);
        continue;
      }
      if (isEmpty(block)) continue;
      moved.set(block.id!, block.id!);
      after += 1;
      to.transact(() => root.insert(after, [makeBlock(block)]), 'local');
    }
  });
}

/** Stores what was written in a new page that isn't on screen any more, in its own page. */
export async function storeNewPage(client: DataClient, page: NewPage): Promise<void> {
  if (!hasContent(page)) return;
  const id = page.pageId!;
  let stored: StoredPage | null = await client.getPage(id);
  for (let attempt = 0; ; attempt++) {
    if (!stored) throw new Error('The page is gone');
    const snapshot = stored.data.blockdoc as BlockDocSnapshot | undefined;
    const doc = snapshot ? decodeSnapshot(snapshot) : await openLegacyPage(id, stored.data, (linked) => client.getPage(linked));
    const name = nameFor(page, stored.name ?? '');
    bringText(page.doc, doc, name === undefined ? page.title : '');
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
