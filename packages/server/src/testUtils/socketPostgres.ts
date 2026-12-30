import {PGlite} from '@electric-sql/pglite';
import {PGLiteSocketServer} from '@electric-sql/pglite-socket';
import {PostgresDb} from '../db';

/** The driver for PostgreSQL, talking to the embedded database: how values are sent is as on a
 *  server, for where there is none. It is one connection, so nothing here can race. */
export async function socketPostgres(): Promise<{db: PostgresDb; destroy: () => Promise<void>}> {
  const pglite = await PGlite.create('memory://');
  const socket = new PGLiteSocketServer({db: pglite, host: '127.0.0.1', port: 0});
  const port = new Promise<number>((resolve) => socket.addEventListener('listening', (event) => resolve((event as CustomEvent<{port: number}>).detail.port)));
  await socket.start();
  const db = new PostgresDb(`postgres://postgres@127.0.0.1:${await port}/postgres`, {max: 1});
  return {db, destroy: async () => {
    await db.close();
    await socket.stop();
    await pglite.close();
  }};
}
