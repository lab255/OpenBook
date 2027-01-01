/** What is sent again, because its answer got lost, is there once. */
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, beforeAll, expect, it} from 'vitest';
import {mintIdentityKeypair, signIdentity, type IdentityKeypair} from '@book.dev/sdk';
import {createApp} from './app';
import {PgliteDb} from './db';
import {PageHub} from './hub';
import {IdentityService} from './instanceConfig';
import {IDENTITY_HEADER} from './principal';
import {PageStore} from './store';

const ISS = 'https://account.book.pub';
const dir = join(tmpdir(), `ob-sent-again-${process.pid}`);
let store: PageStore;
let key: IdentityKeypair;
let app: ReturnType<typeof createApp>;
let page: string;

beforeAll(async () => {
  rmSync(dir, {recursive: true, force: true});
  store = new PageStore(await PgliteDb.create(dir));
  await store.migrate();
  key = await mintIdentityKeypair('k1');
  await store.updateInstanceConfig({trustedIssuers: [{issuer: ISS, jwks: {keys: [key.publicJwk]}}], ownerSubject: `${ISS}#owner`});
  await store.addMember({subject: `${ISS}#editor`, role: 'viewer', status: 'active'});
  app = createApp(store, undefined, new PageHub(), {identity: new IdentityService(store)});
  page = (await store.upsertPage({name: 'Plans', data: {editorjs: {blocks: []}, values: [], names: []}})).id;
  await store.setPageVisibility(page, 'members');
});
afterAll(async () => {
  await store.close();
  rmSync(dir, {recursive: true, force: true});
});

async function send(kind: string, sub: string, body: unknown): Promise<{status: number; id?: string}> {
  const now = Math.floor(Date.now() / 1000);
  const jws = await signIdentity(key.privateKey, {iss: ISS, sub, name: sub, iat: now - 30, exp: now + 3600, jti: crypto.randomUUID()}, key.publicJwk.kid);
  const answer = await app.request(`/api/pages/${page}/${kind}`, {
    method: 'POST', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', [IDENTITY_HEADER]: jws}, body: JSON.stringify(body),
  });
  return {status: answer.status, id: ((await answer.json()) as {id?: string}).id};
}

it.each([
  ['comments', {blockId: 'b', authorName: 'Ann', body: [{t: 'Nice'}]}, {body: [{t: 'Nicer'}]}],
  ['suggestions', {authorKind: 'human', authorName: 'Ann', kind: 'edit', target: {blockId: 'b'}, before: 'old', after: 'new', payload: {note: 'x'}}, {after: 'newer'}],
])('%s', async (kind, input, change) => {
  const there = async (): Promise<number> => (kind === 'comments' ? await store.listComments(page) : await store.listSuggestions(page)).length;
  const logged = async (): Promise<number> => (await store.listEdits(page)).filter((entry) => entry.kind === `${kind.slice(0, -1)}.create`).length;
  const id = crypto.randomUUID();
  const mine = {...input, id};
  expect(await send(kind, 'owner', mine)).toEqual({status: 201, id});
  expect(await send(kind, 'owner', mine)).toEqual({status: 201, id});
  expect([await there(), await logged()]).toEqual([1, 1]);

  // From somebody else, or with another text, it is not the same one.
  expect((await send(kind, 'editor', mine)).status).toBe(409);
  expect((await send(kind, 'owner', {...mine, ...change})).status).toBe(409);
  expect(await there()).toBe(1);

  // The same words with an id of their own are meant.
  expect((await send(kind, 'owner', {...input, id: crypto.randomUUID()})).status).toBe(201);
  expect([await there(), await logged()]).toEqual([2, 2]);
});
