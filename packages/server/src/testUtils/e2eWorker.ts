/** Playwright's private child process. Only its parent can replace the store.
 * Keep the module graph and WASM warm across managed-page resets. */
import {mkdirSync, mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {startServer} from '../server';

const [root, port] = process.argv.slice(2);
if (!process.send) throw new Error('Expected a Playwright IPC channel');
process.on('disconnect', () => process.exit(0));
mkdirSync(root, {recursive: true});
const boot = () => startServer({
  dataDir: mkdtempSync(join(root, 'workspace-')),
  host: '127.0.0.1',
  port: Number(port),
});
let server = await boot();
process.on('message', async message => {
  if (message !== 'reset') return;
  await server.close();
  server = await boot();
  process.send?.('ready');
});
