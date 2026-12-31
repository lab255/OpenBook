import {afterEach, beforeEach, expect, it} from 'vitest';
import {HttpDataClient} from '@book.dev/sdk';
import {createApp} from './app';
import {PgliteDb} from './db';
import {PageHub} from './hub';
import {guestGate} from './principal';
import {PageStore} from './store';

let db: PgliteDb;
let store: PageStore;
beforeEach(async () => {
  db = await PgliteDb.create('memory://');
  store = new PageStore(db);
  await store.migrate();
});
afterEach(() => db.close());

it('a server that wants an access token says so differently from one that wants a sign-in', async () => {
  // The app goes by these words when it says what somebody has to do.
  const app = createApp(store, undefined, new PageHub(), {accessToken: 'the-key'});
  const ask = (key?: string) => {
    const client = new HttpDataClient('http://books.example', key, {fetchImpl: async (input, init) => app.fetch(new Request(input, init))});
    return client.getInstanceInfo().finally(() => client.dispose());
  };
  await expect(ask()).rejects.toThrow(/\(401\b[^)]*\): unauthorized$/);
  await expect(ask('another')).rejects.toThrow(/\(401\b[^)]*\): unauthorized$/);
  await expect(ask('the-key')).resolves.toHaveProperty('you');
  expect(guestGate({kind: 'guest'} as never, 'off', 'GET')).toMatchObject({status: 401, error: expect.not.stringMatching(/^unauthorized$/)});
});
