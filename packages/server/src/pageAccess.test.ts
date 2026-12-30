import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {API, type PageVisibility, type StoredDatabase, type StoredPage} from '@book.dev/sdk';
import {accessFixture, classes, ISS, snapshot, type AccessFixture, type PrincipalClass} from './testUtils/accessFixture';

/** What an app is told somebody may do with a page has to be what happens when they do it. */
let f: AccessFixture;
let app: ReturnType<AccessFixture['app']>;
beforeAll(async () => { f = await accessFixture(); app = f.app(); }, 60_000);
afterAll(() => f.close());

const get = (who: PrincipalClass, path: string) => app.request(path, {headers: {'X-OpenBook-Client': '1', ...f.headers[who]}});
async function told(who: PrincipalClass, id: string): Promise<boolean | null> {
  const res = await get(who, API.pageAccess(id));
  const opened = await get(who, API.page(id));
  if (res.status === 404) return expect(opened.status).toBe(404), null;
  const {edit} = (await res.json()) as {edit: boolean};
  expect(((await opened.json()) as StoredPage).access, `${who}, with the page`).toEqual({edit});
  return edit;
}
async function happens(who: PrincipalClass, id: string): Promise<boolean> {
  const res = await app.request(API.page(id), {
    method: 'PUT', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...f.headers[who]},
    body: JSON.stringify({name: who, data: snapshot}),
  });
  expect([200, 403, 404], `${who}: ${res.status}`).toContain(res.status);
  return res.status === 200;
}
const page = async (visibility: PageVisibility) => {
  const {id} = await f.page();
  await f.store.setPageVisibility(id, visibility);
  await f.store.setPageAgentEdits(id, 'direct');
  return id;
};

describe('what somebody may do with a page', () => {
  it.each(['public', 'authenticated', 'members', 'restricted', 'inherit'] as const)('is what happens when they do it: %s', async (visibility) => {
    const id = await page(visibility);
    for (const who of classes) expect(await told(who, id) ?? false, who).toBe(await happens(who, id));
  });

  it('follows the page, not the role', async () => {
    const open = await page('public');
    expect(await told('stranger', open)).toBe(false);
    expect(await told('viewer', open)).toBe(false);
    expect(await told('writer', open)).toBe(true);
    await f.store.setPageAcl(open, {subject: `${ISS}#viewer`, level: 'write'});
    expect(await told('viewer', open)).toBe(true);
  });

  it('counts for the rows of a database too, each by its own setting', async () => {
    const host = await page('public');
    const database = await f.store.createDatabase({pageId: host});
    const [one, other] = [await f.store.createRow(database.id, {name: 'a'}), await f.store.createRow(database.id, {name: 'b'})];
    await f.store.setPageAcl(one.id, {subject: `${ISS}#stranger`, level: 'write'});
    expect(await told('stranger', one.id)).toBe(true);
    expect(await told('stranger', other.id)).toBe(false);
    for (const [who, edit] of [['stranger', false], ['guest', false], ['owner', true]] as const) {
      for (const path of [API.database(database.id), API.pageDatabase(host)]) {
        expect(((await (await get(who, path)).json()) as StoredDatabase).access, `${who} ${path}`).toEqual({edit});
      }
    }
  });

  it('is nothing for an agent that may only suggest', async () => {
    const id = await page('public');
    await f.store.setPageAgentEdits(id, 'suggest');
    expect(await told('write-pat', id)).toBe(false);
    expect(await told('owner', id)).toBe(true);
  });

  it('doesn’t say that a page exists to somebody who can’t open it', async () => {
    const id = await page('restricted');
    const [hidden, missing] = await Promise.all([id, crypto.randomUUID()].map(async (one) => (await get('stranger', API.pageAccess(one)))));
    expect([hidden.status, await hidden.text()]).toEqual([missing.status, await missing.text()]);
  });

  it('can’t be changed for a page the server keeps itself', async () => {
    const id = await page('members');
    const kept = f.app({aiUsage: {isManagedPage: async (one: string) => one === id, isManaged: () => false} as never});
    const res = await kept.request(API.pageAccess(id), {headers: f.headers.owner});
    expect(await res.json()).toEqual({edit: false});
  });
});

describe('a change of access', () => {
  /** What arrives on somebody's live stream until it has been quiet for a moment. */
  async function hears(who: PrincipalClass, change: () => Promise<unknown>): Promise<string[]> {
    const res = await get(who, API.live);
    const reader = res.body!.getReader();
    let text = '';
    const reading = (async () => { for (;;) { const {done, value} = await reader.read(); if (done) return; text += new TextDecoder().decode(value); } })().catch(() => undefined);
    await new Promise((done) => setTimeout(done, 100));
    await change();
    await new Promise((done) => setTimeout(done, 400));
    await reader.cancel();
    await reading;
    return text.split('\n').filter((line) => line.startsWith('data:') && line.includes('"access"'));
  }
  const share = (id: string, level = 'write') => async () => app.request(API.pageAcl(id), {
    method: 'POST', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...f.headers.owner},
    body: JSON.stringify({invitee: `${ISS}#stranger`, level}),
  });

  it('has open apps ask again, and says nothing else', async () => {
    const id = await page('public');
    expect(await hears('stranger', share(id))).toEqual(['data: {"type":"access"}']);
    expect(await told('stranger', id)).toBe(true);
  });

  it('is told of while others keep following it', async () => {
    const id = await page('public');
    const heard = await hears('stranger', async () => {
      for (let i = 0; i < 16; i++) {
        await share(id, i % 2 ? 'read' : 'write')();
        await new Promise((done) => setTimeout(done, 40));
      }
    });
    expect(heard.length).toBeGreaterThan(2);
  });

  it('is no news for a visitor, who can’t change anything, or for an agent', async () => {
    expect(await hears('guest', share(await page('public')))).toEqual([]);
    expect(await hears('read-pat', share(await page('public')))).toEqual([]);
  });

  it('isn’t announced for a save', async () => {
    const id = await page('public');
    expect(await hears('stranger', () => happens('owner', id))).toEqual([]);
  });
});
