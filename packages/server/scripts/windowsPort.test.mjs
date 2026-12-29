/**
 * Windows only, run with Bun and nothing installed: the desktop server must refuse to listen
 * on every address while another program holds its port on 127.0.0.1. On Windows that depends
 * on the runtime, so check it with the Bun version that the release builds with.
 */
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';

const release = readFileSync(new URL('../../../.github/workflows/release.yml', import.meta.url), 'utf8');
const released = /bun-version: "([^"]+)"/.exec(release)?.[1];
if (process.versions.bun !== released) throw new Error(`run this with Bun ${released}, as in release.yml, not ${process.versions.bun}`);

/** A program that holds the port and lets others share it, then checks that they can. */
const HOLDER = `
import socket, sys
def bind(host, port):
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind((host, port))
    s.listen()
    return s
held = bind("127.0.0.1", 0)
port = held.getsockname()[1]
bind("0.0.0.0", port).close()
print(port, flush=True)
sys.stdin.read()
`;
const holder = spawn('python', ['-c', HOLDER], {stdio: ['pipe', 'pipe', 'inherit']});
try {
  const port = await new Promise((resolve, reject) => {
    holder.stdout.once('data', (text) => resolve(Number(text)));
    holder.once('error', reject);
    holder.once('exit', () => reject(new Error('the other program could not hold the port')));
  });
  // The same call as the server makes through @hono/node-server.
  const outcome = await new Promise((resolve) => {
    const server = createServer();
    server.once('error', (error) => resolve(`refused: ${error.code ?? error.message}`));
    server.listen(port, '0.0.0.0', () => { server.close(); resolve('listening'); });
  });
  console.log(`0.0.0.0:${port} while 127.0.0.1:${port} is held: ${outcome}`);
  if (outcome === 'listening') process.exitCode = 1;
} finally {
  holder.kill();
}
