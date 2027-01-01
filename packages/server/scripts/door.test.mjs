/**
 * Run with Bun and nothing installed, like stopping.test.mjs: what the door for other computers
 * (src/doorMark.ts) relies on is up to the runtime that the desktop server is built with.
 */
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {deviceMark, isPlainTarget, readDeviceMark, readDoorLine} from '../src/doorMark.ts';
import {watchParentDeath} from '../src/parentDeath.ts';
import {whileAllowed} from '../src/whileAllowed.ts';

const secret = new Uint8Array(32).fill(7);
const key = 'a'.repeat(64);

// The same file again: a server that reads its secret as the real one does.
if (process.argv[2] === 'child') {
  const read = await readDoorLine(process.stdin, 400);
  console.log(read === 'gone' ? 'gone' : read === null ? 'none' : `read ${Buffer.from(read).equals(Buffer.from(secret))}`);
  if (read === 'gone') process.exit(0);
  // Only the input says here that the app has gone, as on Windows.
  watchParentDeath(() => { console.log('ended'); process.exit(0); }, {platform: 'win32'});
  setTimeout(() => { console.log('still here'); process.exit(0); }, 2500);
} else {
  if (!process.versions.bun) throw new Error('run this with Bun');
  let failed = false;
  const check = (name, right, got) => {
    console.log(`${right ? 'ok' : 'FAILED'}: ${name}${right ? '' : ` (${JSON.stringify(got)})`}`);
    failed ||= !right;
  };

  const line = `OPENBOOK_DOOR {"v":1,"secret":"${Buffer.from(secret).toString('hex')}"}\n`;
  const child = (write) => new Promise((resolve) => {
    const one = spawn(process.execPath, [import.meta.filename, 'child'], {stdio: ['pipe', 'pipe', 'inherit']});
    let said = '';
    one.stdout.on('data', (part) => { said += part; });
    one.on('close', () => resolve(said.trim().split('\n').join(', ')));
    write(one.stdin);
  });
  const later = (ms, then) => setTimeout(then, ms);
  const lines = [
    ['the secret is read, and the end of the input later means that the app has gone', 'read true, ended', (input) => { input.write(line); later(500, () => input.end()); }],
    ['also when the input ends right after the line', 'read true, ended', (input) => input.end(line)],
    ['an input that ends first means the same', 'gone', (input) => input.end(line.slice(0, 40))],
    ['without the line there is no door, and the end still counts', 'none, ended', (input) => later(900, () => input.end())],
  ];
  const heard = await Promise.all(lines.map(([, , write]) => child(write)));
  lines.forEach(([name, expected], i) => check(name, heard[i] === expected, heard[i]));

  let allowed = true;
  let heardOfIt = false;
  const server = createServer((request, response) => {
    if (request.url === '/cut') {
      response.writeHead(200, {'content-type': 'text/event-stream'});
      const live = new ReadableStream({start: (to) => to.enqueue(Buffer.from('data: {}\n\n')), cancel: () => { heardOfIt = true; }});
      const reader = whileAllowed(live, async () => allowed, 50).getReader();
      const pass = () => reader.read().then(({value}) => { response.write(value); return pass(); });
      pass().catch((err) => response.destroy(err));
      return;
    }
    const plain = isPlainTarget(request.url, new URL(`http://localhost${request.url}`));
    // As the server's adapter reads them. `request.headers` keeps only the last of two here.
    const headers = new Headers();
    for (let i = 0; i < request.rawHeaders.length; i += 2) headers.append(request.rawHeaders[i], request.rawHeaders[i + 1]);
    const marked = readDeviceMark(headers.get('x-openbook-device') ?? '', secret, request.method, request.url);
    response.end(JSON.stringify({url: request.url, plain, marked: marked === key}));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const send = (target, ...headers) => new Promise((resolve) => {
    const socket = connect(server.address().port, '127.0.0.1');
    let got = '';
    socket.on('data', (part) => { got += part; if (target === '/cut') later(200, () => { allowed = false; }); });
    socket.on('error', () => undefined);
    socket.on('close', () => resolve(got));
    socket.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n${headers.map((h) => `X-OpenBook-Device: ${h}\r\n`).join('')}\r\n`);
  });
  const answer = async (...args) => JSON.parse(/\{.*\}/.exec(await send(...args))[0]);
  const mark = (target) => deviceMark(secret, key, Math.floor(Date.now() / 1000), 'GET', target);
  const one = await answer('/api/pages?a=1', mark('/api/pages?a=1'));
  check('a mark counts for its own request', one.plain && one.marked, one);
  const two = await answer('/api/pages', mark('/api/pages'), mark('/api/pages'));
  check('a mark that is sent twice doesn\'t count', two.marked === false, two);
  const raw = await answer('/api/a/../b', mark('/api/a/../b'));
  check('the address arrives as it was sent, and is refused when it reads two ways', raw.url === '/api/a/../b' && raw.plain === false, raw);
  let looked = 0;
  const unread = whileAllowed(new ReadableStream({start: (to) => to.enqueue(new Uint8Array(1))}), async () => { looked++; return true; }, 10);
  await new Promise((resolve) => later(100, resolve));
  check('nothing looks again for an answer that nobody reads', looked === 0 && !unread.locked, looked);
  const broken = await Promise.race([send('/cut'), new Promise((resolve) => later(3000, () => resolve('it went on')))]);
  check('a live answer is cut once it isn\'t allowed, without a proper end', broken.includes('data: {}') && !broken.endsWith('0\r\n\r\n'), broken);
  check('and where it comes from hears of it', heardOfIt, heardOfIt);
  process.exit(failed ? 1 : 0);
}
