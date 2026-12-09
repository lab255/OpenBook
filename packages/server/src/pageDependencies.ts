import type {Db, TransactionOptions} from './dbCore';

/** Equality/LATERAL alone is not enough: under extreme skew PostgreSQL can
 * estimate every child probe as matching the dominant parent's entire table.
 * Scope the fallback to transactions that actually execute a dependency query.
 * SET LOCAL is reset by COMMIT/ROLLBACK, including exceptions and deadlock retries.
 * Plain writes never change the planner setting. */
export function dependencyTransaction<T>(db: Db, run: (tx: Db) => Promise<T>, options?: TransactionOptions): Promise<T> {
  return db.begin(async tx => {
    let indexed = false;
    let previous = {enable_seqscan: 'on', jit: 'off'};
    const query: Db['query'] = async (sql, params) => {
      if (!indexed && sql.includes('/* dependency-indexes */')) {
        previous = (await tx.query<{enable_seqscan: string; jit: string}>('SELECT current_setting(\'enable_seqscan\') AS enable_seqscan, current_setting(\'jit\') AS jit'))[0];
        // Disabled-path cost penalties can cross PostgreSQL's JIT threshold.
        // These short recursive queries must not pay LLVM compilation overhead.
        await tx.query('SELECT set_config(\'enable_seqscan\', \'off\', true), set_config(\'jit\', \'off\', true)');
        indexed = true;
      }
      return tx.query(sql, params);
    };
    const result = await run({query, begin: (fn, nestedOptions) => dependencyTransaction(tx, fn, nestedOptions), close: () => tx.close()});
    // Also restore inside a caller-owned outer transaction/savepoint.
    if (indexed) await tx.query('SELECT set_config(\'enable_seqscan\', $1, true), set_config(\'jit\', $2, true)', [previous.enable_seqscan, previous.jit]);
    return result;
  }, options);
}

/** Separate indexed containment edges; no workspace-wide host map. OFFSET 0
 * keeps the restore membership predicate outside the child lookup. Recursive
 * UNION deduplicates converging paths and terminates corrupt cycles. */
export function dependentChildren(parent: 'a' | 's' | 'root' | 'b', alias: 'p' | 'child' = 'p', withBatch = false): string {
  return `/* dependency-indexes */ JOIN LATERAL (
    SELECT child.id, child.deleted_at${withBatch ? ', child.trash_batch_id' : ''} FROM pages child WHERE child.parent_id = ${parent}.id
    UNION ALL
    SELECT row.id, row.deleted_at${withBatch ? ', row.trash_batch_id' : ''} FROM pages row
    WHERE row.database_id = (SELECT id FROM databases WHERE page_id = ${parent}.id)
    OFFSET 0
  ) ${alias} ON true`;
}
