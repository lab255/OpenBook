import type {Db} from '../dbCore';
/** Persisted write sets of page, database, review, sharing, version and upload routes. */
export async function trashEffects(db: Db): Promise<Record<string, unknown>> {
  const effects: Record<string, unknown> = {};
  for (const table of ['pages', 'databases', 'comments', 'suggestions', 'proposals', 'page_acl', 'page_versions', 'assets', 'asset_refs', 'database_form_capabilities', 'form_uploads', 'write_keys']) {
    effects[table] = await db.query(`SELECT row_to_json(t)::text AS row FROM ${table} t ORDER BY row_to_json(t)::text`);
  }
  return effects;
}
