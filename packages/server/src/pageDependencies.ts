/** One indexed expansion of both containment edges. Keep the branches separate:
 * an OR join can make PostgreSQL scan all pages for every recursive work row.
 * The uncorrelated host map is an InitPlan: one scan per statement, even
 * when a small databases table would otherwise be scanned per work row.
 * OFFSET 0 keeps restore's timestamp filter outside this indexed expansion.
 * The enclosing recursive UNION deduplicates converging paths and cycles. */
export function dependentChildren(parent: 'a' | 's' | 'root' | 'b', alias: 'p' | 'child' = 'p'): string {
  return `JOIN LATERAL (
    SELECT child.id, child.deleted_at FROM pages child WHERE child.parent_id = ${parent}.id
    UNION ALL
    SELECT row.id, row.deleted_at FROM pages row
    WHERE row.database_id = ((SELECT jsonb_object_agg(page_id, id) FROM databases) ->> ${parent}.id::text)::uuid
    OFFSET 0
  ) ${alias} ON true`;
}
