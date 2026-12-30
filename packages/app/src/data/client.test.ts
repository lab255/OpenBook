import {afterEach, expect, it, vi} from 'vitest';
import {getIdentityServer, setIdentityToken, setServerUrlOverride} from '@book.dev/sdk';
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
