import {expect} from 'vitest';
import type {Db} from '../dbCore';

/** Both transactions arrive before the row lock. The winner may proceed only
 * once PostgreSQL reports that the other backend is blocked on that winner. */
export function contendedPageLock(observer: Db, actors: Db[], first: number) {
  const latch = () => {let resolve!: () => void; const promise = new Promise<void>(r => {resolve = r;}); return {promise, resolve};};
  const arrived = actors.map(latch), acquired = latch();
  const pids: number[] = [];
  let observed = false;
  const wrap = (db: Db, actor: number): Db => ({
    close: () => db.close(),
    begin: (fn, options) => db.begin(tx => fn(wrap(tx, actor)), options),
    async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
      if (!/^SELECT \* FROM pages WHERE id = \$1 FOR NO KEY UPDATE/i.test(sql.trim())) return db.query<T>(sql, params);
      pids[actor] = (await db.query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0].pid;
      arrived[actor].resolve();
      await Promise.all(arrived.map(a => a.promise));
      if (actor !== first) await acquired.promise;
      const result = await db.query<T>(sql, params);
      if (actor === first) {
        acquired.resolve();
        const deadline = Date.now() + 10_000;
        do {
          const rows = await observer.query<{blocked: boolean}>('SELECT $1::integer = ANY(pg_blocking_pids($2::integer)) AS blocked', [pids[first], pids[1 - first]]);
          if (rows[0].blocked) {observed = true; break;}
          await new Promise(resolve => setTimeout(resolve, 5));
        } while (Date.now() < deadline);
        expect(observed, 'both writers must contend on the same page row').toBe(true);
      }
      return result;
    },
  });
  return {dbs: actors.map(wrap), assert: () => expect(observed, 'pg_blocking_pids witnessed contention').toBe(true)};
}
