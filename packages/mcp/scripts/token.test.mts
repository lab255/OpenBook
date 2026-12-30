/**
 * The connector's token (`OPENBOOK_TOKEN`): it works, it reaches only the library that
 * issued it, and it is never printed. Every connector here talks through a recording
 * front, which can also stand in for another program that has taken over the port.
 *
 * Run: pnpm --filter @book.dev/mcp test:token
 */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {createServer, request, type IncomingMessage, type ServerResponse} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {HttpDataClient, NETWORK_VIEW_CODE} from '@book.dev/sdk';
import {startServer} from '@book.dev/server';
import {localOwnerTestClient, TEST_LOCAL_OWNER_SECRET} from './localOwnerTestClient.mts';

const PROOF = '/api/agent-proof';
let passed = 0;
function check(label: string, cond: boolean): void {
  assert.ok(cond, `FAILED: ${label}`);
  passed += 1;
  console.log(`  ✓ ${label}`);
}

type Mode = (req: IncomingMessage, res: ServerResponse) => boolean;
const json = (res: ServerResponse, status: number, body: unknown): true => {
  res.writeHead(status, {'Content-Type': 'application/json'}).end(JSON.stringify(body));
  return true;
};

async function main(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'ob-mcp-token-'));
  const server = await startServer({dataDir, host: '127.0.0.1', port: 0, localOwnerSecret: TEST_LOCAL_OWNER_SECRET});
  const owner = localOwnerTestClient(server.url);
  await owner.savePage({name: 'Token note', data: {editorjs: {blocks: []}, values: [], names: []}});
  await owner.setAgentApiEnabled(true, true);
  const mint = async (name: string, scope: 'read' | 'write' = 'read', remote = false) => owner.createAgentToken({name, scope, expiresInDays: 1, remote});
  const {token} = await mint('connector');
  const {instanceId} = await new HttpDataClient(server.url).getInstanceInfo();

  // The recording front. `mode` answers a request itself (returns true) or lets it through.
  let mode: Mode = () => false;
  let seen: Array<{path: string; raw: string}> = [];
  const front = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      seen.push({path: (req.url ?? '').split('?')[0], raw: [req.url, ...req.rawHeaders, body.toString()].join('\n')});
      if (mode(req, res)) return;
      const target = new URL(server.url);
      const out = request({host: target.hostname, port: target.port, method: req.method, path: req.url, headers: {...req.headers, host: target.host}}, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      out.end(body);
    });
  });
  await new Promise<void>((resolve) => front.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(front.address() as AddressInfo).port}`;
  const leaked = () => seen.some(({raw}) => raw.includes(token));

  const env = (extra: Record<string, string>): Record<string, string> => {
    const base = {...process.env} as Record<string, string>;
    delete base.OPENBOOK_TOKEN;
    delete base.OPENBOOK_INSTANCE_ID;
    return {...base, OPENBOOK_URL: url, ...extra};
  };
  /** Start the connector where it should refuse, and collect what it printed. */
  const refused = (next: Mode, extra: Record<string, string>): Promise<{code: number | null; stderr: string}> => {
    mode = next;
    seen = [];
    return new Promise((resolve) => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'src/bin.ts'], {env: env(extra), stdio: ['ignore', 'ignore', 'pipe']});
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
      child.on('exit', (code) => resolve({code, stderr}));
    });
  };
  /** Start the connector where it should work. */
  const connected = async (next: Mode, extra: Record<string, string>) => {
    mode = next;
    seen = [];
    const transport = new StdioClientTransport({command: process.execPath, args: ['--import', 'tsx', 'src/bin.ts'], env: env(extra), stderr: 'pipe'});
    let stderr = '';
    transport.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const client = new Client({name: 'openbook-mcp-token', version: '0.0.0'});
    await client.connect(transport);
    const listPages = async () => {
      const result = await client.callTool({name: 'list_pages', arguments: {}});
      return {error: result.isError === true, text: (result.content as Array<{text?: string}>).map((part) => part.text ?? '').join('\n')};
    };
    return {client, listPages, stderr: () => stderr};
  };

  /** A server from before the proof existed: it has no such route. */
  const older: Mode = (req, res) => (req.url ?? '').startsWith(PROOF) && !!res.writeHead(404).end('404 Not Found');
  /** A server that knows the library id but not the token. */
  const impostor: Mode = (req, res) => (req.url ?? '').startsWith(PROOF)
    ? json(res, 200, {proof: 'ab'.repeat(32)})
    : json(res, 200, {instanceId, items: []});

  console.log('\nWith a token');
  {
    const run = await connected(() => false, {OPENBOOK_TOKEN: token, OPENBOOK_INSTANCE_ID: instanceId!});
    check('no request carries it before the server has proved itself', !leaked() && seen.length > 0);
    const pages = await run.listPages();
    check('tools work', !pages.error && pages.text.includes('Token note'));
    const first = seen.findIndex(({raw}) => raw.includes(`Bearer ${token}`));
    check('it travels as a bearer token, right after a proof', first > 0 && seen[first - 1].path === PROOF);
    check('the proof request itself never contains it', seen.every(({path, raw}) => path !== PROOF || !raw.includes(token)));

    mode = impostor;
    seen = [];
    const taken = await run.listPages();
    check('another program that takes the port later gets nothing', taken.error && seen.length > 0 && !leaked());
    mode = (req, res) => older(req, res) || impostor(req, res);
    seen = [];
    check('nor does one that then poses as an older server with the right library id', (await run.listPages()).error && !leaked());

    mode = (_req, res) => json(res, 503, {error: 'The library is busy'});
    const busy = await run.listPages();
    check('a passing fault gives the server\'s reason, not advice about the token', busy.error && /The library is busy.*Try again/s.test(busy.text) && !/create a token|too old/i.test(busy.text));
    mode = () => false;
    check('and the next call works', !(await run.listPages()).error);

    mode = (_req, res) => !!res.writeHead(307, {Location: 'http://127.0.0.1:9/'}).end();
    check('a redirect is named as one', /redirects to another address/.test((await run.listPages()).text));
    mode = (req) => !!req.socket.destroy();
    check('when nothing answers, a call says OpenBook can\'t be reached', /can't be reached.*Open the app/s.test((await run.listPages()).text));
    await run.client.close();
    check('it is never printed', !run.stderr().includes(token));
  }

  console.log('\nWeb addresses, which can carry text out');
  for (const scope of ['read', 'write'] as const) {
    const run = await connected(() => false, {OPENBOOK_TOKEN: (await mint(`web ${scope}`, scope)).token});
    const save = () => run.client.callTool({name: 'save_web_page', arguments: {url: 'https://openbook-test.invalid/a-secret'}});
    const requested = () => run.stderr().includes('requesting https://openbook-test.invalid/a-secret');
    if (scope === 'write') {
      mode = (req, res) => (req.url ?? '') === '/api/comments' && json(res, 503, {error: 'The library is busy'});
      check('nothing is requested while the library can\'t say', (await save()).isError === true && !requested());
      mode = (req, res) => (req.url ?? '') === '/api/comments' && json(res, 404, {error: 'not found'});
      const silent = await save();
      check('nor when it doesn\'t say what the token is for, as an older one', silent.isError === true && !requested() && /Update OpenBook.*a proxy/.test(JSON.stringify(silent.content)));
      mode = () => false;
    }
    const result = await save();
    check(`a token that may ${scope === 'read' ? 'only read gets nothing requested' : 'write gets the address requested, and it is logged'}`,
      result.isError === true && requested() === (scope === 'write'));
    if (scope === 'read') check('and is told why', /needs write access/.test(JSON.stringify(result.content)));
    await run.client.close();
  }
  {
    const run = await connected(() => false, {OPENBOOK_TOKEN: (await mint('web remote', 'write', true)).token});
    const result = await run.client.callTool({name: 'save_web_page', arguments: {url: 'https://openbook-test.invalid/a-secret'}});
    check('a token that also works over the internet gets nothing requested here either', result.isError === true && !run.stderr().includes('requesting '));
    check('and is told why, and what to do', /over the internet.*create a token without internet access.*\/api\/mcp/i.test(JSON.stringify(result.content)));
    check('the rest works for it as before', (await run.listPages()).text.includes('Token note'));
    await run.client.close();
  }

  {
    // This server lets guests write. The front makes it one that doesn't, or that asks for a token.
    const run = await connected(() => false, {});
    const save = () => run.client.callTool({name: 'save_web_page', arguments: {url: 'https://openbook-test.invalid/a-secret'}});
    for (const [status, error] of [[401, 'Create a token'], [403, 'Guests may only read']] as const) {
      mode = (req, res) => (req.url ?? '') === '/api/comments' && json(res, status, {error});
      const result = await save();
      check(`without a token nothing is requested where the server answers ${status}`, result.isError === true && !run.stderr().includes('requesting ') && /needs write access/.test(JSON.stringify(result.content)));
    }
    mode = (req, res) => (req.url ?? '') === '/api/comments' && json(res, 404, {error: 'not found'});
    const unsaid = await save();
    check('nor where it doesn\'t say that a guest may add pages', unsaid.isError === true && !run.stderr().includes('requesting ') && /Without a token.*Create a token/.test(JSON.stringify(unsaid.content)));
    mode = (req, res) => (req.url ?? '') === '/api/comments' && !!res.writeHead(307, {Location: `${server.url}/api/comments`}).end();
    check('nor where another address would answer', (await save()).isError === true && !run.stderr().includes('requesting '));
    mode = () => false;
    const result = await save();
    check('and the address is requested where a guest may write', run.stderr().includes('requesting https://openbook-test.invalid/a-secret') && /is not a public web site/.test(JSON.stringify(result.content)));
    await run.client.close();
    // The same library, under an address that isn't this computer's own.
    const away = await connected(() => false, {OPENBOOK_URL: url.replace('127.0.0.1', '0.0.0.0')});
    const far = await away.client.callTool({name: 'save_web_page', arguments: {url: 'https://openbook-test.invalid/a-secret'}});
    check('but not from a library on another computer', far.isError === true && !away.stderr().includes('requesting ') && !seen.some(({path}) => path === '/api/comments') && /on this computer/.test(JSON.stringify(far.content)));
    await away.client.close();
  }

  console.log('\nRefusals at startup');
  {
    const fake = await refused(impostor, {OPENBOOK_TOKEN: token, OPENBOOK_INSTANCE_ID: instanceId!});
    check('a server that knows the library id but not the token is refused', fake.code === 1 && /not the library that issued this token/.test(fake.stderr));
    check('and is never sent the token', !leaked() && !fake.stderr.includes(token));

    const other = await mint('revoked');
    await owner.revokeAgentToken(other.meta.id);
    const revoked = await refused(() => false, {OPENBOOK_TOKEN: other.token});
    check('a revoked token is refused with what to do next', revoked.code === 1 && /does not recognise this token.*create a token/s.test(revoked.stderr));

    const network = await refused((_req, res) => json(res, 403, {error: 'Only viewing works here. Use the web address.', code: NETWORK_VIEW_CODE}), {OPENBOOK_TOKEN: token});
    check('an address that only allows viewing says so, and not to try again', network.code === 1 && /takes no tokens at this address: Only viewing works here. Use the web address. The token was not sent/.test(network.stderr) && !/Try again/i.test(network.stderr));
    check('and is never sent the token', !leaked());

    const busy = await refused((_req, res) => json(res, 503, {error: 'The library is busy'}), {OPENBOOK_TOKEN: token});
    check('a passing fault is not blamed on the token or the version', busy.code === 1 && /The library is busy/.test(busy.stderr) && !/create a token|too old/i.test(busy.stderr));

    const wrong = await refused(() => false, {OPENBOOK_TOKEN: 'my-password'});
    check('something that is not an agent token is refused unsent and unprinted', wrong.code === 1 && seen.length === 0 && !wrong.stderr.includes('my-password'));

    const message = `Create a token\u001b[31m in Settings. ${token} ${'x'.repeat(2000)}`;
    const says: Mode = (_req, res) => json(res, 401, {error: message});
    for (const [label, extra] of [['without', {}], ['with', {OPENBOOK_TOKEN: token, OPENBOOK_INSTANCE_ID: instanceId!}]] as const) {
      const said = await refused(says, extra);
      check(`the server's own reason is printed (${label} a token)`, said.code === 1 && said.stderr.includes('Create a token') && !/cannot reach/.test(said.stderr));
      check(`cleaned and shortened (${label} a token)`, !said.stderr.includes('\u001b') && said.stderr.length < 600);
      if (label === 'with') check('and with the token taken out', said.stderr.includes('[token]') && !said.stderr.includes(token));
    }
  }

  console.log('\nServers without the proof (4.6.2 and earlier)');
  {
    for (const [label, extra] of [['without a library id', {}], ['with the right library id', {OPENBOOK_INSTANCE_ID: instanceId!}]] as const) {
      const old = await refused(older, {OPENBOOK_TOKEN: token, ...extra});
      check(`a token is not sent (${label}), and the message says to update`, old.code === 1 && /4\.6\.3 or later: update OpenBook/.test(old.stderr) && !leaked());
    }
    const wrongId = await refused(older, {OPENBOOK_INSTANCE_ID: 'another-library'});
    check('without a token the library id is still checked', wrongId.code === 1 && /identity mismatch/.test(wrongId.stderr));
    const none = await connected(older, {});
    check('no token still works as before', (await none.listPages()).text.includes('Token note'));
    mode = (req) => !!req.socket.destroy();
    check('and it too says when OpenBook can\'t be reached', /can't be reached/.test((await none.listPages()).text));
    await none.client.close();
  }

  console.log('\nA port that needs a key, as the desktop app opens it');
  await server.close();
  const keyed = await startServer({dataDir, host: '127.0.0.1', port: 0, tcpKeyRequired: true, localOwnerSecret: TEST_LOCAL_OWNER_SECRET});
  {
    const run = await connected(() => false, {OPENBOOK_URL: keyed.url, OPENBOOK_TOKEN: token});
    check('a token works, with no library id to configure', (await run.listPages()).text.includes('Token note'));
    await run.client.close();
    const none = await refused(() => false, {OPENBOOK_URL: keyed.url});
    check('without one, the connector says what to do', none.code === 1 && /needs an agent token.*OPENBOOK_TOKEN/s.test(none.stderr) && !/cannot reach/.test(none.stderr));
  }

  front.close();
  await keyed.close();
  rmSync(dataDir, {recursive: true, force: true});
  console.log(`\n✅ ALL ${passed} CHECKS PASSED — connector token.`);
}

main().then(() => process.exit(0), (err: unknown) => {
  console.error('\n❌ MCP token test failed:', err);
  process.exit(1);
});
