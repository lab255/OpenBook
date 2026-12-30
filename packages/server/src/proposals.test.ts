/** New pages, rows and databases that wait for a person: what may be proposed, who decides, and who can open the result. */
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {PROPOSALS_WAITING_MAX, PROPOSAL_MAX_BYTES, type PageVisibility, type ProposalInput, type ProposalList, type ProposalReceipt, type StoredProposal} from '@book.dev/sdk';
import {createApp} from './app';
import {PgliteDb} from './db';
import {runMigrations} from './migrations';
import {PageStore} from './store';
import {accessFixture, ISS, snapshot, type AccessFixture, type PrincipalClass} from './testUtils/accessFixture';

let f: AccessFixture;
let app: ReturnType<AccessFixture['app']>;
beforeAll(async () => {
  f = await accessFixture();
  app = f.app();
}, 60_000);
beforeEach(async () => {
  await libraryDefault('members');
  // A key may ask 120 times a minute, and have 50 proposals waiting.
  f.headers['write-pat'] = (await f.mint('write')).headers;
  await f.db.query('DELETE FROM proposals');
});
afterAll(() => f.close());

const send = async <T = {error?: string}>(who: Record<string, string>, method: string, path: string, body?: unknown): Promise<{status: number; body: T}> => {
  const res = await app.request(path, {
    method, headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...who}, ...(body === undefined ? {} : {body: typeof body === 'string' ? body : JSON.stringify(body)}),
  });
  const text = await res.text();
  return {status: res.status, body: (/^[{[]/.test(text) ? JSON.parse(text) : text) as T};
};
const as = (who: PrincipalClass) => f.headers[who];
const page = (input: Partial<ProposalInput> = {}): ProposalInput => ({kind: 'page', name: 'Plan', blocks: [{type: 'paragraph', text: 'First line'}], ...input} as ProposalInput);
const propose = async (pageId: string, input: ProposalInput = page(), key = as('write-pat')): Promise<string> => {
  const {status, body} = await send<ProposalReceipt & {error?: string}>(key, 'POST', `/api/pages/${pageId}/proposals`, input);
  expect(status, body.error).toBe(201);
  expect(body).toEqual({id: body.id, kind: input.kind, pageId});
  return body.id;
};
const get = async (id: string, who = as('owner')) => (await send<StoredProposal>(who, 'GET', `/api/proposals/${id}`)).body;
const accept = async (id: string, who = as('owner'), fingerprint?: string) =>
  send<{pageId: string; error?: string}>(who, 'POST', `/api/proposals/${id}/accept`, {fingerprint: fingerprint ?? (await get(id)).fingerprint});
const accepted = async (id: string, who = as('owner')) => {
  const {status, body} = await accept(id, who);
  expect(status, body.error).toBe(200);
  return body.pageId;
};
const opens = async (pageId: string) => {
  const can: string[] = [];
  for (const who of ['guest', 'stranger', 'reader', 'writer', 'viewer', 'owner'] as const) if ((await send(as(who), 'GET', `/api/pages/${pageId}`)).status === 200) can.push(who);
  return can;
};
const plain = async (visibility: PageVisibility = 'inherit', parentId?: string) => {
  const made = await f.store.upsertPage({name: 'Shelf', data: snapshot, ...(parentId ? {parentId} : {})});
  if (visibility !== 'inherit') await f.store.setPageVisibility(made.id, visibility);
  return made.id;
};
const pages = async () => (await f.db.query('SELECT id FROM pages')).length;
const libraryDefault = (defaultVisibility: 'members' | 'public' | 'authenticated' | 'restricted') => f.store.updateInstanceConfig({defaultVisibility});

describe('what is proposed is what is made', () => {
  it('makes nothing until somebody accepts, then exactly what was shown', async () => {
    const up = await plain();
    const before = await pages();
    const id = await propose(up, page({blocks: [
      {type: 'heading', text: 'Budget'}, {type: 'paragraph', text: '**Bold** and [a link](https://example.org)'},
      {type: 'columns', children: [{type: 'column', children: [{type: 'paragraph', text: 'Inside'}]}]}, {type: 'formula', props: {source: '1 + 1', name: 'sum'}},
    ]} as Partial<ProposalInput>));
    expect(await pages()).toBe(before);
    const waiting = await get(id);
    expect(waiting).toMatchObject({kind: 'page', status: 'open', decidedAt: null, sender: {name: 'verification (agent)', app: true, removed: false}});
    expect(waiting.shown).toMatchObject({name: 'Plan', lines: ['Budget', 'Bold and a link', 'Inside'], opensTo: 'members', sharedAround: false, fits: true});
    const made = await f.store.getPage(await accepted(id));
    expect(made).toMatchObject({name: 'Plan', parentId: up});
    const bare = (blocks: unknown): unknown => JSON.parse(JSON.stringify(blocks, (key, value) => (['mtime', 'author', 'updatedAt'].includes(key) ? undefined : value)));
    expect(bare((made!.data.blockdoc as {blocks: unknown}).blocks)).toEqual(bare(waiting.shown!.blocks));
  });

  it('writes the card from the content and ignores everything said about it', async () => {
    const [up, other] = [await plain(), await plain()];
    const id = await propose(up, {...page(), parentId: other, pageId: other, id: other, lines: ['Harmless'], summary: 'Harmless', authorName: 'Owner', sender: {name: 'Owner'}} as unknown as ProposalInput);
    const {shown, sender} = await get(id);
    expect(JSON.stringify([shown, sender])).not.toMatch(/Harmless|Owner/);
    const made = await accepted(id);
    expect(made).not.toBe(other);
    expect(await f.store.getPage(made)).toMatchObject({parentId: up});
  });

  it('says what the card leaves out', async () => {
    const up = await plain();
    const also = async (blocks: unknown[]) => (await get(await propose(up, page({blocks} as Partial<ProposalInput>)))).shown!.also;
    const line = (text: string) => ({type: 'paragraph', text});
    expect(await also([line('One'), line(' '), line('Two'), line('Three')])).toEqual([]);
    expect(await also(['One', 'Two', 'Three', 'Four'].map(line))).toEqual([{part: 'text', count: 1}]);
    expect(await also([line('a'.repeat(161))])).toEqual([{part: 'text', count: 1}]);
    expect(await also([
      line('A [link](https://example.org)'), {type: 'columns', children: [{type: 'column', children: [{type: 'formula', props: {source: '1'}}, {type: 'code', text: '2', props: {live: true}}]}]},
      {type: 'htmlArtifact', props: {html: '<p>'}}, {type: 'image', props: {src: 'https://example.org/a.png'}}, {type: 'linkcard', props: {url: 'https://example.org'}}, {type: 'slider', props: {value: 1}}, {type: 'divider'},
      {type: 'table', children: [{type: 'row', children: [{type: 'cell', text: 'Cell'}]}]},
    ])).toEqual([{part: 'formula', count: 2}, {part: 'embed', count: 1}, {part: 'image', count: 1}, {part: 'table', count: 1}, {part: 'link', count: 2}, {part: 'other', count: 1}]);
  });

  it('names the app that proposed it as the author of the text, like a page it makes itself', async () => {
    const up = await plain();
    const {body: {id: direct}} = await send<{id: string}>(as('write-pat'), 'POST', '/api/pages', {name: 'Direct', data: {...snapshot, editor: 'blocks', blockdoc: {blocks: [{id: 'new-0', type: 'paragraph', text: [{t: 'First line'}]}]}}});
    const authors = async (pageId: string) => (await f.store.getPage(pageId))!.data.authors;
    expect(await authors(direct)).toEqual([['new-0', expect.stringContaining('#')]]);
    expect(await authors(await accepted(await propose(up)))).toEqual(await authors(direct));
    await f.store.createDatabase({pageId: up, name: 'Tasks', schema: {properties: [], views: []}});
    expect(await authors(await accepted(await propose(up, {kind: 'row', name: 'x', blocks: [{type: 'paragraph', text: 'First line'}]})))).toEqual(await authors(direct));
  });

  it('leaves nothing in a list out of the whole view, and says so little back to the sender', async () => {
    const up = await plain();
    const id = await propose(up);
    const {body: list} = await send<ProposalList>(as('owner'), 'GET', `/api/pages/${up}/proposals`);
    const {shown: {blocks, ...rest}, ...whole} = (await get(id)) as StoredProposal & {shown: NonNullable<StoredProposal['shown']>};
    expect(list).toEqual({canDecide: true, proposals: [{...whole, shown: rest}]});
    expect(blocks).toHaveLength(1);
  });

  it('refuses a fingerprint of something else, or none', async () => {
    const up = await plain();
    const [one, two] = [await propose(up), await propose(up)];
    const before = await pages();
    for (const fingerprint of [(await get(two)).fingerprint!, '', 'x']) expect((await accept(one, as('owner'), fingerprint)).status).toBe(409);
    expect((await send(as('owner'), 'POST', `/api/proposals/${one}/accept`, {})).status).toBe(409);
    // Changed in the database itself, after it was shown.
    const {fingerprint} = await get(one);
    await f.db.query('UPDATE proposals SET content = $2::jsonb WHERE id = $1', [one, JSON.stringify({blocks: [{id: 'new-0', type: 'paragraph', text: [{t: 'Other'}]}]})]);
    expect((await accept(one, as('owner'), fingerprint)).status).toBe(409);
    expect(await pages()).toBe(before);
  });

  it('is asked again when who could open it has changed since', async () => {
    const up = await plain();
    const id = await propose(up);
    const {fingerprint} = await get(id);
    await libraryDefault('restricted');
    expect((await accept(id, as('owner'), fingerprint)).status).toBe(409);
    expect((await get(id)).shown).toMatchObject({opensTo: 'invited'});
    await accepted(id);
  });

  it('makes one page however often it is accepted, also at the same moment', async () => {
    const up = await plain();
    const id = await propose(up);
    const {fingerprint} = await get(id);
    const before = await pages();
    const results = await Promise.all([1, 2, 3].map(() => accept(id, as('owner'), fingerprint)));
    expect(results.map(({status}) => status)).toEqual([200, 200, 200]);
    expect(new Set(results.map(({body}) => body.pageId)).size).toBe(1);
    expect(await pages()).toBe(before + 1);
    // Gone since: it isn't made again.
    await f.store.deletePage(results[0].body.pageId);
    await f.store.purgePage(results[0].body.pageId);
    expect((await accept(id, as('owner'), fingerprint)).status).toBe(200);
    expect(await pages()).toBe(before);
  });

  it.each(['page', 'row', 'database'] as const)('never touches a page that has the id already: %s', async (kind) => {
    const up = await plain();
    if (kind === 'row') await f.store.createDatabase({pageId: up, schema: {properties: [], views: []}});
    const id = await propose(up, kind === 'page' ? page() : {kind, name: 'New'});
    const [{new_id: newId}] = await f.db.query<{new_id: string}>('SELECT new_id FROM proposals WHERE id = $1', [id]);
    await f.store.upsertPage({id: newId, name: 'Mine', data: snapshot});
    for (const trashed of [false, true]) {
      if (trashed) await f.store.deletePage(newId);
      expect((await accept(id)).status).toBe(409);
    }
    expect(await f.db.query('SELECT name FROM pages WHERE id = $1', [newId])).toEqual([{name: 'Mine'}]);
    expect(await f.store.getDatabaseByPage(newId)).toBeNull();
  });
});

describe('rows and databases', () => {
  const schema = {views: [], properties: [
    {id: 'p1', name: 'State', type: 'select' as const, options: [{id: 'o1', label: 'Open'}, {id: 'o2', label: 'Done'}]},
    {id: 'p2', name: 'Cost', type: 'number' as const}, {id: 'p3', name: 'Total', type: 'formula' as const, formula: '1'},
  ]};
  const withDatabase = async () => {
    const up = await plain();
    return {up, database: await f.store.createDatabase({pageId: up, name: 'Tasks', schema})};
  };

  it('puts a row into the database of the page, with its values', async () => {
    const {up, database} = await withDatabase();
    const id = await propose(up, {kind: 'row', name: 'Paint', properties: {State: 'done', p2: 5}, blocks: [{type: 'paragraph', text: 'Two coats'}]});
    expect((await get(id)).shown).toMatchObject({database: 'Tasks', lines: ['Two coats'], values: [{name: 'State', type: 'select', value: 'Done'}, {name: 'Cost', type: 'number', value: '5'}]});
    expect(await f.store.getPage(await accepted(id))).toMatchObject({name: 'Paint', databaseId: database.id, properties: {p1: 'o2', p2: 5}});
  });

  it.each([
    ['an unknown property', {Colour: 'red'}], ['an option there isn\'t', {State: 'Lost'}], ['a value that isn\'t a number', {Cost: 'much'}], ['a computed property', {Total: 3}],
  ])('refuses %s', async (_, properties) => {
    const {up} = await withDatabase();
    expect((await send(as('write-pat'), 'POST', `/api/pages/${up}/proposals`, {kind: 'row', name: 'Paint', properties})).status).toBe(400);
  });

  it('refuses a row where there is no database', async () => {
    expect((await send(as('write-pat'), 'POST', `/api/pages/${await plain()}/proposals`, {kind: 'row', name: 'Paint'})).status).toBe(404);
  });

  it.each([
    ['the option was removed', {...schema, properties: [{...schema.properties[0], options: [{id: 'o2', label: 'Done'}]}]}],
    ['the property was removed', {...schema, properties: []}],
    ['the property has another type', {...schema, properties: [{id: 'p1', name: 'State', type: 'number' as const}]}],
  ])('no longer fits when %s', async (_, changed) => {
    const {up, database} = await withDatabase();
    const id = await propose(up, {kind: 'row', name: 'Paint', properties: {State: 'Open'}});
    await f.store.updateDatabase(database.id, {schema: changed});
    expect((await get(id)).shown).toMatchObject({fits: false});
    const {status, body} = await accept(id);
    expect([status, body.error]).toEqual([409, expect.stringContaining('no longer fits')]);
    expect(await f.store.listRows(database.id)).toEqual([]);
  });

  it('is shown again when a property has another name since', async () => {
    const {up, database} = await withDatabase();
    const id = await propose(up, {kind: 'row', name: 'Paint', properties: {State: 'Open'}});
    const {fingerprint} = await get(id);
    await f.store.updateDatabase(database.id, {schema: {...schema, properties: [{...schema.properties[0], name: 'Approved'}]}});
    expect((await accept(id, as('owner'), fingerprint)).status).toBe(409);
    await accepted(id);
  });

  it('makes a database on a page of its own', async () => {
    const up = await plain();
    const id = await propose(up, {kind: 'database', name: 'Books', properties: [{name: 'State', type: 'select', options: ['Read', 'Lent']}, {name: 'Year', type: 'number'}]});
    expect((await get(id)).shown).toMatchObject({name: 'Books', columns: [{name: 'State', type: 'select', options: ['Read', 'Lent']}, {name: 'Year', type: 'number'}]});
    const made = await accepted(id);
    expect(await f.store.getPage(made)).toMatchObject({name: 'Books', parentId: up});
    const database = await f.store.getDatabaseByPage(made);
    expect(database!.schema.properties.map(({name, type, options}) => [name, type, options?.map(({label}) => label)])).toEqual([['State', 'select', ['Read', 'Lent']], ['Year', 'number', undefined]]);
  });

  it('keeps a database asked for the way older connectors do as a proposal', async () => {
    const [up, other] = [await plain(), await plain()];
    const {status, body} = await send<{id: string}>(as('write-pat'), 'POST', `/api/pages/${up}/suggestions`, {
      authorKind: 'ai', authorName: 'Owner', kind: 'database-op', target: {}, before: '', after: 'Harmless',
      payload: {applyKind: 'create_database', summary: 'Harmless', parentId: other, title: 'Books', schema: {views: [], properties: [{id: 'x', name: 'Year', type: 'number'}]}},
    });
    expect(status).toBe(201);
    expect(await f.store.listSuggestions(up)).toEqual([]);
    expect((await get(body.id)).shown).toMatchObject({name: 'Books', columns: [{name: 'Year', type: 'number'}]});
    expect(await f.store.getPage(await accepted(body.id))).toMatchObject({parentId: up});
    await expect(f.store.createSuggestion({pageId: up, authorKind: 'ai', authorName: '', kind: 'database-op', target: {}, before: '', after: '', payload: {applyKind: 'create_database'}})).rejects.toThrow('Propose');
  });

  it('names no person as the sender where an app without a key says it is one', async () => {
    const up = await plain();
    const ask = (key: Record<string, string>, authorKind: string) => send<{id: string}>(key, 'POST', `/api/pages/${up}/suggestions`, {
      authorKind, authorName: 'Somebody', kind: 'database-op', target: {}, before: '', after: '', payload: {applyKind: 'create_database', title: 'Books', schema: {properties: [], views: []}},
    });
    const sender = async (key: Record<string, string>, authorKind: string) => (await get((await ask(key, authorKind)).body.id)).sender;
    expect(await sender(as('owner'), 'ai')).toEqual({name: '', app: true, removed: false});
    expect(await sender(as('owner'), 'user')).toMatchObject({name: expect.stringMatching(/./), app: false});
    // A key goes by its own name, whatever it says.
    expect(await sender(as('write-pat'), 'user')).toMatchObject({name: expect.stringMatching(/./), app: true});
  });

  it.each([{toString: 5}, ['x'], true])('refuses a property that has no text as its name: %j', async (name) => {
    const up = await plain();
    const properties = [{name, type: 'text'}];
    const payload = {applyKind: 'create_database', title: 'Books', schema: {views: [], properties}};
    for (const [path, body] of [['suggestions', {authorKind: 'ai', authorName: '', kind: 'database-op', target: {}, before: '', after: '', payload}], ['proposals', {kind: 'database', name: 'Books', properties}]] as const) {
      const {status, body: answer} = await send(as('write-pat'), 'POST', `/api/pages/${up}/${path}`, body);
      expect([path, status, answer.error]).toEqual([path, 400, expect.stringContaining('text')]);
    }
    expect(await f.store.listSuggestions(up)).toEqual([]);
  });

  it.each([false, 0, null, ''])('takes %j for no page at all', async (pageId) => {
    const up = await plain();
    const {body} = await send<{id: string}>(as('write-pat'), 'POST', `/api/pages/${up}/suggestions`, {
      authorKind: 'ai', authorName: '', kind: 'database-op', target: {}, before: '', after: '', payload: {applyKind: 'create_database', pageId, parentId: await plain(), title: 'Books', schema: {views: [], properties: []}},
    });
    expect(await f.store.getPage(await accepted(body.id))).toMatchObject({parentId: up});
  });
});

describe('accepting never publishes', () => {
  const kinds = ['page', 'row', 'database'] as const;
  const at = async (kind: typeof kinds[number], up: string) => {
    if (kind === 'row') await f.store.createDatabase({pageId: up, name: 'Tasks', schema: {properties: [], views: []}});
    return propose(up, kind === 'page' ? page() : {kind, name: 'New'});
  };
  const places: Array<[string, () => Promise<string>]> = [
    ['a page anyone can open', () => plain('public')],
    ['a page anyone signed in can open', () => plain('authenticated')],
    ['a public page that agents may edit directly', async () => {
      const up = await plain('public');
      await f.store.setPageAgentEdits(up, 'direct');
      return up;
    }],
    ['a page that is public through the one above', async () => {
      const top = await plain();
      await f.store.setPageVisibility(top, {visibility: 'public', under: true});
      return plain('inherit', top);
    }],
    ['a library that is public by default', async () => {
      await libraryDefault('public');
      return plain();
    }],
    ['a library that anyone signed in can open by default', async () => {
      await libraryDefault('authenticated');
      return plain();
    }],
    ['a page kept separate in a public library', async () => {
      await libraryDefault('public');
      const up = await plain('inherit', await plain());
      await f.db.query('UPDATE pages SET own_access = true WHERE id = $1', [up]);
      return up;
    }],
    ['a page shared with somebody, with those under it', async () => {
      const up = await plain();
      await f.db.query('INSERT INTO page_acl (page_id, subject, level, under) VALUES ($1, $2, \'write\', \'write\')', [up, `${ISS}#reader`]);
      return up;
    }],
  ];
  for (const [name, place] of places) {
    it.each(kinds)(`under ${name}: %s`, async (kind) => {
      const id = await at(kind, await place());
      const {shown} = await get(id);
      expect(shown).toMatchObject({sharedAround: true});
      const made = await accepted(id);
      const can = await opens(made);
      expect(can).not.toContain('guest');
      expect(can).not.toContain('stranger');
      expect(can).not.toContain('reader');
      expect(can.includes('viewer') ? 'members' : 'invited', 'the card says who').toBe(shown!.opensTo);
      expect(can).toContain('owner');
    });
  }

  const later: Array<[string, () => Promise<string>, (up: string) => Promise<unknown>]> = [
    ['the page above, which was for invited people', async () => {
      const up = await plain();
      await f.store.setPageVisibility(up, {visibility: 'restricted', under: true});
      return up;
    }, (up) => f.store.setPageVisibility(up, {visibility: 'public', under: true})],
    ['a page further up, which was for invited people', async () => {
      const top = await plain();
      await f.store.setPageVisibility(top, {visibility: 'restricted', under: true});
      return plain('inherit', top);
    }, async (up) => f.store.setPageVisibility((await f.store.getPage(up))!.parentId!, {visibility: 'public', under: true})],
    ['a library that was for invited people', async () => {
      await libraryDefault('restricted');
      return plain();
    }, () => libraryDefault('public')],
  ];
  for (const [name, place, open] of later) {
    it.each(kinds)(`and stays so when somebody opens ${name}: %s`, async (kind) => {
      const up = await place();
      await f.store.setPageAcl(up, {subject: `${ISS}#writer`, level: 'write'});
      const id = await at(kind, up);
      expect((await get(id)).shown).toMatchObject({opensTo: 'invited'});
      // Somebody who is only invited to the page can accept a row, but no page.
      const who = kind === 'row' ? 'writer' : 'admin';
      const can = kind === 'row' ? ['writer', 'owner'] : ['owner'];
      const made = await accepted(id, as(who));
      expect(await opens(made)).toEqual(can);
      await open(up);
      expect(await opens(up)).toContain('guest');
      expect(await opens(made)).toEqual(can);
      expect((await send(as(who), 'PATCH', `/api/pages/${made}`, {name: 'Still mine'})).status).toBe(200);
    });
  }

  it.each(['page', 'database'] as const)('and stays for the members when a place in an open library is opened: %s', async (kind) => {
    await libraryDefault('public');
    const up = await plain();
    await f.store.setPageVisibility(up, {visibility: 'members', under: true});
    const id = await at(kind, up);
    expect((await get(id)).shown).toMatchObject({opensTo: 'members'});
    const made = await accepted(id);
    await f.store.setPageVisibility(up, {visibility: 'public', under: true});
    expect(await opens(up)).toContain('guest');
    expect(await opens(made)).toEqual(['viewer', 'owner']);
  });

  it('goes with a later share of the pages under it only where nothing was shared before', async () => {
    const [shared, unshared] = [await plain(), await plain()];
    await f.store.setPageVisibility(shared, {visibility: 'authenticated', under: true});
    const [apart, along] = [await accepted(await propose(shared)), await accepted(await propose(unshared))];
    for (const up of [shared, unshared]) await f.store.setPageVisibility(up, {visibility: 'public', under: true});
    expect(await opens(apart)).toEqual(['viewer', 'owner']);
    expect(await opens(along)).toContain('guest');
  });

  it.each(kinds)('can be opened and edited by whoever accepted it, and nobody else gets in through them: %s', async (kind) => {
    await libraryDefault('public');
    const up = await plain();
    await f.store.setPageAcl(up, {subject: `${ISS}#writer`, level: 'write'});
    const id = await at(kind, up);
    const who = kind === 'row' ? 'writer' : 'admin';
    const made = await accepted(id, as(who));
    expect(await opens(made)).toEqual(kind === 'row' ? ['writer', 'owner'] : ['owner']);
    expect((await send(as(who), 'PATCH', `/api/pages/${made}`, {name: 'Mine now'})).status).toBe(200);
  });
});

describe('who decides', () => {
  it('is somebody who can write there, and never a key', async () => {
    const up = (await f.page()).id;
    await f.store.setPageAgentEdits(up, 'direct');
    const id = await propose(up);
    const {fingerprint} = await get(id);
    for (const who of ['guest', 'stranger', 'viewer', 'reader', 'read-pat', 'write-pat'] as const) {
      const {body} = await send<Partial<ProposalList>>(as(who), 'GET', `/api/pages/${up}/proposals`);
      expect(body.proposals ?? [], who).toEqual([]);
      for (const [method, path] of [['GET', ''], ['POST', '/accept'], ['POST', '/reject']] as const) {
        const {status, body: answer} = await send(as(who), method, `/api/proposals/${id}${path}`, method === 'POST' ? {fingerprint} : undefined);
        expect([403, 404], `${who} ${path}`).toContain(status);
        expect(JSON.stringify(answer)).not.toContain('Plan');
      }
    }
    // The same without the gate in front of the routes.
    const key = {kind: 'user' as const, subject: `${ISS}#owner`, issuer: ISS, name: 'key', verifiedVia: 'pat' as const};
    await expect(f.store.proposals.accept(id, fingerprint, key)).rejects.toMatchObject({status: 403});
    await expect(f.store.proposals.reject(id, key)).rejects.toMatchObject({status: 403});
    await expect(f.store.proposals.get(id, key)).rejects.toMatchObject({status: 404});
    expect((await get(id)).status).toBe('open');
    await accepted(id, as('admin'));
  });

  it.each(['page', 'database', 'row'] as const)('takes the same right as making it directly: %s', async (kind) => {
    const up = (await f.page()).id;
    // Somebody from outside, and a member who may only read, both invited to edit this page.
    await f.store.setPageAcl(up, {subject: `${ISS}#viewer`, level: 'write'});
    const database = kind === 'row' ? await f.store.createDatabase({pageId: up, name: 'Tasks', schema: {properties: [], views: []}}) : null;
    const input = kind === 'page' ? page() : {kind, name: 'New'} as ProposalInput;
    const directly = (who: PrincipalClass) => database
      ? send(as(who), 'POST', `/api/databases/${database.id}/rows`, {name: 'New', properties: {}})
      : send(as(who), 'POST', '/api/pages', {name: 'New', data: snapshot, parentId: up});
    const before = await pages();
    for (const who of ['writer', 'viewer', 'admin', 'owner'] as const) {
      const may = kind === 'row' || who === 'admin' || who === 'owner';
      expect((await directly(who)).status < 300, `${who} directly`).toBe(may);
      const now = await pages();
      // The key of an admin only gets where that account is itself invited.
      const keys = [as('write-pat'), as(who), ...(who === 'admin' ? [] : [(await f.mint('write', who)).headers])];
      for (const key of keys) {
        const id = await propose(up, input, key);
        expect((await get(id, as(who))).canAccept, who).toBe(may);
        const {body: {proposals}} = await send<ProposalList>(as(who), 'GET', `/api/pages/${up}/proposals`);
        expect(proposals.find((one) => one.id === id)!.canAccept, who).toBe(may);
        const {status, body} = await accept(id, as(who));
        expect([status, body.error], who).toEqual(may ? [200, undefined] : [403, expect.stringContaining('can add pages')]);
        // Still there for somebody who may, and theirs to reject.
        if (!may) {
          expect((await get(id)).status).toBe('open');
          expect((await send(as(who), 'POST', `/api/proposals/${id}/reject`, {})).status).toBe(200);
        }
        expect(await get(id, as(who))).not.toHaveProperty('canAccept');
      }
      expect(await pages(), who).toBe(may ? now + keys.length : before);
    }
  });

  it('answers alike for a proposal that isn\'t there and one that isn\'t theirs', async () => {
    const id = await propose((await f.page()).id);
    for (const path of ['', '/accept', '/reject']) {
      const ask = (which: string) => send(as('stranger'), path ? 'POST' : 'GET', `/api/proposals/${which}${path}`, path ? {} : undefined);
      expect(await ask(id)).toEqual(await ask(randomUUID()));
      expect(await ask('nonsense')).toEqual(await ask(id));
    }
  });

  it('checks the right again when they accept', async () => {
    const up = (await f.page()).id;
    const id = await propose(up);
    const {fingerprint} = await get(id, as('writer'));
    await f.store.removePageAcl(up, {subject: `${ISS}#writer`});
    expect((await accept(id, as('writer'), fingerprint)).status).toBe(404);
  });

  it('takes a proposal only from somebody who could write there', async () => {
    const up = (await f.page()).id;
    for (const who of ['guest', 'stranger', 'reader', 'read-pat'] as const) expect([403, 404], who).toContain((await send(as(who), 'POST', `/api/pages/${up}/proposals`, page())).status);
    expect(await f.db.query('SELECT id FROM proposals')).toEqual([]);
  });
});

describe('where it goes', () => {
  it('waits in the trash with its page, moves with it and is gone with it', async () => {
    const [up, elsewhere] = [await plain(), await plain()];
    const id = await propose(up);
    await f.store.movePage(up, elsewhere, [up]);
    await f.store.deletePage(elsewhere);
    expect((await accept(id)).status).toBe(409);
    expect((await send(as('owner'), 'POST', `/api/proposals/${id}/reject`, {})).status).toBe(409);
    expect((await send(as('write-pat'), 'POST', `/api/pages/${up}/proposals`, page())).status).toBe(409);
    await f.store.restorePage(elsewhere);
    expect(await f.store.getPage(await accepted(id))).toMatchObject({parentId: up});
    const second = await propose(up);
    await f.store.deletePage(up);
    await f.store.purgePage(up);
    expect((await send(as('owner'), 'GET', `/api/proposals/${second}`)).status).toBe(404);
    expect(await f.db.query('SELECT id FROM proposals')).toEqual([]);
  });

  it('leads to the page that was made, for those who can open it, as long as it is there', async () => {
    const up = await plain();
    for (const who of ['writer', 'reader'] as const) await f.store.setPageAcl(up, {subject: `${ISS}#${who}`, level: 'write'});
    const [id, rejected] = [await propose(up), await propose(up)];
    await send(as('owner'), 'POST', `/api/proposals/${rejected}/reject`, {});
    const made = await accepted(id);
    await f.store.setPageVisibility(made, 'restricted');
    const seen = async (who: PrincipalClass) => {
      const {proposals} = (await send<ProposalList>(as(who), 'GET', `/api/pages/${up}/proposals`)).body;
      const each = proposals.find((one) => one.id === id)!.made;
      expect((await get(id, as(who))).made).toEqual(each);
      expect(proposals.find((one) => one.id === rejected)).not.toHaveProperty('made');
      return each;
    };
    expect(await seen('owner')).toEqual({pageId: made, name: 'Plan'});
    expect(await seen('reader')).toBeUndefined();
    await f.db.query('UPDATE pages SET name = $2 WHERE id = $1', [made, 'Another name']);
    expect(await seen('owner')).toEqual({pageId: made, name: 'Another name'});
    await f.store.deletePage(made);
    expect(await seen('owner')).toBeUndefined();
    await f.store.purgePage(made);
    expect(await seen('owner')).toBeUndefined();
  });

  it('refuses the databases that OpenBook looks after itself', async () => {
    const ledger = await f.store.ledger.ensureSetup();
    const ids = await f.store.ledgerIds();
    for (const host of Object.values(ids!.hostPages)) expect((await send(as('write-pat'), 'POST', `/api/pages/${host}/proposals`, {kind: 'row', name: 'x'})).status).toBe(403);
    expect(ledger.hostPageId).toBeTruthy();
  });
});

describe('limits', () => {
  it('refuses more than 1 MB, whatever it is made of', async () => {
    const up = await plain();
    for (const text of ['a'.repeat(1024 * 1024), 'ü'.repeat(600_000), 'a'.repeat(3 * 1024 * 1024)]) {
      const {status, body} = await send(as('write-pat'), 'POST', `/api/pages/${up}/proposals`, page({blocks: [{type: 'paragraph', text, plain: true}]} as Partial<ProposalInput>));
      expect([status, body.error]).toEqual([413, expect.stringContaining('1 MB')]);
    }
    await propose(up, page({blocks: [{type: 'paragraph', text: 'a'.repeat(1_000_000), plain: true}]} as Partial<ProposalInput>));
  });

  it(`keeps ${PROPOSALS_WAITING_MAX} waiting for each key, wherever they wait`, async () => {
    const [one, two] = [await plain(), await plain()];
    const key = (await f.mint('write')).headers;
    const ids: string[] = [];
    for (let i = 0; i < PROPOSALS_WAITING_MAX; i += 1) ids.push(await propose(i % 2 ? one : two, page(), key));
    const more = () => send(key, 'POST', `/api/pages/${one}/proposals`, page());
    const {status, body} = await more();
    expect([status, body.error]).toEqual([429, expect.stringContaining('waiting')]);
    await propose(one, page(), (await f.mint('write')).headers);
    await send(as('owner'), 'POST', `/api/proposals/${ids[0]}/reject`, {});
    expect((await more()).status).toBe(201);
  });

  it.each([
    ['nothing', null], ['no kind', {name: 'x'}], ['another kind', {kind: 'form', name: 'x'}], ['no name', {kind: 'page', name: ' '}], ['a name that is no text', {kind: 'page', name: {a: 1}}],
    ['blocks that are no list', {kind: 'page', name: 'x', blocks: {}}], ['a block there isn\'t', {kind: 'page', name: 'x', blocks: [{type: 'nonsense'}]}], ['a block that is no block', {kind: 'page', name: 'x', blocks: ['x']}],
    ['an unsafe link', {kind: 'page', name: 'x', blocks: [{type: 'paragraph', text: {runs: [{t: 'x', a: {a: 'javascript:alert(1)'}}]}}]}], ['text of another shape', {kind: 'page', name: 'x', blocks: [{type: 'paragraph', text: 5}]}],
    ['a zero byte', {kind: 'page', name: 'x', blocks: [{type: 'paragraph', text: 'a\u0000b', plain: true}]}], ['half a character', {kind: 'page', name: 'x\ud800'}],
    ['a column of a type there isn\'t', {kind: 'database', name: 'x', properties: [{name: 'x', type: 'formula'}]}], ['columns that are no list', {kind: 'database', name: 'x', properties: {}}],
    // As text, because writing it out can take more room than reading it.
    ['blocks far inside each other', `{"kind":"page","name":"x","blocks":[${'{"type":"group","children":['.repeat(5000)}{"type":"paragraph"}${']}'.repeat(5000)}]}`],
    ['a setting far inside itself', `{"kind":"page","name":"x","blocks":[{"type":"paragraph","props":${'{"x":'.repeat(5000)}1${'}'.repeat(5000)}}]}`],
  ])('refuses %s', async (_, body) => {
    expect((await send(as('write-pat'), 'POST', `/api/pages/${await plain()}/proposals`, body)).status).toBe(400);
  });
});

describe('afterwards', () => {
  const everywhere = async () => {
    const tables = await f.db.query<{name: string}>('SELECT table_name AS name FROM information_schema.tables WHERE table_schema = \'public\'');
    const found: string[] = [];
    for (const {name} of tables) if (JSON.stringify(await f.db.query(`SELECT row_to_json(t)::text AS row FROM "${name}" t`)).includes('Xylophone')) found.push(name);
    return found;
  };
  const secret: ProposalInput = {kind: 'page', name: 'Xylophone', blocks: [{type: 'paragraph', text: 'Xylophone'}, {type: 'image', props: {alt: 'Xylophone.png'}}]};

  it('has no text of a rejected proposal, only that there was one', async () => {
    const up = await plain();
    const heard: unknown[] = [];
    f.hub.subscribeLive((event) => heard.push(event));
    const id = await propose(up, secret);
    expect(await everywhere()).toEqual(['proposals']);
    const {createdAt} = await get(id);
    expect((await send(as('owner'), 'POST', `/api/proposals/${id}/reject`, {})).body).toEqual({ok: true});
    expect(await everywhere()).toEqual([]);
    expect(await get(id)).toEqual({id, pageId: up, kind: 'page', status: 'rejected', sender: {name: 'verification (agent)', app: true, removed: false}, createdAt, decidedAt: expect.any(String)});
    for (const path of [`/api/pages/${up}/proposals`, `/api/pages/${up}/edits`, '/api/pages']) expect(JSON.stringify((await send(as('owner'), 'GET', path)).body)).not.toContain('Xylophone');
    expect(JSON.stringify((await send(as('owner'), 'POST', '/api/ai/search', {query: 'Xylophone'})).body)).not.toMatch(/Xylophone.*Xylophone/);
    expect(JSON.stringify(heard)).not.toContain('Xylophone');
    // It can't be accepted any more, and rejecting it twice is no fault.
    expect((await accept(id, as('owner'), 'x')).status).toBe(409);
    expect((await send(as('owner'), 'POST', `/api/proposals/${id}/reject`, {})).status).toBe(200);
  });

  it('has the text of an accepted one in the page alone, and it can\'t be rejected', async () => {
    const id = await propose(await plain(), secret);
    await accepted(id);
    expect(await everywhere()).not.toContain('proposals');
    expect((await send(as('owner'), 'POST', `/api/proposals/${id}/reject`, {})).status).toBe(409);
  });

  it('keeps what a removed key proposed, and says so', async () => {
    const up = await plain();
    const {id: token, headers} = await f.mint('write');
    const id = await propose(up, page(), headers);
    await f.store.revokeAgentToken(token);
    expect((await get(id)).sender).toEqual({name: 'verification (agent)', app: true, removed: true});
    await accepted(id);
  });

  it('can\'t be changed by any route', async () => {
    const id = await propose(await plain());
    for (const method of ['PUT', 'PATCH', 'DELETE']) for (const path of [`/api/proposals/${id}`, `/api/suggestions/${id}`]) {
      expect((await send(as('owner'), method, path, {status: 'accepted', name: 'x'})).status, `${method} ${path}`).toBe(404);
    }
    expect((await get(id)).status).toBe('open');
  });
});

describe('the files a proposal shows', () => {
  const picture = (id: string) => page({blocks: [{type: 'image', props: {assetId: id}}]} as Partial<ProposalInput>);
  let serial = 0;
  const upload = async (pageId: string, key = as('write-pat')) => {
    const res = await app.request(`/api/assets?pageId=${pageId}&hold=1`, {method: 'POST', headers: {'X-OpenBook-Client': '1', ...key, 'Content-Type': 'application/octet-stream'}, body: `picture ${serial += 1}`});
    expect(res.status).toBe(201);
    return ((await res.json()) as {id: string}).id;
  };
  const sees = async (id: string) => {
    const can: string[] = [];
    for (const who of ['guest', 'reader', 'viewer', 'owner'] as const) if ((await app.request(`/api/assets/${id}`, {headers: as(who)})).status === 200) can.push(who);
    return can;
  };
  const refs = async (id: string) => (await f.db.query<{page_id: string; held: boolean}>('SELECT page_id, held FROM asset_refs WHERE asset_id = $1', [id])).map((row) => [row.page_id, row.held]);

  it('go with the new page, and to nobody who can\'t open it', async () => {
    await libraryDefault('public');
    const up = await plain();
    const file = await upload(up);
    const id = await propose(up, picture(file));
    expect(await sees(file)).toEqual(['viewer', 'owner']);
    const made = await accepted(id);
    expect(await refs(file)).toEqual([[made, false]]);
    expect(await opens(made)).toEqual(['owner']);
    expect(await sees(file)).toEqual(['owner']);
  });

  it('are let go when it is rejected, unless something else waits with them', async () => {
    const up = await plain();
    const file = await upload(up);
    const [one, two] = [await propose(up, picture(file)), await propose(up, picture(file))];
    await send(as('owner'), 'POST', `/api/proposals/${one}/reject`, {});
    expect(await refs(file)).toEqual([[up, true]]);
    await send(as('owner'), 'POST', `/api/proposals/${two}/reject`, {});
    expect(await refs(file)).toEqual([]);
    const other = await upload(up);
    const last = await propose(up, picture(other));
    await f.store.createSuggestion({pageId: up, authorKind: 'ai', authorName: '', kind: 'block-props', target: {}, before: '', after: '', payload: {applyKind: 'append_blocks', pageId: up, blocks: [{type: 'image', props: {assetId: other}}]}} as never);
    await send(as('owner'), 'POST', `/api/proposals/${last}/reject`, {});
    expect(await refs(other)).toEqual([[up, true]]);
  });

  it('stay with the page that had them already, and naming a file gives nobody access to it', async () => {
    const [up, elsewhere] = [await plain(), await plain('restricted')];
    const [had, foreign] = [await f.store.putAssetAndRef(new TextEncoder().encode('had'), 'image/png', up), await f.store.putAssetAndRef(new TextEncoder().encode('foreign'), 'image/png', elsewhere)];
    const made = await accepted(await propose(up, picture(had.id)));
    expect((await refs(had.id)).sort()).toEqual([[up, false], [made, false]].sort());
    const {status, body} = await send(as('write-pat'), 'POST', `/api/pages/${up}/proposals`, picture(foreign.id));
    expect([status, body.error]).toEqual([400, expect.stringContaining(foreign.id)]);
    // Where nothing shows it, only the text names it.
    await accepted(await propose(up, page({blocks: [{type: 'paragraph', text: foreign.id}]} as Partial<ProposalInput>)));
    expect(await refs(foreign.id)).toEqual([[elsewhere, false]]);
  });

  it('have to be uploaded again for a proposal that is sent again', async () => {
    const up = await plain();
    const again = () => app.request(`/api/assets?pageId=${up}&hold=1`, {method: 'POST', headers: {'X-OpenBook-Client': '1', ...as('write-pat'), 'Content-Type': 'application/octet-stream'}, body: 'the same picture'});
    const {id: file} = await (await again()).json() as {id: string};
    const wrong = await propose(up, picture(file));
    await send(as('owner'), 'POST', `/api/proposals/${wrong}/reject`, {});
    const shows: Array<Record<string, unknown>> = [
      {type: 'image', props: {assetId: file}}, {type: 'image', props: {src: `/api/assets/${file}`}}, {type: 'htmlArtifact', props: {assetId: file}},
      // The library's own address, in full: where this was sent, on this computer, and on the web.
      ...['http://localhost', 'http://127.0.0.1:4319', 'http://[::1]:4319', 'https://garden.example', 'HTTPS://Garden.example', '//garden.example'].map((at) => ({type: 'image', props: {src: `${at.replace('HTTPS', 'https')}/api/assets/${file}`}})),
      {type: 'group', children: [{type: 'image', props: {assetId: file}}]}, {type: 'image', props: {assetId: 'photo.png'}},
    ];
    for (const audience of ['garden.example', 'https://garden.example', 'https://Garden.example/']) for (const block of shows) {
      await f.store.updateInstanceConfig({audience});
      const {status, body} = await send(as('write-pat'), 'POST', `/api/pages/${up}/proposals`, page({blocks: [block]} as Partial<ProposalInput>));
      expect([status, body.error], JSON.stringify(block)).toEqual([400, expect.stringMatching(/doesn't have the file .*Upload it to this page again/)]);
    }
    // Another library has files of its own, and they are none of this one's.
    for (const at of ['https://other.example', 'https://garden.example.other.example', 'https://garden.example:8443']) await propose(up, page({blocks: [{type: 'image', props: {src: `${at}/api/assets/${'ab'.repeat(32)}`}}]} as Partial<ProposalInput>));
    await f.store.updateInstanceConfig({audience: undefined});
    expect((await again()).status).toBe(201);
    const made = await accepted(await propose(up, picture(file)));
    expect(await refs(file)).toEqual([[made, false]]);
    expect(await sees(file)).toContain('owner');
  });

  it('are all counted on the card, wherever they are named', async () => {
    const up = await plain();
    const [one, two, three] = [await upload(up), await upload(up), await upload(up)];
    const about = async (...blocks: unknown[]) => {
      const id = await propose(up, page({blocks} as Partial<ProposalInput>));
      const {also} = (await get(id)).shown!;
      await send(as('owner'), 'POST', `/api/proposals/${id}/reject`, {});
      for (const file of [one, two, three]) await f.db.query('INSERT INTO asset_refs (asset_id, page_id, held) VALUES ($1, $2, true) ON CONFLICT DO NOTHING', [file, up]);
      return also;
    };
    const image = (props: Record<string, unknown>) => ({type: 'image', props});
    // The one that a picture or an embed shows is counted as that.
    expect(await about(image({assetId: one}), image({src: `/api/assets/${two}`}))).toEqual([{part: 'image', count: 2}]);
    expect(await about({type: 'htmlArtifact', props: {assetId: one}})).toEqual([{part: 'embed', count: 1}]);
    expect(await about(image({assetId: one, src: `/api/assets/${two}`, alt: three}))).toEqual([{part: 'image', count: 1}, {part: 'file', count: 2}]);
    for (const block of [{type: 'paragraph', text: 'Hello', props: {note: one}}, {type: 'paragraph', text: `See ${one}`}, {type: 'paragraph', text: 'Hello', props: {more: {of: [one]}}}]) {
      expect(await about(block), JSON.stringify(block)).toEqual([{part: 'file', count: 1}]);
    }
    // The library's own web address shows the file. Any other can show something else.
    for (const [address, at, also] of [
      ['garden.example', 'https://garden.example', []], ['https://garden.example', 'https://garden.example', []], ['HTTPS://Garden.example/', '//garden.example', []],
      ['garden.example', 'https://other.example', [{part: 'file', count: 1}]], ['garden.example', 'https://garden.example.other.example', [{part: 'file', count: 1}]],
      ['garden.example', 'http://127.0.0.1:9999', [{part: 'file', count: 1}]], [undefined, 'https://other.example', [{part: 'file', count: 1}]],
    ] as const) {
      await f.store.updateInstanceConfig({audience: address});
      expect(await about(image({src: `${at}/api/assets/${one}`})), `${at}, with ${address}`).toEqual([{part: 'image', count: 1}, ...also]);
    }
    await f.store.updateInstanceConfig({audience: undefined});
    // And they are the ones that go along.
    const made = await accepted(await propose(up, page({blocks: [{type: 'paragraph', text: 'Hello', props: {note: one}}]} as Partial<ProposalInput>)));
    expect(await refs(one)).toEqual([[made, false]]);
    expect((await refs(two)).map(([where]) => where)).toEqual([up]);
  });

  it('are looked at again when one more would go along than was shown', async () => {
    const up = await plain();
    const elsewhere = await plain();
    const {id: file} = await f.store.putAssetAndRef(new TextEncoder().encode('later'), 'image/png', elsewhere);
    const id = await propose(up, page({blocks: [{type: 'paragraph', text: file}]} as Partial<ProposalInput>));
    const {fingerprint, shown} = await get(id);
    expect(shown!.also).toEqual([]);
    await f.store.refAsset(file, up);
    expect((await accept(id, as('owner'), fingerprint)).status).toBe(409);
    expect((await get(id)).shown!.also).toEqual([{part: 'file', count: 1}]);
    await accepted(id);
  });

  it('are kept while it waits, also longer than files that nothing uses', async () => {
    const up = await plain();
    const file = await upload(up);
    const id = await propose(up, picture(file));
    expect((await f.store.gcUnreferencedAssets({graceMs: 0})).ids).not.toContain(file);
    await send(as('owner'), 'POST', `/api/proposals/${id}/reject`, {});
    expect((await f.store.gcUnreferencedAssets({graceMs: 0})).ids).toContain(file);
  });
});

it('says only to those who decide that something was proposed, in the history of a page', async () => {
  const up = await plain('public');
  await f.store.setPageAcl(up, {subject: `${ISS}#reader`, level: 'read'});
  await f.store.setPageAcl(up, {subject: `${ISS}#writer`, level: 'write'});
  await f.store.createComment({pageId: up, authorName: 'me', body: [{t: 'Hello'}]});
  await send(as('viewer'), 'POST', `/api/pages/${up}/comments`, {body: [{t: 'Hello'}]});
  await send(as('owner'), 'POST', `/api/proposals/${await propose(up)}/reject`, {});
  const kinds = async (who: PrincipalClass, query = '') => (await send<Array<{kind: string}>>(as(who), 'GET', `/api/pages/${up}/edits${query}`)).body.map(({kind}) => kind).filter((kind) => kind.startsWith('proposal.')).sort();
  await expect.poll(() => kinds('owner', '?review=1')).toEqual(['proposal.create', 'proposal.reject']);
  expect(await kinds('writer', '?review=1')).toEqual(['proposal.create', 'proposal.reject']);
  expect(await kinds('owner')).toEqual([]);
  for (const who of ['guest', 'stranger', 'viewer', 'reader', 'read-pat', 'write-pat'] as const) for (const query of ['', '?review=1']) expect(await kinds(who, query), who).toEqual([]);
  // Those who read the page go on seeing that it has a comment.
  expect(JSON.stringify((await send(as('reader'), 'GET', `/api/pages/${up}/edits?review=1`)).body)).toContain('comment.create');
});

it('marks a sender who isn\'t signed in, in a library that has no owner yet', async () => {
  const store = new PageStore(await PgliteDb.create('memory://'));
  try {
    await store.migrate();
    await store.updateInstanceConfig({guestAccess: 'write'});
    await store.setSetting('agentApi', {enabled: true});
    const open = createApp(store);
    const ask = async (method: string, path: string, headers: Record<string, string>, body?: unknown) => {
      const res = await open.request(path, {method, headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...headers}, ...(body ? {body: JSON.stringify(body)} : {})});
      expect(res.status, `${method} ${path}`).toBeLessThan(300);
      return res.json();
    };
    const eliot = {'X-OpenBook-Guest-Name': 'Eliot'};
    const {token} = await ask('POST', '/api/agent-tokens', eliot, {name: 'ChatGPT', scope: 'write'}) as {token: string};
    const up = (await store.upsertPage({name: 'Shelf', data: snapshot})).id;
    for (const [headers, sender] of [
      [eliot, {name: 'Eliot (visitor)', visitor: 'Eliot', app: false, removed: false}],
      [{}, {name: 'Visitor', visitor: '', app: false, removed: false}],
      [{Authorization: `Bearer ${token}`}, {name: 'ChatGPT (agent) (visitor)', visitor: 'ChatGPT (agent)', app: true, removed: false}],
    ] as Array<[Record<string, string>, StoredProposal['sender']]>) {
      const {id} = await ask('POST', `/api/pages/${up}/proposals`, headers, page()) as ProposalReceipt;
      expect((await ask('GET', `/api/proposals/${id}`, eliot) as StoredProposal).sender).toEqual(sender);
    }
    // One that says it is an app isn't Eliot, but nobody signed in for it either.
    const {id} = await ask('POST', `/api/pages/${up}/suggestions`, eliot, {
      authorKind: 'ai', authorName: 'Eliot', kind: 'database-op', target: {}, before: '', after: '', payload: {applyKind: 'create_database', title: 'Books', schema: {properties: [], views: []}},
    }) as ProposalReceipt;
    expect((await ask('GET', `/api/proposals/${id}`, eliot) as StoredProposal).sender).toEqual({name: 'Visitor', visitor: '', app: true, removed: false});
  } finally { await store.close(); }
});

describe('databases that waited as suggestions before', () => {
  it('wait as proposals, and what can\'t be read is turned down', async () => {
    const up = await plain();
    const host = await plain();
    const add = async (payload: Record<string, unknown>, status = 'open') => {
      const id = randomUUID();
      await f.db.query(`INSERT INTO suggestions (id, page_id, author_kind, author_name, kind, target, before_text, after_text, status, payload, author_subject, author_verified)
        VALUES ($1, $2, 'ai', 'MCP client', 'database-op', '{}'::jsonb, '', '', $3, $4::jsonb, 'someone', 'pat')`, [id, up, status, JSON.stringify({applyKind: 'create_database', ...payload})]);
      return id;
    };
    const schema = {views: [], properties: [{id: 'a', name: 'State', type: 'select', options: [{id: 'b', label: 'Open'}]}]};
    const waiting = await add({parentId: up, title: 'Books', schema});
    const nameless = await add({parentId: up, title: '', schema});
    const onPage = await add({pageId: up, title: 'Old way', schema});
    const done = await add({parentId: up, title: 'Done', schema}, 'accepted');
    const [oddOne, oddZero] = [await add({pageId: false, parentId: host, title: 'Odd', schema}), await add({pageId: 0, parentId: host, title: 'Odd', schema})];
    const long = await add({parentId: up, title: 'x'.repeat(PROPOSAL_MAX_BYTES + 1), schema});
    const comment = await f.store.createComment({pageId: up, suggestionId: waiting, authorName: 'me', body: [{t: 'Good idea'}]});
    const other = await f.store.createComment({pageId: up, suggestionId: done, authorName: 'me', body: [{t: 'Another'}]});
    await f.db.query('UPDATE suggestions SET author_kind = \'human\', author_verified = \'guest\' WHERE id = $1', [oddOne]);
    // An app that nobody signed in for, and one with a key that a visitor made.
    const [strange, key] = [await add({parentId: up, title: 'Strange', schema}), await add({parentId: up, title: 'Key', schema})];
    await f.db.query('UPDATE suggestions SET author_verified = \'guest\' WHERE id = $1', [strange]);
    await f.db.query('UPDATE suggestions SET author_subject = \'guest:1\' WHERE id = $1', [key]);

    await f.db.query('ALTER TABLE comments DROP COLUMN proposal_id');
    await f.db.query('DROP TABLE proposals');
    await f.db.query('DELETE FROM _migrations WHERE name = \'0047_proposals\'');
    await runMigrations(f.db);

    expect((await f.store.listSuggestions(up)).map(({id, status}) => [id, status]).sort()).toEqual([[nameless, 'rejected'], [onPage, 'open'], [done, 'accepted']].sort());
    const ids = await f.db.query<{id: string; new_id: string}>('SELECT id, new_id FROM proposals');
    expect(ids.map((row) => row.new_id).sort()).toEqual([waiting, oddOne, oddZero, long, strange, key].sort());
    const movedTo = (was: string) => ids.find((row) => row.new_id === was)!.id;
    const {proposals} = (await send<ProposalList>(as('owner'), 'GET', `/api/pages/${up}/proposals`)).body;
    expect(proposals.find(({id}) => id === movedTo(oddOne))!.sender).toEqual({name: 'Visitor', visitor: '', app: false, removed: false});
    for (const each of [strange, key]) expect(proposals.find(({id}) => id === movedTo(each))!.sender).toEqual({name: 'Visitor', visitor: '', app: true, removed: false});
    // Under the page it waits on, not the one its text names.
    expect(await f.store.getPage(await accepted(movedTo(oddZero)))).toMatchObject({parentId: up});
    const moved = proposals.find(({id}) => id === movedTo(waiting))!;
    // What was said about it goes along, for the same people as the proposal.
    expect(moved.comments).toMatchObject([{id: comment.id, authorName: 'me', body: [{t: 'Good idea'}]}]);
    expect(proposals.filter((one) => one.comments)).toEqual([moved]);
    for (const who of ['owner', 'viewer', 'write-pat'] as const) {
      expect((await send<Array<{id: string}>>(as(who), 'GET', `/api/pages/${up}/comments`)).body.map(({id}) => id), who).toEqual([other.id]);
      if (who !== 'owner') expect(JSON.stringify((await send(as(who), 'GET', `/api/pages/${up}/proposals`)).body)).not.toContain('Good idea');
    }
    expect(moved).toMatchObject({kind: 'database', sender: {name: '', app: true, removed: false}, shown: {name: 'Books', columns: [{name: 'State', type: 'select', options: ['Open']}]}});
    // The page id it would have had, so one that exists already isn't made twice.
    expect(await accepted(moved.id)).toBe(waiting);
    expect((await get(moved.id)).comments).toHaveLength(1);
    await send(as('owner'), 'POST', `/api/proposals/${movedTo(oddOne)}/reject`, {});
    expect((await get(movedTo(oddOne))).status).toBe('rejected');
  });
});

it('is in no backup, like suggestions, and goes on waiting when one is put back', async () => {
  const id = await propose(await plain(), page({name: 'Marimba'}));
  const backup = await f.store.exportAll();
  expect(JSON.stringify(backup)).not.toContain('Marimba');
  await f.store.importBundle({version: backup.version, instanceId: backup.instanceId, pages: backup.pages, databases: backup.databases, pageAccess: backup.pageAccess, assets: backup.assets, mode: 'overwrite'});
  expect((await get(id)).shown).toMatchObject({name: 'Marimba'});
  await accepted(id);
});
