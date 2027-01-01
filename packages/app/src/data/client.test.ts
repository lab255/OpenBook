import {afterEach, expect, it, vi} from 'vitest';
import {directAddress, getIdentityServer, isLocalLibrary, setIdentityToken, setServerToken, setServerUrlOverride} from '@book.dev/sdk';
import {createDesktopClient, DEV_SERVER_URL} from './client';

const h = vi.hoisted(() => {
  const sent: Array<{to: string; identity: string | null}> = [];
  return {
    sent,
    info: (): Promise<unknown> => Promise.resolve({managed: true}),
    answer: (to: string) => async (_input: unknown, init?: RequestInit) => {
      sent.push({to, identity: new Headers(init?.headers).get('X-OpenBook-Identity')});
      return new Response('{}');
    },
  };
});
vi.mock('@tauri-apps/api/core', () => ({invoke: () => h.info()}));
vi.mock('./ipc', () => ({tauriFetch: h.answer('here'), createTauriLiveSource: vi.fn()}));

afterEach(() => {
  setIdentityToken(null);
  setServerUrlOverride(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('gives each library its own identity, from the moment the window goes to it', async () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  vi.stubGlobal('fetch', h.answer('other'));
  const here = await createDesktopClient();
  setIdentityToken('for here');
  await here.getInstanceInfo();

  setServerUrlOverride('https://books.example');
  const other = await createDesktopClient();
  await other.getInstanceInfo();
  setIdentityToken('for the other');
  await other.getInstanceInfo();
  await here.getInstanceInfo(); // a late request of the library before

  // Back again. What is learned while the app looks for its own library is for that one.
  let go: (info: unknown) => void = () => undefined;
  h.info = () => new Promise((done) => { go = done; });
  setServerUrlOverride(null);
  const building = createDesktopClient();
  setIdentityToken('for here again');
  go({managed: true});
  await (await building).getInstanceInfo();
  await other.getInstanceInfo();
  expect(h.sent).toEqual([
    {to: 'here', identity: 'for here'},
    {to: 'other', identity: null},
    {to: 'other', identity: 'for the other'},
    {to: 'here', identity: null},
    {to: 'here', identity: 'for here again'},
    {to: 'other', identity: null},
  ]);
});

it.each([[true, '', null], [false, DEV_SERVER_URL, DEV_SERVER_URL]])('takes the library at the development address for its own only in development (%s)', async (dev, connectionBaseUrl, server) => {
  vi.stubEnv('DEV', dev);
  h.info = () => Promise.reject(new Error('not on the desktop'));
  expect((await createDesktopClient()).connectionBaseUrl).toBe(connectionBaseUrl);
  expect(getIdentityServer()).toBe(server);
});

it('takes only the library its own server manages for the one on this computer', async () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  vi.stubEnv('DEV', false);
  h.info = () => Promise.resolve({managed: true});
  expect(isLocalLibrary(await createDesktopClient())).toBe(true);

  // Any address that was given, on this computer too, and after a restart as well.
  for (const address of ['https://books.example', 'http://127.0.0.1:4319', 'http://localhost:4400']) {
    setServerUrlOverride(address);
    expect(isLocalLibrary(await createDesktopClient())).toBe(false);
  }
  setServerUrlOverride(null);
  expect(isLocalLibrary(await createDesktopClient())).toBe(true);

  // Its own server can't be asked, or isn't managed by the app.
  h.info = () => Promise.reject(new Error('no answer'));
  expect(isLocalLibrary(await createDesktopClient())).toBe(false);
  h.info = () => Promise.resolve({managed: false});
  expect(isLocalLibrary(await createDesktopClient())).toBe(false);
});

it('gives each library only its own access key, in requests and in the live stream', async () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  const keys: Array<[string, string | null]> = [];
  vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
    keys.push([new URL(String(input)).origin, new Headers(init?.headers).get('Authorization')]);
    return new Response('{}');
  });
  vi.stubGlobal('EventSource', class {
    constructor(url: string) { keys.push([new URL(url).origin, new URL(url).searchParams.get('token')]); }
    addEventListener() { /* nothing is sent */ }
    close() { /* nor open */ }
  });
  const open = async (server: string): Promise<void> => {
    setServerUrlOverride(server);
    const client = await createDesktopClient();
    await client.getInstanceInfo();
    client.subscribePages(() => undefined)();
  };
  setServerToken('https://one.example', 'key of one');
  await open('https://one.example');
  await open('https://two.example');
  await open('http://one.example');
  expect(keys).toEqual([
    ['https://one.example', 'Bearer key of one'], ['https://one.example', 'key of one'],
    ['https://two.example', null], ['https://two.example', null],
    ['http://one.example', null], ['http://one.example', null],
  ]);
});

it('has no way to another computer in a build without the door, and sends it no sign-in', async () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  vi.stubGlobal('fetch', h.answer('nowhere'));
  h.sent.length = 0;
  setServerUrlOverride(directAddress('7'));
  const client = await createDesktopClient();
  expect(getIdentityServer()).toBe(directAddress('7')); // the identity of the library before isn't in use
  setIdentityToken('mine');
  setServerToken(directAddress('7'), 'key');
  await client.getInstanceInfo();
  expect(h.sent).toEqual([{to: 'nowhere', identity: null}]);
  expect([...store.keys()]).toEqual(['openbook.serverUrl']);
  expect(isLocalLibrary(client)).toBe(false);
});
