import type {Db} from './dbCore';

/** Equality/LATERAL alone is not enough: under extreme skew PostgreSQL can
 * estimate every child probe as matching the dominant parent's entire table.
 * Scope the fallback to transactions that actually execute a dependency query.
 * SET LOCAL is reset by COMMIT/ROLLBACK, including exceptions and deadlock retries.
 * Plain writes never change the planner setting. */
export function dependencyTransaction<T>(db: Db, run: (tx: Db) => Promise<T>): Promise<T> {
  return db.begin(async tx => {
    let indexed = false;
    let previous = 'on';
    const query: Db['query'] = async (sql, params) => {
      if (!indexed && sql.includes('/* dependency-indexes */')) {
        previous = (await tx.query<{enable_seqscan: string}>('SHOW enable_seqscan'))[0].enable_seqscan;
        await tx.query('SET LOCAL enable_seqscan = off');
        indexed = true;
      }
      return tx.query(sql, params);
    };
    const result = await run({query, begin: (fn, options) => tx.begin(fn, options), close: () => tx.close()});
    // Also restore inside a caller-owned outer transaction/savepoint.
    if (indexed) await tx.query(previous === 'off' ? 'SET LOCAL enable_seqscan = off' : 'SET LOCAL enable_seqscan = on');
    return result;
  });
}

/** Separate indexed containment edges; no workspace-wide host map. OFFSET 0
 * keeps the restore timestamp predicate outside the child lookup. Recursive
 * UNION deduplicates converging paths and terminates corrupt cycles. */
export function dependentChildren(parent: 'a' | 's' | 'root' | 'b', alias: 'p' | 'child' = 'p'): string {
  return `/* dependency-indexes */ JOIN LATERAL (
    SELECT child.id, child.deleted_at FROM pages child WHERE child.parent_id = ${parent}.id
    UNION ALL
    SELECT row.id, row.deleted_at FROM pages row
    WHERE row.database_id = (SELECT id FROM databases WHERE page_id = ${parent}.id)
    OFFSET 0
  ) ${alias} ON true`;
}
