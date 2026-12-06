import {assertDrivenPageScans} from './trashSparse';
import {expect} from 'vitest';
import type {Db} from '../dbCore';
import {dependentChildren, dependencyTransaction} from '../pageDependencies';
interface Plan { 'Node Type': string; 'Index Name'?: string; 'Relation Name'?: string; 'Actual Loops'?: number; Plans?: Plan[] }
const flatten = (p: Plan): Plan[] => [p, ...(p.Plans ?? []).flatMap(flatten)];
/** Shared by embedded and real PostgreSQL, with statistics and restore's filter. */
export async function checkTrashPlan(database: Db, mixed = false): Promise<void> {
  return dependencyTransaction(database, async db => {
    const [{id: host}] = await db.query<{id: string}>('INSERT INTO pages (id, deleted_at) VALUES (gen_random_uuid(), now()) RETURNING id');
    const [{id: database}] = await db.query<{id: string}>('INSERT INTO databases (id, page_id) VALUES (gen_random_uuid(), $1) RETURNING id', [host]);
    await db.query('INSERT INTO pages (id) SELECT gen_random_uuid() FROM generate_series(1, 3000)');
    await db.query('INSERT INTO pages (id, database_id, deleted_at) SELECT gen_random_uuid(), $1, (SELECT deleted_at FROM pages WHERE id = $2) FROM generate_series(1, 10000)', [database, host]);
    if (mixed) {
      await db.query(`WITH hosts AS (INSERT INTO pages (id) SELECT gen_random_uuid() FROM generate_series(1, 150) RETURNING id)
      INSERT INTO databases (id, page_id) SELECT gen_random_uuid(), id FROM hosts`);
      await db.query('INSERT INTO pages (id, database_id) SELECT gen_random_uuid(), d.id FROM databases d CROSS JOIN generate_series(1, 2) WHERE d.id <> $1', [database]);
    }
    await db.query('ANALYZE pages');
    await db.query('ANALYZE databases');
    const indexes = await db.query<{indexname: string}>('SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()');
    for (const name of ['pages_parent_id_idx', 'pages_database_id_idx', 'databases_page_id_key']) expect(indexes.map(i => i.indexname)).toContain(name);
    const plan = await db.query<{'QUERY PLAN': {Plan: Plan}[]}>(`EXPLAIN (ANALYZE, FORMAT JSON, BUFFERS)
    WITH RECURSIVE affected(id) AS (
      SELECT id FROM pages WHERE id = $1
      UNION SELECT p.id FROM affected a ${dependentChildren('a')}
      WHERE p.deleted_at = (SELECT deleted_at FROM pages WHERE id = $1)
    ) SELECT id FROM affected`, [host]);
    if (mixed) {
      const shapes = [
        `WITH RECURSIVE affected(id) AS (SELECT id FROM pages WHERE id = $1 UNION SELECT p.id FROM affected a ${dependentChildren('a')})
       SELECT p.id FROM pages p JOIN affected a ON a.id = p.id ORDER BY p.id FOR UPDATE OF p`,
        `WITH RECURSIVE dependents(id) AS (
        SELECT p.id FROM pages root ${dependentChildren('root')} WHERE root.deleted_at IS NOT NULL
        UNION SELECT p.id FROM dependents a ${dependentChildren('a')})
       SELECT id FROM pages WHERE deleted_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dependents d WHERE d.id = pages.id)`,
      ];
      for (const [i, sql] of shapes.entries()) {
        const result = await db.query<{'QUERY PLAN': {Plan: Plan}[]}>(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, i === 0 ? [host] : []);
        assertDrivenPageScans(result);
        const nodes = flatten(result[0]['QUERY PLAN'][0].Plan);
        expect(nodes.filter(p => p['Relation Name'] === 'databases' && p['Node Type'] === 'Seq Scan' && (p['Actual Loops'] ?? 0) > 1), i === 0 ? 'purge' : 'list').toEqual([]);
      }
      expect(flatten(plan[0]['QUERY PLAN'][0].Plan).filter(p => p['Relation Name'] === 'databases' && p['Node Type'] === 'Seq Scan' && (p['Actual Loops'] ?? 0) > 1), 'restore').toEqual([]);
    }
    assertDrivenPageScans(plan);
    const nodes = flatten(plan[0]['QUERY PLAN'][0].Plan);
    const recursive = nodes.find(p => p['Node Type'] === 'Recursive Union')!;
    expect(recursive).toBeDefined();
    const expansion = flatten(recursive.Plans![1]);
    expect(expansion.filter(p => p['Relation Name'] === 'pages' && p['Node Type'] === 'Seq Scan')).toEqual([]);
    const used = expansion.flatMap(p => p['Index Name'] ? [p['Index Name']] : []);
    expect(used.some(name => name.startsWith('pages_parent'))).toBe(true);
    expect(used.some(name => name.startsWith('pages_database'))).toBe(true);
    process.stdout.write(`AA1 recursive expansion indexes: ${used.join(', ')}\n`);
  });
}
