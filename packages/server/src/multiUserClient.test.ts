import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {
  guestNameFrom,
  HttpDataClient,
  mintIdentityKeypair,
  signIdentity,
  type IdentityCredential,
  type IdentityKeypair,
} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {PageHub} from './hub';
import {createApp} from './app';
import {IdentityService} from './instanceConfig';

const ISS = 'https://account.book.pub';
let store: PageStore;
let dir: string;
let seq = 0;
let kp: IdentityKeypair;

const snapshot = () => ({editorjs: {blocks: []}, values: [], names: []});

beforeEach(async () => {
  seq += 1;
  dir = join(tmpdir(), `ob-muc-test-${process.pid}-${seq}`);
  rmSync(dir, {recursive: true, force: true});
  store = new PageStore(await PgliteDb.create(dir));
  await store.migrate();
  kp = await mintIdentityKeypair('k1');
  await store.updateInstanceConfig({trustedIssuers: [{issuer: ISS, jwks: {keys: [kp.publicJwk]}}]});
});

afterEach(async () => {
  await store.close();
  rmSync(dir, {recursive: true, force: true});
});

/** An HttpDataClient whose transport is the in-process Hono app, with a settable identity. */
function clientWithIdentity(getId: () => IdentityCredential | undefined) {
  const app = createApp(store, undefined, new PageHub(), {identity: new IdentityService(store)});
  const captured: Array<{path: string; headers: Record<string, string>}> = [];
  const fetchImpl = (input: string, init?: RequestInit): Promise<Response> => {
    captured.push({path: input, headers: {...((init?.headers as Record<string, string>) ?? {})}});
    return Promise.resolve(app.request(input, init));
  };
  return {client: new HttpDataClient('', undefined, {fetchImpl, getIdentity: getId}), captured};
}

describe('HttpDataClient identity transport', () => {
  it('sends X-OpenBook-Identity and attributes the write to the verified user', async () => {
    const jws = await signIdentity(
      kp.privateKey,
      {iss: ISS, sub: 'erin', name: 'Erin', exp: Math.floor(Date.now() / 1000) + 3600, jti: 'j-erin'},
      'k1',
    );
    const {client, captured} = clientWithIdentity(() => ({jws}));
    const page = await client.savePage({name: `mu-client-${seq}`, data: snapshot()});

    // The header was attached to the request.
    const post = captured.find((c) => c.path === '/api/pages');
    expect(post?.headers['X-OpenBook-Identity']).toBe(jws);

    // And the server attributed the change to the verified user.
    await new Promise((r) => setTimeout(r, 25));
    const edits = await store.listEdits(page.id);
    expect(edits[0]).toMatchObject({verifiedVia: 'jws', authorSubject: `${ISS}#erin`, authorName: 'Erin'});
  });

  it.each([
    ['José Müßig', 'José Müßig'], ['エリオット 🌱', undefined], ['Łukasz', undefined], ['الياس', undefined],
    ['UTF-8\'\'%41', undefined], ['100%', '100%'], ['two\nlines', undefined, 'two\uFFFDlines'], ['half \uD83C', undefined, 'half \uFFFD'],
  ])('sends the name %j in a header, whatever its letters', async (guestName, sent, seen = guestName) => {
    const {client, captured} = clientWithIdentity(() => ({guestName}));
    const page = await client.savePage({name: `mu-guest-${seq}`, data: snapshot()});
    const header = captured[0].headers['X-OpenBook-Guest-Name'];
    // Names that already arrived stay as they were, for older servers.
    if (sent) expect(header).toBe(sent);
    expect(new Headers({name: header}).get('name')).toBe(header);
    expect((await store.listEdits(page.id))[0].visitor?.replace('\n', '\uFFFD')).toBe(seen);
  });

  it('reads a header that is encoded wrongly as it is', () => {
    expect(guestNameFrom('UTF-8\'\'%E3%82')).toBe('UTF-8\'\'%E3%82');
  });

  it('writes under a name with a character that no database stores', async () => {
    const {client} = clientWithIdentity(() => ({guestName: 'A\u0000da ł'}));
    const page = await client.savePage({name: `mu-guest-${seq}`, data: snapshot()});
    const made = await client.createComment({pageId: page.id, authorName: '', blockId: 'b', body: [{t: 'hello'}]});
    expect(made.visitor).toBe('A\uFFFDda ł');
  });

  it('sends X-OpenBook-Guest-Name and attributes the write to a named guest', async () => {
    const {client, captured} = clientWithIdentity(() => ({guestName: 'Frank'}));
    const page = await client.savePage({name: `mu-guest-${seq}`, data: snapshot()});
    const post = captured.find((c) => c.path === '/api/pages');
    expect(post?.headers['X-OpenBook-Guest-Name']).toBe('Frank');
    await new Promise((r) => setTimeout(r, 25));
    const edits = await store.listEdits(page.id);
    expect(edits[0]).toMatchObject({verifiedVia: 'guest', authorName: 'Frank (visitor)', visitor: 'Frank'});
  });

  it('reads instance policy and lets the claimed owner update it over the client', async () => {
    const jws = await signIdentity(
      kp.privateKey,
      {iss: ISS, sub: 'gwen', name: 'Gwen', exp: Math.floor(Date.now() / 1000) + 3600},
      'k1',
    );
    await store.claimOwnership(`${ISS}#gwen`);
    const {client} = clientWithIdentity(() => ({jws}));
    const info = await client.getInstanceInfo();
    expect(info.you).toMatchObject({kind: 'user', subject: `${ISS}#gwen`});
    const updated = await client.setInstancePolicy({guestAccess: 'read'});
    expect(updated.guestAccess).toBe('read');
  });
});
