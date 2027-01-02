import {createServer, type IncomingMessage, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {HttpDataClient} from '@book.dev/sdk';
import {AnthropicEngine, MlxEngine, OpenAiCompatEngine} from './ai/providers';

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
    const why = {message: 'This server redirects; use its final address.', cause: {cause: {message: 'unexpected redirect'}}};
    await expect(client.listPages()).rejects.toMatchObject(why);
    await expect(client.savePage({name: 'Trip', data: {} as never})).rejects.toMatchObject(why);
    await expect(client.agentChat([{role: 'user', content: 'Hello'}], () => undefined)).rejects.toMatchObject(why);
    client.dispose();
    expect(elsewhere).toEqual([]);
  });

  it('and another failure keeps its own words', async () => {
    const client = new HttpDataClient('http://127.0.0.1:1', 'the-key');
    await expect(client.listPages()).rejects.toMatchObject({message: 'fetch failed'});
    client.dispose();
  });

  it('while one with neither goes on as before', async () => {
    const client = new HttpDataClient(library);
    await expect(client.listPages()).resolves.toEqual([]);
    client.dispose();
    expect(elsewhere).toHaveLength(1);
  });
});

describe('a model request goes to the address in the settings and no other', () => {
  const why = 'The AI service sends requests on to another address. Enter that address in Settings → AI.';
  const ask = {maxTokens: 1, onToken: () => undefined};
  it.each([
    ['openai', () => new OpenAiCompatEngine(library, 'm')],
    ['claude', () => new AnthropicEngine('the-key', 'm', library)],
    ['mlx', () => new MlxEngine(library, 'm', true)],
  ])('so %s says that the service redirects', async (_name, engine) => {
    await expect(engine().ensureReady()).rejects.toThrow(why);
    await expect(engine().generate('Hello', ask)).rejects.toThrow(why);
    expect(elsewhere).toEqual([]);
  });

  it('nor do meanings or recordings go elsewhere', async () => {
    const engine = new OpenAiCompatEngine(library, 'm');
    await expect(engine.embed(['Hello'])).rejects.toThrow(why);
    await expect(engine.transcribe(new Uint8Array([1]), {mime: 'audio/webm'})).rejects.toThrow(why);
    expect(await engine.supportsTools()).toBe(false);
    expect(elsewhere).toEqual([]);
  });
});
