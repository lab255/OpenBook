import {readFileSync} from 'node:fs';
import * as Y from 'yjs';
import {expect, test} from 'vitest';
import {stampSnapshotAuthorsPerBlock, stampSnapshotMtimes, type PageSnapshot} from '@book.dev/sdk';
import {create, operations, blockText, findBlock, docToJSON, binaryReload} from '@book.dev/ui/verification';
import {ServerAuthoritativePersister, type ServerBlockDoc} from './collabPersist';

test('C1-MOVE repaired ids stay unique in React keys, attribution and mtime identity maps', async () => {
  const a = create(0);
  const b = create(1);
  const base = Y.encodeStateAsUpdate(a);
  const basePage = {editor: 'blocks', blockdoc: {blocks: docToJSON(a)}} as PageSnapshot;
  // Offline writers clone the same identity, then independently edit their copy.
  operations.move(a);
  operations.move(b);
  blockText(findBlock(a, 'a')!.block)!.insert(0, 'alice:');
  blockText(findBlock(b, 'a')!.block)!.insert(0, 'bob:');
  let stored: ServerBlockDoc | undefined;
  let authors = new Map<string, string>();
  const persister = new ServerAuthoritativePersister({
    loadBase: async () => base,
    debounceMs: 60_000,
    saveDoc: async (_pageId, blockdoc, byBlock) => {
      stored = blockdoc;
      authors = new Map(byBlock);
      return null;
    },
  });
  try {
    await persister.ingest('page', Y.encodeStateAsUpdate(a), 'alice');
    await persister.ingest('page', Y.encodeStateAsUpdate(b), 'bob');
    await persister.flushAll();
    const copies = stored!.blocks.filter(block => block.id === 'a');
    expect(copies.map(block => block.text?.map(run => run.t).join(''))).toEqual(['alice:abc']);
    const other = stored!.blocks.find(block => block.text?.map(run => run.t).join('') === 'bob:abc')!;
    expect(other.id).not.toBe('a');
    expect(authors.get(other.id)).toBe('bob');
    expect(authors.get('a')).toBe('alice');
    const next = {editor: 'blocks', blockdoc: stored} as PageSnapshot;
    const stamped = stampSnapshotAuthorsPerBlock(basePage, next, authors);
    // Alice retains the original ID; Bob retains his edited copy under its own ID.
    expect(stamped.authors!.filter(([id]) => id === 'a')).toEqual([['a', 'alice']]);
    expect(new Map(stamped.authors).get('a')).toBe('alice');
    const timed = stampSnapshotMtimes(null, next, '2026-01-01T00:00:00Z');
    expect(timed.mtimes!.filter(([id]) => id === 'a')).toHaveLength(1);
    expect(new Map(timed.mtimes).size).toBe(stored!.blocks.length);
    const repeated = stampSnapshotMtimes(timed, timed, '2026-01-02T00:00:00Z');
    expect(repeated.mtimes!.filter(([id]) => id === 'a').map(([, time]) => time)).toEqual(['2026-01-01T00:00:00Z']);
    // Bind the identity to the production React key expression, not a new mock renderer.
    const editor = readFileSync(new URL('../BlockEditor.tsx', import.meta.resolve('@book.dev/ui/verification')), 'utf8');
    expect(editor).toContain('<BlockRow key={__OB_SAFE_EXPORT_VIEWER__ ? blockId(block) : blockRenderKey(block)}');
    expect(editor).toContain('__OB_SAFE_EXPORT_VIEWER__ ? list.toArray() : visibleBlocks(list)).filter(');
    const keys = stored!.blocks.map(block => block.id);
    expect(keys.filter(key => key === 'a')).toHaveLength(1);
    const fresh = binaryReload(stored!);
    try { expect(docToJSON(fresh)).toEqual(stored!.blocks); }
    finally { fresh.destroy(); }
  } finally {
    await persister.close();
    a.destroy();
    b.destroy();
  }
});

// Keep the model-level race cases bound to every UI route named in the registry.
test('C1-MOVE entry-point bindings include keyboard, multi-drag and side-drop', () => {
  const source = (name: string): string => readFileSync(new URL(`../${name}`, import.meta.resolve('@book.dev/ui/verification')), 'utf8');
  expect(source('TextBlockView.tsx')).toContain('nestInToggle(editor.doc, id, e.shiftKey)');
  expect(source('useBlockEditor.ts')).toContain('nestInToggle(doc, blockId, true)');
  expect(source('BlockEditor.tsx')).toContain('moveBlocks(doc, ids, parentId, region === \'above\' ? target.index : target.index + 1)');
  expect(source('BlockEditor.tsx')).toContain('dropBeside(doc, sourceId, targetId, region)');
});
