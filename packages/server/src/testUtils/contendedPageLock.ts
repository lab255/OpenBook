import {expect} from 'vitest';
import type {Db} from '../dbCore';

/** Both transactions arrive before the row lock. The winner may proceed only
 * once PostgreSQL reports that the other backend is blocked on that winner. */
export function contendedPageLock(observer: Db, actors: Db[], first: number, selects: Array<(sql: string) => boolean> = actors.map(() => sql => /^SELECT \* FROM pages WHERE id = \$1 FOR NO KEY UPDATE/i.test(sql.trim()))) {
  const latch = () => {let resolve!: () => void; const promise = new Promise<void>(r => {resolve = r;}); return {promise, resolve};};
  const arrived = actors.map(latch), acquired = latch();
  const pids: number[] = [];
  let observed = false;
  const intercepted = actors.map(() => false);
  const wrap = (db: Db, actor: number): Db => ({
    close: () => db.close(),
    begin: (fn, options) => db.begin(tx => fn(wrap(tx, actor)), options),
    async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
      if (intercepted[actor] || !selects[actor](sql)) return db.query<T>(sql, params);
      intercepted[actor] = true;
      pids[actor] = (await db.query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0].pid;
      arrived[actor].resolve();
      await Promise.all(arrived.map(a => a.promise));
      if (actor !== first) await acquired.promise;
      const result = await db.query<T>(sql, params);
      if (actor === first) {
        acquired.resolve();
        const deadline = Date.now() + 10_000;
        do {
          const rows = await observer.query<{blocked: boolean; blockers: number[]}>('SELECT $1::integer = ANY(pg_blocking_pids($2::integer)) AS blocked, pg_blocking_pids($2::integer) AS blockers', [pids[first], pids[1 - first]]);
          if (rows[0].blocked) {
            observed = true;
            process.stdout.write(JSON.stringify({probe:'pg_blocking_pids',first,pids,blockers:rows[0].blockers})+'\n');
            break;
          }
          await new Promise(resolve => setTimeout(resolve, 5));
        } while (Date.now() < deadline);
        expect(observed, 'both writers must contend on the same page row').toBe(true);
      }
      return result;
    },
  });
  return {dbs: actors.map(wrap), assert: () => expect(observed, 'pg_blocking_pids witnessed contention').toBe(true)};
}
