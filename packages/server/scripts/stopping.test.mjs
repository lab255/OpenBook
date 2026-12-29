/**
 * Run with Bun and nothing installed: the desktop server must let go of every connection when
 * it stops, or the app ends it before the database is closed. What a runtime does with open
 * connections differs, so check it with the Bun version that the release builds with.
 */
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {listeners} from '../src/listeners.ts';

const release = readFileSync(new URL('../../../.github/workflows/release.yml', import.meta.url), 'utf8');
const released = /bun-version: "([^"]+)"/.exec(release)?.[1];
if (process.versions.bun !== released) throw new Error(`run this with Bun ${released}, as in release.yml, not ${process.versions.bun}`);

const LIMIT = 500;
/** A stream that ends at once. */
const GONE = '/api/pages/gone/stream';

/** How long the server takes to stop while clients that sent `requests` stay connected. A list is sent over one connection. */
async function stopping(requests) {
  const listening = listeners(LIMIT);
  const server = createServer((request, response) => {
    if (request.url === GONE) return void response.writeHead(404, {'content-length': 0}).end();
    response.writeHead(200, {'content-type': 'text/event-stream'});
    response.write('data: {}\n\n');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  listening.add(server);
  const clients = requests.map((texts) => {
    const client = connect(server.address().port, '127.0.0.1');
    client.on('error', () => undefined);
    // No client sends the next request before the last answer.
    const [first, next = ''] = [texts].flat();
    client.once('data', () => client.write(next));
    client.on('data', () => undefined);
    client.write(first);
    return new Promise((resolve) => client.once('close', resolve));
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const started = Date.now();
  const ended = await Promise.race([
    Promise.all([listening.close(), ...clients]).then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), LIMIT * 4)),
  ]);
  return ended ? Date.now() - started : Infinity;
}

const get = (path) => `GET ${path} HTTP/1.1\r\nHost: localhost\r\n\r\n`;
const upload = 'POST /api/pages HTTP/1.1\r\nHost: localhost\r\nContent-Length: 50\r\n\r\n{';
const checks = [
  ['live streams end at once', [get('/api/live'), get('/api/pages/p1/stream?clientId=c')], 0, LIMIT],
  ['a save after a stream that ended gets its time', [[get(GONE), upload]], LIMIT - 50, LIMIT * 3],
  ['other requests end at the limit', [get('/api/pages'), upload], LIMIT - 50, LIMIT * 3],
];
for (const [name, requests, from, to] of checks) {
  const took = await stopping(requests);
  const passed = took >= from && took < to;
  console.log(`${passed ? 'ok' : 'FAILED'}: ${name} (${took} ms)`);
  if (!passed) process.exitCode = 1;
}
process.exit();
