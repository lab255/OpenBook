import type {Db} from './dbCore';
import {randomUUID} from './uuid';

/** Legacy timestamps cannot prove intent. Preserve exactly the connected
 * equal-stamp components that old restore could traverse, through both edges.
 * Compare timestamps in SQL (Postgres retains sub-millisecond precision), then
 * use union/find rather than an all-roots recursive closure: linear storage and
 * near-linear work even for a single database holding the whole workspace.
 * Existing UUID batches never merge with legacy data or with each other. */
export async function backfillTrashBatches(tx: Db): Promise<void> {
  // Empty trash needs no dependency walk (including minimal legacy schemas).
  const pending = await tx.query('SELECT id FROM pages WHERE deleted_at IS NOT NULL AND trash_batch_id IS NULL ORDER BY deleted_at LIMIT 1');
  if (!pending.length) return;
  const rows = await tx.query<{id: string; parent: string | null; host: string | null}>(`
    SELECT p.id, par.id AS parent, host.id AS host FROM pages p
    LEFT JOIN pages par ON par.id = p.parent_id AND par.deleted_at = p.deleted_at AND par.trash_batch_id IS NULL
    LEFT JOIN databases d ON d.id = p.database_id
    LEFT JOIN pages host ON host.id = d.page_id AND host.deleted_at = p.deleted_at AND host.trash_batch_id IS NULL
    WHERE p.deleted_at IS NOT NULL AND p.trash_batch_id IS NULL`);
  const parent = new Map(rows.map(row => [row.id, row.id]));
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    while (id !== root) {const next = parent.get(id)!; parent.set(id, root); id = next;}
    return root;
  };
  for (const row of rows) for (const edge of [row.parent, row.host]) {
    if (edge && parent.has(edge)) parent.set(find(row.id), find(edge));
  }
  const batches = new Map<string, string>();
  const assignments = rows.map(row => {
    const root = find(row.id);
    if (!batches.has(root)) batches.set(root, randomUUID());
    return {id: row.id, batch: batches.get(root)!};
  });
  for (let offset = 0; offset < assignments.length; offset += 1000) {
    await tx.query(`UPDATE pages p SET trash_batch_id = v.batch FROM
      jsonb_to_recordset($1::jsonb) AS v(id uuid, batch uuid)
      WHERE p.id = v.id AND p.deleted_at IS NOT NULL AND p.trash_batch_id IS NULL`,
    [JSON.stringify(assignments.slice(offset, offset + 1000))]);
  }
}
