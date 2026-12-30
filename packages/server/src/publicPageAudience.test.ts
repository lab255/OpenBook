/**
 * What a page keeps from people who can read it only because it is open to everyone, or to
 * everyone who is signed in: its comments and suggestions, files that wait for review, and all
 * of it once it is in the trash. The rule is `hasOwnAccess` in the sdk.
 */
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {CLIENT_HEADER, guestPrincipal, localPrincipal, type AgentEditsPolicy, type PageVersionMeta, type PageVisibility, type Principal, type StoredComment, type StoredEdit, type StoredSuggestion} from '@book.dev/sdk';
import {accessFixture, ISS, snapshot, type AccessFixture} from './testUtils/accessFixture';
import {streamGates} from './access';
import {createApp} from './app';
import {awarenessUser} from './collabAwareness';
import {PgliteDb} from './db';
import {PageStore} from './store';

let f: AccessFixture;
let app: ReturnType<AccessFixture['app']>;
beforeAll(async () => {
  f = await accessFixture();
  // Guests may add comments. A claimed library still lets them write no page.
  await f.store.updateInstanceConfig({guestAccess: 'write'});
  app = f.app();
  f.headers['viewer-pat'] = (await f.mint('write', 'viewer')).headers;
});
afterAll(async () => { await f.close(); });

const PUBLIC = ['guest', 'stranger', 'dormant'];
const OWN = ['viewer', 'reader', 'writer', 'admin', 'owner', 'local', 'read-pat', 'write-pat'];
/** As the web app sends it. */
const FROM_APP = {'Content-Type': 'application/json', [CLIENT_HEADER]: '1'};
const get = (who: string, path: string) => app.request(path, {headers: f.headers[who]});
const send = (who: string, method: string, path: string, body: unknown) =>
  app.request(path, {method, headers: {...FROM_APP, ...f.headers[who]}, body: JSON.stringify(body)});
const statuses = async (path: string, who: string[]) => Object.fromEntries(await Promise.all(who.map(async (one) => [one, (await get(one, path)).status])));
const all = (who: string[], status: number) => Object.fromEntries(who.map((one) => [one, status]));
/** A page shared with `reader` and `writer` by name, and open to others by its scope. */
const page = async (scope: PageVisibility = 'public') => {
  const made = await f.page();
  await f.store.setPageVisibility(made.id, scope);
  return made.id;
};
const comment = {authorName: 'x', blockId: 'b', body: [{t: 'between us'}]};
const suggestion = {authorKind: 'human', authorName: 'x', kind: 'replace-text', target: {blockId: 'b'}, before: '', after: 'between us', payload: {applyKind: 'update_block', blockId: 'b', text: 'between us'}};
const tick = () => new Promise((resolve) => setTimeout(resolve, 25));

describe('comments and suggestions', () => {
  it.each(['public', 'authenticated'] as const)('of a page that is %s are for members and people it is shared with', async (scope) => {
    const id = await page(scope);
    const others = scope === 'public' ? PUBLIC : ['stranger', 'dormant'];
    for (const who of others) {
      expect((await send(who, 'POST', `/api/pages/${id}/comments`, comment)).status).toBe(201);
      expect((await send(who, 'POST', `/api/pages/${id}/suggestions`, suggestion)).status).toBe(201);
    }
    expect(await statuses(`/api/pages/${id}`, [...others, ...OWN])).toEqual(all([...others, ...OWN], 200));
    for (const kind of ['comments', 'suggestions']) {
      expect(await statuses(`/api/pages/${id}/${kind}`, others)).toEqual(all(others, 403));
      expect(await (await get('stranger', `/api/pages/${id}/${kind}`)).text()).not.toContain('between us');
      expect(await statuses(`/api/pages/${id}/${kind}`, OWN)).toEqual(all(OWN, 200));
      expect(await (await get('viewer', `/api/pages/${id}/${kind}`)).json()).toHaveLength(others.length);
    }
    // The history of the page doesn't tell either.
    await tick();
    for (const who of [...others, 'viewer', 'reader', 'owner']) {
      const review = async (query: string) =>
        (await (await get(who, `/api/pages/${id}/edits${query}`)).json() as Array<{kind: string}>).filter(({kind}) => /^(comment|suggestion)\./.test(kind));
      expect(await review('?review=1'), who).toHaveLength(others.includes(who) ? 0 : others.length * 2);
      // They are no edits of the page, so nobody is said to have edited it who only wrote one.
      expect(await review(''), who).toEqual([]);
    }
  });

  it('cannot be answered, by somebody who does not see them, through the id of a suggestion', async () => {
    const id = await page();
    const {id: suggestionId} = await (await send('writer', 'POST', `/api/pages/${id}/suggestions`, suggestion)).json() as {id: string};
    expect((await send('guest', 'POST', `/api/pages/${id}/comments`, {...comment, suggestionId})).status).toBe(404);
    expect((await send('reader', 'POST', `/api/pages/${id}/comments`, {...comment, suggestionId})).status).toBe(201);
    for (const method of ['PATCH', 'DELETE']) expect((await send('guest', method, `/api/suggestions/${suggestionId}`, {status: 'accepted'})).status).toBe(404);
  });

  it('cannot be deleted by id, or found that way, by somebody who does not see them', async () => {
    const id = await page();
    const {id: commentId} = await (await send('writer', 'POST', `/api/pages/${id}/comments`, comment)).json() as {id: string};
    for (const who of [...PUBLIC, 'viewer-pat']) {
      const answers = await Promise.all([commentId, randomUUID()].map((one) => send(who, 'DELETE', `/api/comments/${one}`, {})));
      expect(await Promise.all(answers.map(async (one) => [one.status, await one.json()])), who).toEqual(Array(2).fill([404, {error: 'comment not found'}]));
    }
    expect((await send('reader', 'DELETE', `/api/comments/${commentId}`, {})).status).toBe(403);
    expect((await send('writer', 'DELETE', `/api/comments/${commentId}`, {})).status).toBe(204);
  });

  it('are not for the token of a member who has no more access than the token was given', async () => {
    const id = await page();
    expect((await get('viewer-pat', `/api/pages/${id}`)).status).toBe(200);
    expect((await get('viewer-pat', `/api/pages/${id}/comments`)).status).toBe(403);
  });
});

describe('who a comment or suggestion is from', () => {
  const POSED = {authorName: 'ChatGPT', authorKind: 'ai', authorSubject: 'made-up', authorVerified: 'jws', authorIssuer: 'made-up'};
  const who: Record<string, [name: string, kind: string, via: string]> = {
    guest: ['Visitor', 'human', 'guest'], stranger: ['stranger', 'human', 'jws'], writer: ['writer', 'human', 'jws'], owner: ['owner', 'human', 'jws'],
    'write-pat': ['verification (agent)', 'ai', 'pat'],
    // The owner on their own device: the server has no name for them, but knows they are a person.
    local: ['ChatGPT', 'human', 'local'],
  };

  it('is decided by who is asking, and never by what the request says', async () => {
    const id = await page();
    for (const [one, [name, kind, via]] of Object.entries(who)) {
      const said = {...suggestion, ...POSED};
      const made = await (await send(one, 'POST', `/api/pages/${id}/suggestions`, said)).json() as StoredSuggestion;
      const told = await (await send(one, 'POST', `/api/pages/${id}/comments`, {...comment, ...POSED})).json() as StoredComment;
      // A reply, and one in the thread of a suggestion. A visitor sees no suggestion to answer.
      const reply = await (await send(one, 'POST', `/api/pages/${id}/comments`, {...comment, ...POSED, parentId: told.id, ...(name === 'Visitor' || one === 'stranger' ? {} : {suggestionId: made.id})})).json() as StoredComment;
      for (const entry of [made, told, reply]) expect([entry.authorName, entry.authorKind, entry.authorVerified], one).toEqual([name, kind, via]);
      for (const entry of [made, told, reply]) expect(JSON.stringify([entry.authorSubject, entry.authorIssuer]), one).not.toMatch(/ChatGPT|made-up/);
      // Changing it later can't change that either. A token may not settle suggestions here.
      if (['writer', 'owner', 'local'].includes(one)) {
        const later = await (await send(one, 'PATCH', `/api/suggestions/${made.id}`, {status: 'rejected', ...POSED, authorName: 'Claude'})).json() as StoredSuggestion;
        expect([later.status, later.authorName, later.authorKind], one).toEqual(['rejected', name, kind]);
      }
    }
    // As others read them, and as the page's history tells it.
    const read = await Promise.all(['suggestions', 'comments'].map(async (kind) => (await get('owner', `/api/pages/${id}/${kind}`)).json())) as Array<Array<{authorName: string; authorKind: string}>>;
    expect(read.flat().filter(({authorKind}) => authorKind === 'ai').map(({authorName}) => authorName)).toEqual(Array(3).fill('verification (agent)'));
    await tick();
    const history = (await f.store.listEdits(id)).filter(({verifiedVia}) => verifiedVia === 'guest');
    expect(history.map(({authorName, summary}) => [authorName, summary])).toEqual(Array(3).fill(['Visitor', 'Visitor']));
  });

  it('is the same for older apps that say nothing about it, and for an account without a name', async () => {
    const id = await page();
    const bare = Object.fromEntries(Object.entries(suggestion).filter(([key]) => !key.startsWith('author')));
    expect(await (await send('guest', 'POST', `/api/pages/${id}/suggestions`, bare)).json()).toMatchObject({authorName: 'Visitor', visitor: '', authorKind: 'human'});
    for (const name of ['', ' ', '\u2800', '\u200B\u00AD', 5, null, {a: 1}]) {
      f.headers.nameless = await f.identity('nameless', {name: name as never});
      const made = await send('nameless', 'POST', `/api/pages/${id}/comments`, comment);
      expect([made.status, (await made.json() as StoredComment).authorName], JSON.stringify(name)).toEqual([201, 'Someone']);
      const own = await send('local', 'POST', `/api/pages/${id}/comments`, {...comment, authorName: name});
      expect([own.status, (await own.json() as StoredComment).authorName], JSON.stringify(name)).toEqual([201, 'Local']);
    }
  });

  it('says so, right after the name, for somebody who is not signed in: also of old entries, without changing them', async () => {
    const id = await page();
    const long = `Eliot${' Lim'.repeat(100)}`;
    // As a browser sends them: what isn't Latin can't be in a header.
    for (const [given, shown, visitor] of [['Eliot', 'Eliot (visitor)', 'Eliot'], ['  ', 'Visitor', ''], ['Visitor', 'Visitor', ''], [long, /^Eliot Lim.{40,70}…[ Lim]+ \(visitor\)$/, long], ['\u00AD', 'Visitor', '']] as const) {
      f.headers.named = {'X-OpenBook-Guest-Name': given};
      for (const [kind, body] of [['suggestions', {...suggestion, ...POSED}], ['comments', {...comment, ...POSED}]] as const) {
        const made = await (await send('named', 'POST', `/api/pages/${id}/${kind}`, body)).json() as StoredSuggestion;
        expect([made.visitor, made.authorKind, made.authorVerified], given).toEqual([visitor, 'human', 'guest']);
        expect(made.authorName, given).toMatch(typeof shown === 'string' ? new RegExp(`^${shown.replace(/[()]/g, '\\$&')}$`) : shown);
      }
    }
    const unverified = {kind: 'user', subject: 'i#s', issuer: 'i', name: '\u202EtoilE', verifiedVia: 'unverified'} as const;
    expect(await f.store.createComment({...comment, pageId: id} as never, unverified)).toMatchObject({authorName: '\uFFFDtoilE (visitor)', authorKind: 'human'});

    const old = await page();
    for (const [kind, body] of [['suggestions', suggestion], ['comments', comment]] as const) {
      await send('guest', 'POST', `/api/pages/${old}/${kind}`, body);
      await f.db.query(`UPDATE ${kind} SET author_name = 'ChatGPT' ${kind === 'suggestions' ? ', author_kind = \'ai\'' : ''}`);
      expect(await (await get('owner', `/api/pages/${old}/${kind}`)).json()).toMatchObject([{authorName: 'ChatGPT (visitor)', visitor: 'ChatGPT', authorKind: 'human'}]);
      expect(await f.db.query(`SELECT author_name FROM ${kind} WHERE page_id = $1`, [old])).toEqual([{author_name: 'ChatGPT'}]);
    }
  });

  it('is the same in the history of the page and its old versions, also those from before', async () => {
    const id = await page();
    const save = (text: string, author: Principal) =>
      f.store.upsertPage({id, name: 'Page', data: {...snapshot, editorjs: {blocks: [{type: 'paragraph', data: {text}}]}}}, author, undefined as never);
    const unverified = {kind: 'user', subject: 'i#s', issuer: 'i', name: 'Eva', verifiedVia: 'unverified'} as const;
    const signedIn = {...unverified, verifiedVia: 'jws', name: 'Ada'} as const;
    const authors = [guestPrincipal('Eliot'), guestPrincipal(), unverified, signedIn];
    for (const [i, author] of authors.entries()) {
      await save(`${i}`, author);
      await f.store.logEdit({pageId: id, author, kind: 'page.save', summary: 'Page'});
      // Each has a version of its own: they are otherwise kept every few minutes.
      await f.db.query('UPDATE page_versions SET created_at = created_at - interval \'1 day\'');
    }
    const told = {'0': ['Eliot (visitor)', 'Eliot'], '1': ['Visitor', ''], '2': ['Eva (visitor)', 'Eva'], '3': ['Ada', undefined]};
    const names = (list: Array<{authorName: string | null; visitor?: string}>) => Object.fromEntries(list.reverse().map(({authorName, visitor}, i) => [`${i}`, [authorName, visitor]]));
    const versions = async () => names((await (await get('owner', `/api/pages/${id}/versions`)).json() as PageVersionMeta[]).filter(({authorSubject}) => authorSubject));
    expect(names((await (await get('owner', `/api/pages/${id}/edits`)).json() as StoredEdit[]).filter(({kind}) => kind === 'page.save'))).toEqual(told);
    expect(await versions()).toEqual(told);
    await f.db.query('UPDATE page_versions SET author_verified = NULL');
    // The subject alone still tells a guest.
    expect(await versions()).toEqual({...told, '2': ['Eva', undefined]});
    // What an old entry has as its details, for a comment, is only what the visitor said.
    await f.store.logEdit({pageId: id, author: guestPrincipal('Eliot'), kind: 'comment.create', summary: 'ChatGPT'});
    expect((await f.store.listEdits(id))[0]).toMatchObject({authorName: 'Eliot (visitor)', summary: 'Eliot (visitor)'});
  });

  it('is a visitor too for an agent whose token a visitor made, in a library that has no owner yet', async () => {
    const store = new PageStore(await PgliteDb.create('memory://'));
    try {
      await store.migrate();
      await store.updateInstanceConfig({guestAccess: 'write'});
      await store.setSetting('agentApi', {enabled: true});
      const open = createApp(store);
      const ask = async (method: string, path: string, headers: Record<string, string>, body?: unknown) => {
        const res = await open.request(path, {method, headers: {...FROM_APP, ...headers}, ...(body ? {body: JSON.stringify(body)} : {})});
        expect(res.status, `${method} ${path}`).toBeLessThan(300);
        return res.json();
      };
      const eliot = {'X-OpenBook-Guest-Name': 'Eliot'};
      const {token} = await ask('POST', '/api/agent-tokens', eliot, {name: 'ChatGPT', scope: 'write'}) as {token: string};
      const agent = {Authorization: `Bearer ${token}`};
      const {id} = await ask('POST', '/api/pages', agent, {name: 'Page', data: snapshot}) as {id: string};
      await ask('POST', `/api/pages/${id}/comments`, agent, comment);
      await ask('POST', `/api/pages/${id}/suggestions`, agent, suggestion);
      await tick();
      const marked = {authorName: 'ChatGPT (agent) (visitor)', visitor: 'ChatGPT (agent)'};
      for (const kind of ['comments', 'suggestions']) expect(await ask('GET', `/api/pages/${id}/${kind}`, eliot), kind).toMatchObject([{...marked, authorKind: 'ai'}]);
      expect(await ask('GET', `/api/pages/${id}/edits?review=1`, eliot)).toEqual(Array.from({length: 3}, () => expect.objectContaining(marked)));
      const agentNow: Principal = {kind: 'user', subject: 'guest:Eliot', issuer: '', name: 'ChatGPT (agent)', verifiedVia: 'pat'};
      await store.upsertPage({id, name: 'Page', data: {...snapshot, names: [['a', 'b']]}} as never, agentNow);
      const versions = (await store.listPageVersions(id)).filter(({authorSubject}) => authorSubject);
      expect(versions.length).toBeGreaterThan(0);
      for (const version of versions) expect(version).toMatchObject(marked);
      expect(awarenessUser(agentNow)).toMatchObject({name: marked.authorName, visitor: marked.visitor});
      // Later, in a library that has an owner: whoever made it doesn't belong.
      await store.updateInstanceConfig({ownerSubject: `${ISS}#owner`});
      await store.setPageAcl(id, {email: 'friend@example.test', level: 'read'});
      expect(await store.listComments(id)).toMatchObject([{...marked, authorMember: false}]);
      expect((await store.createSuggestion({...suggestion, pageId: id, authorKind: 'ai', authorName: 'Assistant'} as never, undefined, agentNow)).askedBy).toMatchObject({name: marked.authorName, visitor: marked.visitor});
    } finally { await store.close(); }
    // One that a person made who is signed in is just an agent.
    expect(awarenessUser({kind: 'user', subject: `${ISS}#guest:1`, issuer: ISS, name: 'Helper (agent)', verifiedVia: 'pat'})).toMatchObject({name: 'Helper (agent)'});
  });

  it('is the assistant only together with whoever asked it', async () => {
    const id = await page();
    const ask = (principal: Principal) => f.store.createSuggestion({...suggestion, pageId: id, authorKind: 'ai', authorName: 'Assistant'} as never, undefined, principal);
    const person = (sub: string, name = sub) => ({kind: 'user', subject: `${ISS}#${sub}`, issuer: ISS, name, verifiedVia: 'jws'}) as const;
    const asked: Array<[Principal, string, object]> = [
      [person('stranger', 'ChatGPT'), 'Assistant, asked by ChatGPT', {name: 'ChatGPT', via: 'jws', member: false}],
      [person('viewer'), 'Assistant, asked by viewer', {name: 'viewer', via: 'jws', member: true}],
      [person('viewer', '\u2800'), 'Assistant, asked by Someone', {name: 'Someone', via: 'jws', member: true}],
      [guestPrincipal('Eliot'), 'Assistant, asked by Eliot (visitor)', {name: 'Eliot (visitor)', visitor: 'Eliot', via: 'guest', member: false}],
      [guestPrincipal(), 'Assistant, asked by a visitor', {name: 'Visitor', visitor: '', via: 'guest', member: false}],
      [localPrincipal(), 'Assistant, asked by the owner', {name: 'Local', via: 'local', member: true}],
    ];
    for (const [principal, authorName, askedBy] of asked) {
      const {id: made} = await ask(principal);
      const all = await (await get('owner', `/api/pages/${id}/suggestions`)).json() as StoredSuggestion[];
      const entry = all.find((one) => one.id === made)!;
      expect(entry).toMatchObject({authorName, authorKind: 'ai'});
      expect(entry.askedBy).toEqual(askedBy);
    }
  });

  it('comes with whether they belong here, as things are when it is read', async () => {
    const id = await page();
    const email = 'Maya@Example.test';
    await f.store.updateInstanceConfig({emailAuthority: ISS});
    f.headers.maya = await f.identity('maya', {email});
    f.headers.other = await f.identity('other', {email: 'other@example.test'});
    for (const who of ['guest', 'stranger', 'dormant', 'viewer', 'reader', 'writer', 'admin', 'owner', 'local', 'write-pat', 'maya', 'other']) {
      await send(who, 'POST', `/api/pages/${id}/comments`, {...comment, body: [{t: who}]});
      await send(who, 'POST', `/api/pages/${id}/suggestions`, {...suggestion, after: who});
    }
    const belong = async (on = id) => {
      const [comments, suggestions] = await Promise.all([f.store.listComments(on), f.store.listSuggestions(on)]);
      const [one, two] = [Object.fromEntries(comments.map((c) => [c.body[0].t, c.authorMember])), Object.fromEntries(suggestions.map((s) => [s.after, s.authorMember]))];
      expect(two).toEqual(one);
      return one;
    };
    const now = {guest: false, stranger: false, dormant: false, viewer: true, reader: true, writer: true, admin: true, owner: true, local: true, 'write-pat': true, maya: false, other: false};
    expect(await belong()).toEqual(now);
    // Shared with an address: whoever wrote with it belongs, and nobody else. The address isn't kept.
    await f.store.setPageAcl(id, {email: email.toLowerCase(), level: 'read'});
    expect(await belong()).toEqual({...now, maya: true});
    for (const table of ['comments', 'suggestions']) expect(JSON.stringify(await f.db.query(`SELECT * FROM ${table}`))).not.toMatch(/maya@/i);
    expect(JSON.stringify(await (await get('owner', `/api/pages/${id}/comments`)).json())).not.toMatch(/email/i);
    // An entry from before that could be compared: it isn't said to be a stranger's.
    await f.db.query('UPDATE comments SET author_email_key = NULL');
    await f.db.query('UPDATE suggestions SET author_email_key = NULL');
    expect(await belong()).toEqual({...now, maya: undefined, stranger: undefined, dormant: undefined, other: undefined});
    // A new member, and one who no longer is.
    const {id: member} = await f.store.addMember({subject: `${ISS}#stranger`, email: 'work@example.test', issuer: ISS, role: 'viewer', status: 'active'});
    expect((await belong()).stranger).toBe(true);
    await f.store.removeMember(member);
    expect((await belong()).stranger).toBeUndefined();
  });

  it('counts those a page above is shared with, by account and by address', async () => {
    const [top, middle] = [await page('restricted'), await f.page()];
    const under = (await f.store.upsertPage({name: 'Under', data: snapshot, parentId: middle.id})).id;
    await f.store.movePage(middle.id, top, [middle.id]);
    await f.store.setPageVisibility(middle.id, {visibility: 'public', under: true});
    f.headers.noor = await f.identity('noor', {email: 'noor@example.test'});
    for (const who of ['stranger', 'dormant', 'noor']) await send(who, 'POST', `/api/pages/${under}/comments`, {...comment, body: [{t: who}]});
    const belong = async () => Object.fromEntries((await f.store.listComments(under)).map((c) => [c.body[0].t, c.authorMember]));
    const share = (on: string, all: boolean) => Promise.all([
      f.store.setPageAcl(on, {email: 'noor@example.test', level: 'read', under: all}), f.store.setPageAcl(on, {subject: `${ISS}#stranger`, level: 'read', under: all}),
    ]);
    // A page that is open to everyone because of the one above has no more people for that.
    expect(await belong()).toEqual({stranger: false, dormant: false, noor: false});
    expect(await statuses(`/api/pages/${under}/comments`, ['stranger', 'dormant', 'noor'])).toEqual(all(['stranger', 'dormant', 'noor'], 403));
    await share(top, false);
    expect(await belong()).toEqual({stranger: false, dormant: false, noor: false});
    await share(top, true);
    expect(await belong()).toEqual({stranger: true, dormant: false, noor: true});
    expect(await statuses(`/api/pages/${under}/comments`, ['stranger', 'dormant', 'noor'])).toEqual({stranger: 200, dormant: 403, noor: 200});
    await f.store.setPageVisibility(middle.id, {ownAccess: true});
    expect(await belong()).toEqual({stranger: false, dormant: false, noor: false});
  });

  it('comes at the price of a few queries, however many have written', async () => {
    const id = await page();
    const cost = async (authors: number) => {
      for (let i = 0; i < authors; i += 1) {
        await f.store.createComment({...comment, pageId: id} as never, {kind: 'user', subject: `${ISS}#passer-${i}`, issuer: ISS, name: 'x', verifiedVia: 'jws'});
      }
      const settings = vi.spyOn(f.store, 'getInstanceConfig');
      const all = vi.spyOn(f.db, 'query');
      try {
        expect((await f.store.listComments(id)).every(({authorMember}) => authorMember === false)).toBe(true);
        return {settings: settings.mock.calls.length, all: all.mock.calls.length};
      } finally { settings.mockRestore(); all.mockRestore(); }
    };
    const [few, more] = [await cost(2), await cost(12)];
    expect([few.settings, more.settings]).toEqual([1, 1]);
    expect(more.all - few.all).toBeLessThanOrEqual(2 * 10);
  });

  it('comes without that in a library that has no owner yet: everybody is as much a member as the next', async () => {
    const store = new PageStore(await PgliteDb.create('memory://'));
    try {
      await store.migrate();
      const {id: pageId} = await store.upsertPage({name: 'Open', data: snapshot});
      await store.createComment({...comment, pageId} as never, guestPrincipal('Eliot'));
      const [entry] = await store.listComments(pageId);
      expect(entry).toMatchObject({authorName: 'Eliot (visitor)'});
      expect(entry).not.toHaveProperty('authorMember');
    } finally { await store.close(); }
  });
});

it('no route or stream shows a comment or suggestion to those who only read the page because it is open', async () => {
  const MARK = 'zebra-only-for-members';
  const id = await page();
  const database = await f.store.createDatabase({pageId: id, name: 'Open'});
  const row = await f.store.createRow(database.id, {name: 'Row'});
  await f.store.setPageVisibility(row.id, 'public');
  await f.store.upsertPage({id, name: 'Later', data: {...snapshot, editorjs: {blocks: [{type: 'paragraph', data: {text: 'later'}}]}}});
  const [version] = await f.store.listPageVersions(id);
  const text = {...suggestion, before: MARK, after: MARK, target: {blockId: MARK}, payload: {applyKind: 'update_block', blockId: 'b', text: MARK, summary: MARK}};
  const add = async () => {
    for (const on of [id, row.id]) {
      const {id: one} = await (await send('owner', 'POST', `/api/pages/${on}/suggestions`, text)).json() as {id: string};
      expect((await send('owner', 'POST', `/api/pages/${on}/comments`, {...comment, suggestionId: one, body: [{t: MARK}]})).status).toBe(201);
    }
  };
  await add();
  await tick();
  const inventory = JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8')) as Array<{method: string; path: string}>;
  const ids: Record<string, string> = {databaseId: database.id, viewId: 'v', vid: version.id, name: 'x'};
  const paths = [...new Set(inventory.filter(({method}) => method === 'GET').flatMap(({path}) => [id, row.id].map((on) =>
    path.replace('/*', '/').replace(/:([A-Za-z]+)/g, (_, name: string) => ids[name] ?? (path.startsWith('/api/databases') ? database.id : on)))))];
  expect(paths.length).toBeGreaterThan(50);
  /** What one of them answers; for a stream, also what it sends when more is written. */
  const seen = async (who: string, path: string) => {
    const res = await get(who, path);
    if (!res.headers.get('content-type')?.includes('text/event-stream')) return res.text();
    const reader = res.body!.getReader();
    let all = '';
    const reading = (async () => { for (;;) { const {done, value} = await reader.read(); if (done) return; all += new TextDecoder().decode(value); } })();
    await add();
    await f.store.upsertPage({id, name: `Later ${path}`, data: snapshot});
    f.hub.publishPage((await f.store.getPage(id))!);
    await tick();
    await reader.cancel();
    await reading;
    return all;
  };
  for (const who of [...PUBLIC, 'viewer-pat']) {
    for (const path of paths) {
      const answer = await seen(who, path);
      expect(answer, `${who} ${path}`).not.toContain(MARK);
      expect(answer, `${who} ${path}`).not.toMatch(/(comment|suggestion)\.create/);
    }
    for (const [path, body] of [['/api/ai/search', {query: MARK}], ['/api/mcp', {}], ['/api/backups/run', {}]] as const) {
      expect(await (await send(who, 'POST', path, body)).text(), `${who} ${path}`).not.toContain(MARK);
    }
  }
  // The same look finds them where they may be seen.
  const found = await Promise.all(paths.filter((path) => !/\/(live|stream)$/.test(path)).map(async (path) => [(await seen('owner', path)).includes(MARK), path] as const));
  expect(found.filter(([yes]) => yes).map(([, path]) => path).sort()).toEqual([id, row.id].flatMap((on) => [`/api/pages/${on}/comments`, `/api/pages/${on}/suggestions`]).sort());
}, 60_000);

it('in a library that nobody has claimed they are for those who may write', async () => {
  const store = new PageStore(await PgliteDb.create('memory://'));
  await store.migrate();
  const {id} = await store.upsertPage({name: 'Open', data: snapshot});
  for (const [guestAccess, status] of [['read', 403], ['write', 200]] as const) {
    await store.updateInstanceConfig({guestAccess});
    expect((await createApp(store).request(`/api/pages/${id}/comments`)).status, guestAccess).toBe(status);
  }
  await store.close();
});

describe('a page in the trash', () => {
  it('is no longer open to its public, in any version', async () => {
    const id = await page();
    await f.store.upsertPage({id, name: 'Later', data: {...snapshot, editorjs: {blocks: [{type: 'paragraph', data: {text: 'later'}}]}}});
    const [version] = await f.store.listPageVersions(id);
    const paths = ['versions', `versions/${version.id}`, 'edits', 'agent-edits', 'visibility'].map((part) => `/api/pages/${id}/${part}`);
    for (const path of paths) expect(await statuses(path, [...PUBLIC, 'viewer']), path).toEqual(all([...PUBLIC, 'viewer'], 200));
    await f.store.deletePage(id);
    for (const path of paths) {
      expect(await statuses(path, PUBLIC), path).toEqual(all(PUBLIC, 404));
      expect(await statuses(path, ['viewer', 'reader', 'owner']), path).toEqual(all(['viewer', 'reader', 'owner'], 200));
    }
    for (const who of [...PUBLIC, 'viewer', 'reader', 'owner']) {
      const trash = await (await get(who, '/api/trash')).json() as Array<{id: string}>;
      expect(trash.some((one) => one.id === id), who).toBe(!PUBLIC.includes(who));
    }
    await f.store.restorePage(id);
    expect((await get('guest', `/api/pages/${id}/versions/${version.id}`)).status).toBe(200);
  });

  it('is still open to those a page above is shared with, whichever of them went there, and not to its public', async () => {
    const top = await page('restricted');
    const under = (await f.store.upsertPage({name: 'Under', data: snapshot, parentId: top})).id;
    await f.store.setPageVisibility(top, {visibility: 'public', under: true});
    await f.store.setPageAcl(top, {subject: `${ISS}#dormant`, level: 'read', under: true});
    const who = ['guest', 'stranger', 'dormant', 'viewer', 'owner'];
    for (const gone of [under, top]) {
      expect(await statuses(`/api/pages/${under}/visibility`, who)).toEqual(all(who, 200));
      await f.store.deletePage(gone);
      expect(await statuses(`/api/pages/${under}/visibility`, who)).toEqual({...all(who, 200), guest: 404, stranger: 404});
      await f.store.restorePage(gone);
    }
  });

  it('is said to be gone to those who could see it, and to nobody else', async () => {
    const id = await page();
    const hidden = await page('restricted');
    const {live} = streamGates(f.store, guestPrincipal());
    for (const one of [id, hidden]) await f.store.deletePage(one);
    expect(await live({type: 'deleted', id})).toEqual({type: 'deleted', id});
    expect(await live({type: 'deleted', id: hidden})).toBeNull();
    expect(await live({type: 'awareness', pageId: id, update: '', origin: 'x'} as never)).toBeNull();
  });
});

describe('a file that an agent uploads', () => {
  let n = 0;
  const upload = async (who: string, id: string, bytes = `picture ${++n}`) => {
    const res = await app.request(`/api/assets?pageId=${id}`, {method: 'POST', headers: {...f.headers[who], 'Content-Type': 'image/png'}, body: bytes});
    expect(res.status).toBe(201);
    return (await res.json() as {id: string}).id;
  };
  const withPicture = (id: string, assetId: string) => f.store.upsertPage({id, name: 'P', data: {...snapshot, editorjs: {blocks: [{id: 'i', type: 'image', data: {assetId}}]}}});

  it('waits for review where the changes of agents do, and is open once the page has it', async () => {
    const id = await page();
    await f.store.setPageAgentEdits(id, 'suggest');
    const asset = await upload('write-pat', id);
    expect(await statuses(`/api/assets/${asset}`, PUBLIC)).toEqual(all(PUBLIC, 404));
    expect(await statuses(`/api/assets/${asset}`, OWN)).toEqual(all(OWN, 200));
    await withPicture(id, asset);
    expect(await statuses(`/api/assets/${asset}`, PUBLIC)).toEqual(all(PUBLIC, 200));
    // It stays open when it moves on to another page, and when the agent uploads it again.
    await f.store.upsertPage({id, name: 'P', data: snapshot});
    expect((await get('guest', `/api/assets/${asset}`)).status).toBe(200);
  });

  it('is not held for a page that has it, and not opened by another page that has it', async () => {
    const [has, waits, other] = [await page(), await page(), await page('restricted')];
    const bytes = 'in both pages', asset = await upload('writer', other, bytes);
    await withPicture(has, asset);
    await upload('write-pat', has, bytes);
    expect((await get('guest', `/api/assets/${asset}`)).status).toBe(200);
    const pending = await upload('write-pat', waits);
    await withPicture(other, pending);
    expect((await get('guest', `/api/assets/${pending}`)).status).toBe(404);
  });

  it('is open at once on Direct, or when a person uploads it too, and a second upload does not hold it back', async () => {
    const direct = await page();
    await f.store.setPageAgentEdits(direct, 'direct');
    expect((await get('guest', `/api/assets/${await upload('write-pat', direct)}`)).status).toBe(200);
    const id = await page();
    const bytes = 'the same picture';
    const asset = await upload('write-pat', id, bytes);
    expect((await get('guest', `/api/assets/${asset}`)).status).toBe(404);
    await upload('writer', id, bytes);
    expect((await get('guest', `/api/assets/${asset}`)).status).toBe(200);
    await upload('write-pat', id, bytes);
    expect((await get('guest', `/api/assets/${asset}`)).status).toBe(200);
  });

  it('is found wherever its id stands in the page, also right after another hex digit', async () => {
    const id = await page();
    const files = [await upload('write-pat', id), await upload('write-pat', id), await upload('write-pat', id)];
    const [linked, property, waits] = files;
    await f.store.upsertPage({id, name: 'P', data: {...snapshot, editorjs: {blocks: [{type: 'paragraph', data: {text: `x%2f${linked}ab`}}]}}});
    await f.db.query('UPDATE pages SET properties = $2 WHERE id = $1', [id, {cover: `/api/assets/${property}`}]);
    expect(await Promise.all(files.map(async (one) => (await get('guest', `/api/assets/${one}`)).status))).toEqual([200, 200, 404]);
    expect(waits).toHaveLength(64);
  });

  it('is never open after its suggestion is rejected, and goes like any unused file', async () => {
    const id = await page();
    const files: Record<string, string> = {};
    for (const status of ['open', 'rejected', 'deleted', 'accepted']) {
      const asset = files[status] = await upload('write-pat', id);
      const made = await f.store.createSuggestion({...suggestion, pageId: id, after: '', kind: 'insert', payload: {applyKind: 'append_blocks', blocks: [{id: 'i', type: 'image', props: {assetId: asset}}]}} as never);
      if (status === 'deleted') await f.store.deleteSuggestion(made.id);
      else if (status !== 'open') await f.store.updateSuggestion(made.id, {status: status as 'accepted'});
    }
    await withPicture(id, files.accepted);
    const reap = async (graceMs: number) => (await f.store.gcUnreferencedAssets({graceMs})).ids.filter((one) => Object.values(files).includes(one)).sort();
    const open = async () => Object.fromEntries(await Promise.all(Object.entries(files).map(async ([status, one]) => [status, (await get('guest', `/api/assets/${one}`)).status])));
    const states = {open: 404, rejected: 404, deleted: 404, accepted: 200};
    const DAY = 24 * 60 * 60 * 1000;
    const age = (table: string, column: string) => f.db.query(`UPDATE ${table} SET ${column} = now() - interval '3 days'`);
    expect(await reap(DAY)).toEqual([]);
    // A decision counts for a day too: the page is saved only after its suggestion is accepted.
    await age('assets', 'created_at');
    await age('asset_refs', 'created_at');
    expect(await reap(DAY)).toEqual([files.deleted]);
    expect(await open()).toEqual(states);
    await age('suggestions', 'updated_at');
    expect(await reap(DAY)).toEqual([files.rejected]);
    expect(await open()).toEqual(states);
    expect((await get('owner', `/api/assets/${files.open}`)).status).toBe(200);
  });

  it('gets its day again when the agent uploads it again', async () => {
    const id = await page();
    const asset = await upload('write-pat', id, 'twice');
    const age = () => Promise.all([f.db.query('UPDATE assets SET created_at = now() - $2::interval WHERE id = $1', [asset, '3 days']), f.db.query('UPDATE asset_refs SET created_at = now() - $2::interval WHERE asset_id = $1', [asset, '3 days'])]);
    await age();
    await upload('write-pat', id, 'twice');
    expect((await f.store.gcUnreferencedAssets()).ids).not.toContain(asset);
    expect((await get('guest', `/api/assets/${asset}`)).status).toBe(404);
    await age();
    expect((await f.store.gcUnreferencedAssets()).ids).toContain(asset);
  });

  it('does not slow down saving the page, however many wait', async () => {
    const id = await page();
    const text = 'The quick brown fox jumps over it. '.repeat(30_000);
    const save = async (n: number) => {
      const start = performance.now();
      await f.db.query('UPDATE pages SET data = $2 WHERE id = $1', [id, {...snapshot, editorjs: {blocks: [{type: 'paragraph', data: {text: `${n} ${text}`}}]}}]);
      return performance.now() - start;
    };
    const best = async () => Math.min(await save(1), await save(2), await save(3));
    const alone = await best();
    await f.db.query(`WITH made AS (INSERT INTO assets (id, bytes, mime, size) SELECT encode(sha256(n::text::bytea), 'hex'), '', 'image/png', 0 FROM generate_series(1, 1000) n RETURNING id)
      INSERT INTO asset_refs (asset_id, page_id, held) SELECT id, $1, TRUE FROM made`, [id]);
    // Reading the page once for each file takes a hundred times as long as this allows.
    expect(await best()).toBeLessThan(alone * 5 + 150);
  });
});

describe('a page on Suggest in a library on Direct', () => {
  it.each([
    ['plain', (id: string) => id],
    ['in capitals', (id: string) => id.toUpperCase()],
    ['without hyphens', (id: string) => id.replaceAll('-', '')],
    ['in braces', (id: string) => `{${id}}`],
  ])('is not changed by an agent that writes its id %s', async (_, spell) => {
    await f.store.updateInstanceConfig({agentEdits: 'direct'});
    try {
      const id = await page();
      await f.store.setPageAgentEdits(id, 'suggest');
      const sent = spell(id), path = `/api/pages/${encodeURIComponent(sent)}`, before = await f.store.getPage(id);
      for (const [method, to] of [['PUT', path], ['PATCH', path], ['POST', '/api/pages']]) {
        expect((await send('write-pat', method, to, {id: sent, name: 'Changed', data: snapshot})).status, method).toBe(403);
      }
      expect(await f.store.getPage(id)).toEqual(before);
      expect(await (await get('write-pat', `${path}/agent-edits`)).json()).toMatchObject({agentEdits: 'suggest', effective: 'suggest'});
      expect(await f.store.effectiveAgentEdits(sent)).toBe('suggest');
      const upload = await app.request(`/api/assets?pageId=${encodeURIComponent(sent)}`, {method: 'POST', headers: {...f.headers['write-pat'], 'Content-Type': 'image/png'}, body: `as ${sent}`});
      expect((await get('guest', `/api/assets/${(await upload.json() as {id: string}).id}`)).status).toBe(404);
      // The other rules don't depend on the spelling either.
      for (const kind of ['comments', 'suggestions']) {
        expect((await get('guest', `${path}/${kind}`)).status).toBe(403);
        expect((await get('viewer', `${path}/${kind}`)).status).toBe(200);
      }
      await f.store.deletePage(id);
      expect((await get('guest', `${path}/versions`)).status).toBe(404);
    } finally {
      await f.store.updateInstanceConfig({agentEdits: 'suggest'});
    }
  });
});

describe('a database row without a mode of its own', () => {
  const owner = localPrincipal();
  const rows = async (inDatabaseOf: string, count: number) => {
    const database = await f.store.createDatabase({pageId: inDatabaseOf, name: 'Rows', schema: {properties: [], views: []}}, owner);
    const made: string[] = [];
    for (let i = 0; i < count; i += 1) made.push((await f.store.createRow(database.id, {name: 'Row', data: snapshot}, owner)).id);
    return made;
  };
  const cases: Array<[string, AgentEditsPolicy, AgentEditsPolicy, 'suggest' | 'direct', 'suggest' | 'direct']> = [
    ['follows its database that is on Suggest', 'suggest', 'inherit', 'direct', 'suggest'],
    ['does not follow one that is on Direct', 'direct', 'inherit', 'suggest', 'suggest'],
    ['follows the library when its database does', 'inherit', 'inherit', 'direct', 'direct'],
    ['and one with its own mode keeps it', 'suggest', 'direct', 'suggest', 'direct'],
  ];
  it.each(cases)('%s', async (_, host, own, library, expected) => {
    await f.store.updateInstanceConfig({agentEdits: library});
    const hostId = await page();
    // Also when its database is in a row of another database.
    const [plain, middle] = await rows(hostId, 2);
    const ids = [plain, ...await rows(middle, 1)];
    await f.store.setPageAgentEdits(hostId, host);
    for (const id of ids) {
      await f.store.setPageAgentEdits(id, own);
      expect(await (await get('write-pat', `/api/pages/${id}/agent-edits`)).json()).toMatchObject({agentEdits: own, effective: expected});
      const {rev} = (await f.store.getPage(id))!;
      const saved = await send('write-pat', 'PUT', `/api/pages/${id}`, {id, name: 'Row', rev, data: snapshot});
      expect(saved.status).toBe(expected === 'direct' ? 200 : 403);
      expect((await send('owner', 'PUT', `/api/pages/${id}`, {id, name: 'Row', data: snapshot})).status).toBe(200);
    }
    await f.store.updateInstanceConfig({agentEdits: 'suggest'});
  });
});
