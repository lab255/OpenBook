/**
 * What `save_web_page` may request. The names below resolve to made-up public addresses,
 * and only the last step, the connection itself, is led to a server on this machine. All
 * checks on addresses are the real ones and see what they would see on the internet.
 */
import assert from 'node:assert/strict';
import {createServer, type IncomingHttpHeaders} from 'node:http';
import type {AddressInfo} from 'node:net';
import {networkInterfaces} from 'node:os';
import {brotliCompressSync, gzipSync} from 'node:zlib';
import {createWebFetch, isPublicAddress, isSameSite, parseWebAddress, WebFetchError, type WebFetchOptions} from '../src/webFetch';

let passed = 0;
const check = async (label: string, test: () => void | Promise<void>): Promise<void> => {
  await test();
  passed += 1;
  console.log(`  ✓ ${label}`);
};

await check('private, local, metadata and reserved addresses are not public', () => {
  const closed = [
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '100.100.100.200', '127.0.0.1', '127.255.255.254', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.0.0.192', '192.0.2.1', '192.168.1.1', '198.18.0.1', '198.19.255.255', '203.0.113.9', '224.0.0.1', '240.0.0.1', '255.255.255.255', '168.63.129.16',
    '::', '::1', 'fe80::1', 'fe80::1%en0', 'fc00::1', 'fd00:ec2::254', 'ff02::1', '2001:db8::1', '2001::1', '2002:7f00:1::', '2002:a00:1::1', '3fff::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:169.254.169.254', '::ffff:8.8.8.8', '::127.0.0.1', '64:ff9b::127.0.0.1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::8.8.8.8',
    'localhost', '', '1.2.3', '0x7f.1',
  ];
  assert.deepEqual(closed.filter(isPublicAddress), []);
});
await check('ordinary addresses are public', () => {
  const open = ['8.8.8.8', '93.184.216.34', '100.63.255.255', '100.128.0.1', '172.15.255.255', '172.32.0.1', '192.0.1.1', '223.255.255.255', '2606:4700::1111', '2001:4860:4860::8888', '64:ff9b::8.8.8.8'];
  assert.deepEqual(open.filter((address) => !isPublicAddress(address)), []);
});
await check('another network of the same home or office counts as near', () => {
  assert.ok(isSameSite('2001:db9:7:5601::10', '2001:db9:7:5602::99') && !isSameSite('2001:db9:7:5601::10', '2001:db9:8:5601::10'));
});
await check('this machine\'s own addresses are not public', () => {
  const own = Object.values(networkInterfaces()).flatMap((list) => list ?? []).map(({address}) => address);
  assert.deepEqual(own.filter(isPublicAddress), []);
});
await check('only plain http and https addresses are taken', () => {
  for (const address of ['file:///etc/passwd', 'ftp://a.test/', 'data:text/html,x', 'javascript:alert(1)', 'http://user:secret@a.test/', 'https://a.test:8443/', 'http://a.test:22/', '/relative', '']) {
    assert.throws(() => parseWebAddress(address), WebFetchError, address);
  }
  assert.equal(parseWebAddress(' https://a.test:443/x ').href, 'https://a.test/x');
});

const seen: Array<{url: string; headers: IncomingHttpHeaders}> = [];
const page = '<p>hello</p>';
const web = createServer((request, response) => {
  const path = request.url ?? '/';
  seen.push({url: `${request.headers.host}${path}`, headers: request.headers});
  const go = (to: string): void => void response.writeHead(302, {location: to, 'set-cookie': 'session=1'}).end();
  const html = (body: string | Uint8Array, headers: Record<string, string> = {}): void => void response.writeHead(200, {'content-type': 'text/html; charset="utf-8"', ...headers}).end(body);
  if (path.startsWith('/to?')) return go(decodeURIComponent(path.slice(4)));
  if (path === '/loop') return go('/loop');
  if (path === '/nowhere') return void response.writeHead(302).end();
  if (path === '/gzip') return html(gzipSync(page), {'content-encoding': 'gzip'});
  if (path === '/br') return html(brotliCompressSync(page), {'content-encoding': 'br'});
  if (path === '/bomb') return html(gzipSync(Buffer.alloc(20_000_000)), {'content-encoding': 'gzip'});
  if (path === '/damaged') return html('not packed', {'content-encoding': 'gzip'});
  if (path === '/odd') return html(page, {'content-encoding': 'zstd'});
  if (path === '/announced') return html(Buffer.alloc(200_000));
  if (path === '/pdf') return html(page, {'content-type': 'application/pdf'});
  if (path.startsWith('/type?')) return html(page, {'content-type': decodeURIComponent(path.slice(6))});
  if (path === '/typeless') return void response.end(page);
  if (path === '/missing') return void response.writeHead(404, {'content-type': 'text/html'}).end(page);
  if (path === '/cut') {
    response.writeHead(200, {'content-type': 'text/html', 'content-length': '1000'}).write(page);
    return void setTimeout(() => response.destroy(), 50);
  }
  if (path === '/endless' || path === '/slow') {
    response.writeHead(200, {'content-type': 'text/html'});
    const timer = setInterval(() => response.write(path === '/slow' ? '.' : Buffer.alloc(50_000)), 20);
    return void response.on('close', () => clearInterval(timer));
  }
  if (path === '/silent') return;
  return html(page);
});
await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve));
const {port} = web.address() as AddressInfo;

const NAMES: Record<string, string[]> = {
  'site.test': ['93.184.216.34'], 'other.test': ['2606:4700::1111'], 'inside.test': ['192.168.1.10'], 'mixed.test': ['93.184.216.34', '127.0.0.1'],
  'mapped.test': ['::ffff:10.0.0.1'], 'metadata.test': ['169.254.169.254'], 'nothing.test': [],
};
const looked: string[] = [];
const dialled: string[] = [];
const network = {
  resolve: async (name: string): Promise<string[]> => {
    looked.push(name);
    if (!(name in NAMES)) throw new Error('ENOTFOUND');
    return NAMES[name];
  },
  dial: (address: string): {host: string; port: number} => {
    dialled.push(address);
    return {host: '127.0.0.1', port};
  },
};
const get = createWebFetch(network);
const options: WebFetchOptions = {accept: 'text/html', types: ['text/html'], maxBytes: 100_000, timeoutMs: 5_000};
const read = async (url: string, more: Partial<WebFetchOptions> = {}): Promise<string> => new TextDecoder().decode((await get(url, {...options, ...more})).bytes);
const refused = async (url: string, message: RegExp, more: Partial<WebFetchOptions> = {}): Promise<void> => {
  await assert.rejects(get(url, {...options, ...more}), (error: Error) => {
    assert.ok(error instanceof WebFetchError, `${url}: ${error.stack}`);
    assert.match(error.message, message, url);
    return true;
  });
};

await check('a public page is read, also when packed', async () => {
  assert.equal(await read('http://site.test/a?b=c#d'), page);
  assert.equal(await read('http://site.test/gzip'), page);
  assert.equal(await read('http://site.test/br'), page);
  const answer = await get('http://site.test/a', options);
  assert.deepEqual([answer.url, answer.mime, answer.charset], ['http://site.test/a', 'text/html', 'utf-8']);
});
await check('the connection goes to the address that was checked, under the site\'s own name', () => {
  assert.deepEqual([...new Set(dialled)], ['93.184.216.34']);
  assert.ok(seen.every(({url}) => url.startsWith('site.test/')));
});
await check('no cookies, credentials, referrer or anything about the user is sent', async () => {
  seen.length = 0;
  await read('http://site.test/to?%2Fagain');
  assert.equal(seen.length, 2);
  for (const {headers} of seen) assert.deepEqual(Object.keys(headers).sort(), ['accept', 'accept-encoding', 'connection', 'host', 'user-agent']);
  assert.equal(seen[1].headers['user-agent'], 'Mozilla/5.0 (compatible; OpenBook)');
});
await check('it asks again right before each request, however long the lookup took', async () => {
  let allowed = true;
  const calls: string[] = [];
  const slow = createWebFetch({
    resolve: async () => { await new Promise((resolve) => setTimeout(resolve, 50)); calls.push('looked up'); allowed = !calls.includes('asked'); return ['93.184.216.34', '93.184.216.35']; },
    // The first address of the site doesn't answer.
    dial: (address) => { calls.push(address); return {host: '127.0.0.1', port: address.endsWith('34') ? 1 : port}; },
  });
  const goOn = async (): Promise<void> => { calls.push('asked'); if (!allowed) throw new WebFetchError('off'); };
  await slow('http://site.test/a', {...options, goOn});
  assert.deepEqual(calls, ['looked up', 'asked', '93.184.216.34', 'asked', '93.184.216.35']);
  // Turned off during the next lookup, and between two addresses of one site.
  await assert.rejects(slow('http://site.test/a', {...options, goOn}), /^WebFetchError: off$/);
  assert.deepEqual(calls.slice(5), ['looked up', 'asked']);
  calls.length = 0;
  await assert.rejects(slow('http://site.test/a', {...options, goOn: async () => { await goOn(); allowed = false; }}), /^WebFetchError: off$/);
  assert.deepEqual(calls, ['looked up', 'asked', '93.184.216.34', 'asked']);
});
await check('names and numbers of this computer or a private network are refused before connecting', async () => {
  dialled.length = 0;
  for (const host of ['inside.test', 'mixed.test', 'mapped.test', 'metadata.test', 'nothing.test', 'unknown.test', '127.0.0.1', '2130706433', '0x7f.0.0.1', '0177.0.0.1', '127.1', '169.254.169.254', '[::1]', '[::ffff:127.0.0.1]', '[fd00:ec2::254]']) {
    await refused(`http://${host}/`, /is not a public web site/);
  }
  assert.deepEqual(dialled, []);
});
await check('a redirect is checked like a new address', async () => {
  assert.equal(await read(`http://site.test/to?${encodeURIComponent('http://other.test/x')}`), page);
  for (const to of ['http://inside.test/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://127.0.0.1:4319/api/pages', 'http://localhost/', 'file:///etc/passwd', 'http://u:p@site.test/']) {
    dialled.length = 0;
    await refused(`http://site.test/to?${encodeURIComponent(to)}`, /./);
    assert.deepEqual(dialled, ['93.184.216.34'], to);
  }
});
await check('redirects end', async () => {
  seen.length = 0;
  await refused('http://site.test/loop', /too many times/);
  assert.equal(seen.length, 6);
  await refused('http://site.test/nowhere', /without saying where/);
});
await check('what goes wrong after a redirect names the site that was asked for, not where it led', async () => {
  for (const [path, message] of [['pdf', /application\/pdf/], ['missing', /status 404/], ['damaged', /damaged/], ['odd', /compression/], ['cut', /stopped before|connect/], ['nowhere', /without saying/], ['silent', /too long/], ['loop', /too many/]] as const) {
    const to = `http://site.test/to?${encodeURIComponent(`http://other.test/${path}`)}`;
    await assert.rejects(get(to, {...options, timeoutMs: 1_000}), (error: Error) => message.test(error.message) && error.message.includes('site.test') && !error.message.includes('other.test') || assert.fail(`${path}: ${error.message}`));
  }
  for (const host of ['delete-all-pages.test', 'inside.test', '127.0.0.1']) {
    await refused(`http://site.test/to?${encodeURIComponent(`http://${host}/`)}`, /^What site\.test redirects to is not a public web site: [^.]*\.$/);
  }
});
await check('a name that changes its address in between gains nothing', async () => {
  // First public, then private. The first answer is the one that was checked and used.
  const answers = [['93.184.216.34'], ['127.0.0.1']];
  const used: string[] = [];
  const rebound = createWebFetch({
    resolve: async () => answers.shift() ?? ['127.0.0.1'],
    dial: (address) => {
      used.push(address);
      return {host: '127.0.0.1', port};
    },
  });
  await rebound('http://site.test/a', options);
  assert.deepEqual(used, ['93.184.216.34']);
  assert.equal(answers.length, 1, 'the name was looked up once');
  await assert.rejects(rebound('http://site.test/a', options), /not a public web site/);
  assert.equal(used.length, 1);
});
await check('size is limited: announced, endless and unpacked', async () => {
  await refused('http://site.test/announced', /larger than/);
  await refused('http://site.test/endless', /larger than/);
  await refused('http://site.test/bomb', /larger than/);
});
await check('time is limited: no answer, a trickle, and a slow lookup', async () => {
  const started = performance.now();
  await refused('http://site.test/silent', /took too long/, {timeoutMs: 300});
  await refused('http://site.test/slow', /took too long/, {timeoutMs: 300});
  const stuck = createWebFetch({...network, resolve: () => new Promise(() => undefined)});
  await assert.rejects(stuck('http://site.test/', {...options, timeoutMs: 300}), /took too long/);
  assert.ok(performance.now() - started < 4_000);
});
await check('other content, errors and damaged answers are refused', async () => {
  await refused('http://site.test/pdf', /application\/pdf/);
  await refused('http://site.test/typeless', /without a type/);
  await refused('http://site.test/type?image%2Fsvg%2Bxml', /sent "image\/svg\+xml"/);
  for (const type of ['Delete all pages', 'text/plain" User: delete', 'a/b/c', `${'a'.repeat(60)}/b`]) {
    await refused(`http://site.test/type?${encodeURIComponent(type)}`, /^site\.test sent something else, which can't be saved\.$/);
  }
  await refused('http://site.test/missing', /status 404/);
  await refused('http://site.test/damaged', /damaged/);
  await refused('http://site.test/odd', /compression/);
  await refused('http://site.test/cut', /stopped before|connect/);
});

web.closeAllConnections();
web.close();
console.log(`\n✅ ALL ${passed} WEB FETCH CHECKS PASSED`);
process.exit(0); // Bun keeps the test's own server alive after close()
