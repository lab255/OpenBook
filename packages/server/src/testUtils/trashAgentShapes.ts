import {emptyPageSnapshot} from '@book.dev/sdk';
import type {PageStore} from '../store';
export const trashAgentShapes = {
  self: 1, child: 2, 'depth-3': 4, 'host-row': 2, 'row-subpage': 3, 'individual-row': 1, 'nested-row': 4, 'row-cycle': 2,
} as const;
export type TrashAgentShape = keyof typeof trashAgentShapes;
export async function trashAgentShape(store: PageStore, shape: TrashAgentShape): Promise<string[]> {
  const page = (parentId?: string) => store.upsertPage({data: emptyPageSnapshot(), parentId});
  const root = await page();
  const ids = [root.id];
  if (shape === 'child' || shape === 'depth-3') {
    for (let i = 1; i < trashAgentShapes[shape]; i++) ids.push((await page(ids[ids.length - 1])).id);
  } else if (shape !== 'self') {
    const db = await store.createDatabase({pageId: root.id});
    const row = await store.createRow(db.id);
    if (shape === 'individual-row') return [row.id];
    ids.push(row.id);
    if (shape === 'row-cycle') await store.importBundle({mode: 'overwrite', pages: [{...root, parentId: row.id}], databases: []});
    if (shape === 'row-subpage' || shape === 'nested-row') ids.push((await page(row.id)).id);
    if (shape === 'nested-row') ids.push((await store.createRow((await store.createDatabase({pageId: ids[2]})).id)).id);
  }
  return ids;
}
