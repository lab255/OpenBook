import {createServer, type IncomingMessage, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {HttpDataClient} from '@book.dev/sdk';

/** Real servers and the real `fetch`: whether a redirect is followed is up to that. */
let servers: Server[] = [];
let elsewhere: IncomingMessage[] = [];
let library = '';

const listen = async (answer: Parameters<typeof createServer>[1]): Promise<string> => {
  const server = createServer(answer);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

beforeEach(async () => {
  elsewhere = [];
  const other = await listen((req, res) => {
    elsewhere.push(req);
    res.setHeader('content-type', 'application/json').end('[]');
  });
  library = await listen((req, res) => res.writeHead(307, {location: `${other}${req.url}`}).end());
});
afterEach(async () => {
  await Promise.all(servers.map((server) => new Promise((done) => { server.closeAllConnections(); server.close(done); })));
  servers = [];
});

describe('a key and a sign-in stay with the server they are for', () => {
  it.each([
    ['a key', 'the-key', {}],
    ['a sign-in', undefined, {getIdentity: () => ({jws: 'a.b.c'})}],
  ])('so a request with %s doesn’t follow a redirect', async (_what, key, options) => {
    const client = new HttpDataClient(library, key, options);
    await expect(client.listPages()).rejects.toThrow();
    await expect(client.savePage({name: 'Trip', data: {} as never})).rejects.toThrow();
    await expect(client.agentChat([{role: 'user', content: 'Hello'}], () => undefined)).rejects.toThrow();
    client.dispose();
    expect(elsewhere).toEqual([]);
  });

  it('while one with neither goes on as before', async () => {
    const client = new HttpDataClient(library);
    await expect(client.listPages()).resolves.toEqual([]);
    client.dispose();
    expect(elsewhere).toHaveLength(1);
  });
});
