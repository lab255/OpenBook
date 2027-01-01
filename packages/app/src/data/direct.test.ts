import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {directAddress, setGuestName, setIdentityToken} from '@book.dev/sdk';
import {createDirectClient, liveSource} from './direct';

interface Asked {
  command: string;
  args: {library: string; path: string; headers: [string, string][]; body: string | null; channel: {onmessage: (message: unknown) => void}};
}
const h = vi.hoisted(() => ({asked: [] as unknown[]}));
vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {},
  invoke: (command: string, args: unknown) => {
    h.asked.push({command, args});
    return Promise.resolve();
  },
}));
const asked = h.asked as Asked[];
const SERVER = directAddress('7');

beforeEach(() => void (asked.length = 0));
afterEach(() => {
  setIdentityToken(null);
  setGuestName(null);
  vi.useRealTimers();
});

it('asks the host for a path of that library, and tells it nobody’s name or sign-in', async () => {
  setIdentityToken('mine');
  setGuestName('Mira');
  const client = createDirectClient(SERVER);
  const info = client.getInstanceInfo();
  await vi.waitFor(() => expect(asked).toHaveLength(1));
  const {command, args} = asked[0];
  expect([command, args.library, args.path, args.body]).toEqual(['direct_request', '7', '/api/instance', null]);
  expect(args.headers.map(([name]) => name)).toEqual(['x-openbook-client']);
  args.channel.onmessage({kind: 'head', status: 200, headers: [['content-type', 'application/json']]});
  args.channel.onmessage({kind: 'chunk', data: btoa('{"name":"Recipes"}')});
  args.channel.onmessage({kind: 'end'});
  expect(await info).toMatchObject({name: 'Recipes'});
  expect(client.connectionBaseUrl).toBe(SERVER);
});

it('says so when the other computer can’t be reached', async () => {
  const info = createDirectClient(SERVER).getInstanceInfo();
  await vi.waitFor(() => expect(asked).toHaveLength(1));
  asked[0].args.channel.onmessage({kind: 'error', message: 'direct-unreachable'});
  await expect(info).rejects.toThrow('direct-unreachable');
});

const stream = (...parts: string[]) => new ReadableStream<Uint8Array>({
  start: (to) => {
    for (const part of parts) to.enqueue(new TextEncoder().encode(part));
    to.close();
  },
});

it('follows the live feed, comes back after it broke off, and stops when closed', async () => {
  vi.useFakeTimers();
  const answers = [
    () => new Response(stream('event: li', 'st\r\ndata: {"a":1}\r\n\r\n: still here\n\nevent: page\nda', 'ta: 2\n\n')),
    () => { throw new Error('direct-unreachable'); },
    () => new Response(null, {status: 503}),
    () => new Response(new ReadableStream()),
  ];
  const ask = vi.fn(async () => answers.shift()!());
  const source = liveSource(ask, 'x');
  const heard: string[] = [];
  for (const type of ['open', 'error', 'list', 'page']) source.addEventListener(type, ({data}) => void heard.push(data ? `${type} ${data}` : type));
  await vi.advanceTimersByTimeAsync(0);
  expect(heard).toEqual(['open', 'list {"a":1}', 'page 2', 'error']);
  await vi.advanceTimersByTimeAsync(1_000); // unreachable
  await vi.advanceTimersByTimeAsync(2_000); // in trouble
  await vi.advanceTimersByTimeAsync(4_000);
  expect(heard.slice(4)).toEqual(['error', 'error', 'open']);
  source.close();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ask).toHaveBeenCalledTimes(4);
});

it('doesn’t ask again once the other computer said no', async () => {
  vi.useFakeTimers();
  const ask = vi.fn(async () => new Response('{"code":"device-removed"}', {status: 403}));
  const source = liveSource(ask, 'x');
  const failed = vi.fn();
  source.addEventListener('error', failed);
  await vi.advanceTimersByTimeAsync(120_000);
  expect([ask.mock.calls.length, failed.mock.calls.length]).toEqual([1, 1]);
});
