import type {Db} from '../dbCore';
export interface StatementTrace {sql: string; params?: unknown[]; ms: number; beforePlan?: unknown; diagnostic?: unknown; context?: unknown}
const rollback = new Error('diagnostic rollback');
/** Replays in a savepoint and always rolls back, including EXPLAIN ANALYZE writes. */
export async function explainStatements(db: Db, statements: StatementTrace[]): Promise<void> {
  for (const statement of statements) {
    if (!/^\s*(WITH|SELECT|UPDATE|DELETE|INSERT)\b/i.test(statement.sql) || statement.sql.includes('set_config')) continue;
    try {
      await db.begin(async tx => {
        statement.diagnostic = await tx.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement.sql}`, statement.params);
        throw rollback;
      });
    } catch (error) {if (error !== rollback) statement.diagnostic = String(error);}
  }
  process.stdout.write(`SLOW OPERATION STATEMENTS ${JSON.stringify(statements)}\n`);
}
export function traceDatabase(db: Db, statements: StatementTrace[], overhead: {ms: number}): Db {
  return {
    close: async () => {}, begin: fn => db.begin(tx => fn(traceDatabase(tx, statements, overhead))),
    query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {
      const trace: StatementTrace = {sql, params, ms: 0};
      // Preserve the exact pre-write plan, before reseeding, stats changes or a
      // restore changes the timestamp predicate. Do not count diagnostic cost.
      if (sql.includes('UPDATE pages SET deleted_at = NULL')) {
        const start = performance.now();
        trace.context = await db.query(`SELECT n_live_tup, n_dead_tup, last_autoanalyze, last_autovacuum, analyze_count, autovacuum_count
          FROM pg_stat_all_tables WHERE relid = 'pages'::regclass`);
        trace.beforePlan = await db.query(`EXPLAIN (FORMAT JSON) ${sql}`, params);
        overhead.ms += performance.now() - start;
      }
      const start = performance.now();
      const result = await db.query<T>(sql, params);
      trace.ms = performance.now() - start;
      statements.push(trace);
      return result;
    },
  };
}
