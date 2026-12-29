import type {IncomingMessage, Server, ServerResponse} from 'node:http';
import type {Socket} from 'node:net';

/** What an ordinary request may still take once the server is asked to stop. */
const LAST_REQUESTS_MS = 3000;

/** The streams of changes: `/api/live`, `/api/stream` and those of one page or database. */
export const isLiveStream = (method = '', url = ''): boolean =>
  method === 'GET' && /^\/api\/(?:.+\/)?(?:live|stream)$/.test(url.split('?', 1)[0]);

/**
 * The addresses the server listens on, stopped together. Requests that are being answered may
 * finish within `limitMs`. Live streams have no end of their own, and the desktop app holds
 * one for as long as it runs, so they are cut off at once: waiting for them would keep the
 * database from ever being closed properly.
 *
 * Every socket is tracked here and ended one by one at the limit. The compiled server runs on
 * Bun, whose `closeAllConnections` leaves requests that are being answered open, so this file
 * is also checked there (scripts/stopping.test.mjs) and imports nothing but Node's own modules.
 */
export function listeners(limitMs = LAST_REQUESTS_MS): {add(server: Server): void; close(): Promise<void>} {
  const servers: Server[] = [];
  const open = new Set<Socket>();
  const live = new Set<Socket>();
  const track = (socket: Socket) => {
    if (open.has(socket)) return;
    open.add(socket);
    socket.once('close', () => open.delete(socket));
  };
  const stop = (server: Server) => new Promise<void>((resolve) => {
    // `close` only drops connections that are idle now, not those that become idle later.
    const idle = setInterval(() => server.closeIdleConnections(), 50);
    server.close(() => { clearInterval(idle); resolve(); });
  });
  return {
    add(server) {
      servers.push(server);
      server.on('connection', track);
      server.on('request', ({method, url, socket}: IncomingMessage, response: ServerResponse) => {
        track(socket);
        if (!isLiveStream(method, url) || response.writableEnded) return;
        // The connection may be used again, for example to save something.
        live.add(socket);
        response.once('close', () => live.delete(socket));
      });
    },
    async close() {
      const stopped = Promise.all(servers.map(stop));
      for (const socket of live) socket.destroy();
      const late = setTimeout(() => { for (const socket of open) socket.destroy(); }, limitMs);
      await stopped;
      clearTimeout(late);
    },
  };
}
