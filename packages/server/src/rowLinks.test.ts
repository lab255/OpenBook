import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import {API, HttpDataClient, ROW_LINKS_MAX, type DatabaseProperty, type RowLinksInput} from '@book.dev/sdk';
import {accessFixture, ISS, snapshot, type AccessFixture, type PrincipalClass} from './testUtils/accessFixture';

let f: AccessFixture;
let app: ReturnType<AccessFixture['app']>;
beforeAll(async () => { f = await accessFixture(); app = f.app(); }, 60_000);
afterAll(() => f.close());

const NOWHERE = '00000000-0000-4000-8000-000000000000';
interface Tables {tasks: string; goals: string; goalsPage: string; task: string; goal: string; other: string}
let t: Tables;

const table = async (name: string) => {
  const page = await f.store.upsertPage({name, data: snapshot});
  await f.store.setPageVisibility(page.id, 'restricted');
  await f.store.setPageAcl(page.id, {subject: `${ISS}#writer`, level: 'write'});
  await f.store.setPageAcl(page.id, {subject: `${ISS}#reader`, level: 'read'});
  return {page: page.id, id: (await f.store.createDatabase({pageId: page.id, name})).id};
};
/** A row that `writer` can change, unless it says otherwise. */
const row = async (databaseId: string, name: string, writer: 'write' | 'read' | null = 'write', properties: Record<string, unknown> = {}) => {
  const {id} = await f.store.createRow(databaseId, {name, properties});
  await f.store.setPageVisibility(id, 'restricted');
  await f.store.setPageAgentEdits(id, 'direct');
  if (writer) await f.store.setPageAcl(id, {subject: `${ISS}#writer`, level: writer});
  return id;
};
const goalIds: DatabaseProperty = {id: 'p_goals', name: 'Goals', type: 'relation'};
beforeEach(async () => {
  const [tasks, goals] = [await table('Tasks'), await table('Goals')];
  await f.store.updateDatabase(tasks.id, {schema: {views: [], properties: [
    {...goalIds, relationDatabaseId: goals.id, reversePropertyId: 'p_tasks'},
    {id: 'p_before', name: 'Before', type: 'dependency', syncedPropertyId: 'p_after'},
    {id: 'p_after', name: 'After', type: 'dependency', syncedPropertyId: 'p_before'},
    {id: 'p_oneway', name: 'One way', type: 'relation', relationDatabaseId: goals.id},
    {id: 'p_simple', name: 'Simple', type: 'dependency'},
    {id: 'p_text', name: 'Text', type: 'text'},
    {id: 'p_lost', name: 'Lost', type: 'relation', relationDatabaseId: goals.id, reversePropertyId: 'p_gone'},
  ]}});
  await f.store.updateDatabase(goals.id, {schema: {views: [], properties: [
    {id: 'p_tasks', name: 'Tasks', type: 'relation', relationDatabaseId: tasks.id, reversePropertyId: 'p_goals'},
  ]}});
  t = {tasks: tasks.id, goals: goals.id, goalsPage: goals.page, task: await row(tasks.id, 'task'), goal: await row(goals.id, 'goal'), other: await row(goals.id, 'other')};
});

const send = async (who: PrincipalClass, input: unknown, {db = t.tasks, id = t.task} = {}) => {
  const res = await app.request(API.databaseRowLinks(db, id), {
    method: 'POST', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...f.headers[who]}, body: JSON.stringify(input),
  });
  return {status: res.status, body: await res.json() as Record<string, unknown>};
};
const goals = (input: Omit<RowLinksInput, 'propertyId'>): RowLinksInput => ({propertyId: 'p_goals', ...input});
const held = async (id: string) => (await f.store.getPage(id))!.properties;
const all = async () => (await f.db.query('SELECT id, rev, properties, updated_at FROM pages ORDER BY id')).map((page) => JSON.stringify(page));
/** Nothing in the library changes. */
const unchanged = async <T>(run: () => Promise<T>): Promise<T> => {
  const before = await all();
  const result = await run();
  expect((await all()).filter((page) => !before.includes(page))).toEqual([]);
  return result;
};

describe('both ends of a two-way link', () => {
  it('are saved together, and unlinked together', async () => {
    const linked = await send('writer', goals({add: [t.goal, t.other]}));
    expect(linked.status).toBe(200);
    expect(linked.body).toMatchObject({row: {id: t.task, properties: {p_goals: [t.goal, t.other]}}});
    expect((linked.body.linked as {id: string}[]).map(({id}) => id).sort()).toEqual([t.goal, t.other].sort());
    expect(await held(t.goal)).toEqual({p_tasks: [t.task]});
    expect((await send('writer', goals({remove: [t.goal]}))).status).toBe(200);
    expect(await held(t.task)).toEqual({p_goals: [t.other]});
    expect(await held(t.goal)).toEqual({p_tasks: []});
    expect(await held(t.other)).toEqual({p_tasks: [t.task]});
  });

  it('start from what the other row holds now, and leave the rest of it alone', async () => {
    const [mine, theirs] = [t.task, await row(t.tasks, 'second')];
    await f.store.updateRow(t.goals, t.goal, {properties: {note: 'kept', p_tasks: [theirs]}});
    await send('writer', goals({add: [t.goal]}));
    expect(await held(t.goal)).toEqual({note: 'kept', p_tasks: [theirs, mine]});
  });

  it('work for dependencies within one database, also on a row itself', async () => {
    const next = await row(t.tasks, 'next');
    expect((await send('writer', {propertyId: 'p_before', add: [next]})).status).toBe(200);
    expect([await held(t.task), await held(next)]).toEqual([{p_before: [next]}, {p_after: [t.task]}]);
    const self = await send('writer', {propertyId: 'p_before', add: [t.task]});
    expect(self.body).toMatchObject({row: {properties: {p_before: [next, t.task], p_after: [t.task]}}, linked: []});
  });

  it('repair a link that only one of them has', async () => {
    await f.store.updateRow(t.tasks, t.task, {properties: {p_goals: [t.goal]}});
    expect((await send('writer', goals({add: [t.goal]}))).status).toBe(200);
    expect(await held(t.goal)).toEqual({p_tasks: [t.task]});
  });

  it('keep the links that are in a damaged list', async () => {
    const third = await row(t.goals, 'third');
    for (const damaged of [[t.other, null], t.other]) {
      await f.store.updateRow(t.tasks, t.task, {properties: {p_goals: damaged}});
      await f.store.updateRow(t.goals, t.goal, {properties: {p_tasks: [7, third]}});
      expect((await send('writer', goals({add: [t.goal]}))).status).toBe(200);
      expect([await held(t.task), await held(t.goal)]).toEqual([{p_goals: [t.other, t.goal]}, {p_tasks: [third, t.task]}]);
      await f.store.updateRow(t.tasks, t.task, {properties: {p_goals: damaged}});
      expect((await send('writer', goals({remove: [t.other]}))).status).toBe(200);
      expect(await held(t.task)).toEqual({p_goals: []});
    }
  });

  it('don’t need a row that links back already to be changed, also where its list is damaged', async () => {
    const kept = await row(t.goals, 'kept', 'read', {p_tasks: [t.task, null]});
    expect((await send('writer', goals({add: [kept]}))).status).toBe(200);
    expect([await held(t.task), await held(kept)]).toEqual([{p_goals: [kept]}, {p_tasks: [t.task, null]}]);
  });

  it('stay as they are when asked again', async () => {
    for (const links of [goals({add: [t.goal]}), goals({remove: [t.goal]})]) {
      const first = await send('writer', links);
      const edits = (await f.db.query('SELECT 1 FROM edit_log')).length;
      const again = await unchanged(() => send('writer', links));
      expect(again.status).toBe(200);
      expect(again.body).toEqual({row: first.body.row, linked: []});
      expect((await f.db.query('SELECT 1 FROM edit_log')).length).toBe(edits);
    }
  });

  it('get a revision, a line in the history and a live update each, like any edit', async () => {
    const revs = async () => new Map((await f.db.query<{id: string; rev: string}>('SELECT id, rev FROM pages')).map(({id, rev}) => [id, Number(rev)]));
    const seen: string[] = [];
    const stop = [t.tasks, t.goals].map((id) => f.hub.subscribeRows(id, () => seen.push(id)));
    const before = await revs();
    await send('writer', goals({add: [t.goal]}));
    stop.forEach((end) => end());
    const after = await revs();
    for (const id of [t.task, t.goal]) {
      expect(after.get(id)).toBe(before.get(id)! + 1);
      await expect.poll(async () => (await f.db.query<{kind: string}>('SELECT kind FROM edit_log WHERE page_id = $1', [id])).map(({kind}) => kind)).toEqual(['row.update']);
    }
    expect(after.get(t.other)).toBe(before.get(t.other));
    expect(seen.sort()).toEqual([t.tasks, t.goals].sort());
  });
});

describe('neither end is saved', () => {
  it('when a row at the other end can only be read, and it says how many', async () => {
    const [one, two] = [await row(t.goals, 'read', 'read'), await row(t.goals, 'read too', 'read')];
    const {status, body} = await unchanged(() => send('writer', goals({add: [t.goal, one, two]})));
    expect(status).toBe(403);
    expect(body).toMatchObject({code: 'rows-refused', rows: 2});
    await f.store.updateRow(t.tasks, t.task, {properties: {p_goals: [one]}});
    await f.store.updateRow(t.goals, one, {properties: {p_tasks: [t.task]}});
    expect((await unchanged(() => send('writer', goals({remove: [one]})))).body).toMatchObject({code: 'rows-refused', rows: 1});
  });

  it('when the row itself can only be read or not be opened', async () => {
    const [read, closed] = [await row(t.tasks, 'read', 'read'), await row(t.tasks, 'closed', null)];
    expect(await unchanged(() => send('writer', goals({add: [t.goal]}), {id: read}))).toEqual({status: 403, body: {error: 'you do not have write access to this page'}});
    const missing = await send('writer', goals({add: [t.goal]}), {id: NOWHERE});
    expect(await unchanged(() => send('writer', goals({add: [t.goal]}), {id: closed}))).toEqual(missing);
    // A row that is in another database than the address says.
    expect(await unchanged(() => send('writer', goals({add: [t.goal]}), {id: t.goal}))).toEqual(missing);
  });

  it('when a row isn’t in the database at the other end', async () => {
    const page = await f.store.upsertPage({name: 'page', data: snapshot});
    for (const id of [t.task, page.id, t.tasks, 'x', '\u0000']) {
      expect((await unchanged(() => send('owner', goals({add: [t.goal, id]})))).body, id).toMatchObject({code: 'row-not-found'});
    }
  });

  it.each(['p_oneway', 'p_simple', 'p_text', 'p_none'])('by a property without another end: %s', async (propertyId) => {
    expect((await unchanged(() => send('writer', {propertyId, add: [t.goal]})))).toMatchObject({status: 400, body: {code: 'not-two-way'}});
  });

  it('by a request that makes no sense, or names too many rows', async () => {
    const many = Array.from({length: ROW_LINKS_MAX + 1}, () => t.goal);
    for (const input of [null, {}, {propertyId: 1}, {propertyId: 'p_goals', add: 'x'}, {propertyId: 'p_goals', remove: [1]}, goals({add: [t.goal], remove: [t.goal]}), goals({add: many}), goals({remove: many})]) {
      expect((await unchanged(() => send('writer', input))).status).toBe(400);
    }
  });
});

describe('a row that somebody can’t open', () => {
  /** What the server answers for a row that is closed, trashed, in the trash with its database, or was never there. */
  const same = async (links: (id: string) => RowLinksInput) => {
    const closed = await row(t.goals, 'closed', null, {p_tasks: [t.task]});
    const trashed = await row(t.goals, 'trashed');
    await f.store.deletePage(trashed);
    const answers = [];
    for (const id of [NOWHERE, closed, trashed]) {
      await f.store.updateRow(t.tasks, t.task, {properties: {p_goals: [id]}});
      const {status, body} = await send('writer', links(id));
      const {rev, updatedAt, ...rest} = (body.row ?? {}) as Record<string, unknown>;
      void rev; void updatedAt;
      answers.push(JSON.stringify({status, body: {...body, ...(body.row ? {row: rest} : {})}}).replaceAll(id, 'ID'));
    }
    expect(new Set(answers).size, answers.join('\n')).toBe(1);
    expect(await held(closed)).toEqual({p_tasks: [t.task]});
    return JSON.parse(answers[0]!) as {status: number; body: Record<string, unknown>};
  };
  it('is like one that isn’t there when it is linked to', async () => {
    expect(await same((id) => goals({add: [id]}))).toEqual({status: 404, body: {error: 'a row to link to was not found', code: 'row-not-found'}});
  });
  it('is like one that isn’t there when it is unlinked, and is left alone', async () => {
    expect(await same((id) => goals({remove: [id]}))).toMatchObject({status: 200, body: {row: {properties: {p_goals: []}}, linked: []}});
  });
  it('isn’t counted among those that can only be read', async () => {
    const closed = await row(t.goals, 'closed', null);
    const read = await row(t.goals, 'read', 'read');
    expect((await send('writer', goals({add: [read, closed]}))).body).toEqual({error: 'a row to link to was not found', code: 'row-not-found'});
    await f.store.updateRow(t.goals, closed, {properties: {p_tasks: [t.task]}});
    await f.store.updateRow(t.goals, read, {properties: {p_tasks: [t.task]}});
    expect((await send('writer', goals({remove: [read, closed]}))).body).toMatchObject({code: 'rows-refused', rows: 1});
  });
  it('is like one that isn’t there when its whole database is in the trash', async () => {
    await f.store.updateRow(t.tasks, t.task, {properties: {p_goals: [t.goal]}});
    await f.store.deletePage(t.goalsPage);
    expect((await send('writer', goals({add: [t.other]}))).body).toEqual({error: 'a row to link to was not found', code: 'row-not-found'});
    expect((await send('writer', goals({remove: [t.goal]}))).status).toBe(200);
    expect((await held(t.task)).p_goals).toEqual([]);
  });
});

it('saves the one end there is where the other property is gone', async () => {
  const read = await row(t.goals, 'read', 'read');
  expect((await send('writer', {propertyId: 'p_lost', add: [read]})).status).toBe(200);
  expect([await held(t.task), await held(read)]).toEqual([{p_lost: [read]}, {}]);
});

describe('an agent', () => {
  it('links rows that it may edit directly', async () => {
    expect((await send('write-pat', goals({add: [t.goal]}))).status).toBe(200);
    expect(await held(t.goal)).toEqual({p_tasks: [t.task]});
    expect((await unchanged(() => send('read-pat', goals({add: [t.other]})))).status).toBe(403);
  });
  it.each(['task', 'goal'] as const)('that may only suggest at one end changes neither: %s', async (end) => {
    await f.store.setPageAgentEdits(t[end], 'suggest');
    const {status, body} = await unchanged(() => send('write-pat', goals({add: [t.goal]})));
    expect(status).toBe(403);
    expect(body.error).toMatch(/Direct edits are disabled/);
  });
  it('is held to Suggest by the page of the other database', async () => {
    await f.store.setPageAgentEdits(t.goal, 'inherit');
    await f.store.setPageAgentEdits(t.goalsPage, 'suggest');
    expect((await unchanged(() => send('write-pat', goals({add: [t.goal]})))).status).toBe(403);
  });
});

it('leaves the ledger alone', async () => {
  const info = await f.store.ledger.ensureSetup();
  const account = await f.store.ledger.createAccount({name: 'Assets:Links', type: 'asset'});
  const own = await send('owner', {propertyId: 'p_goals', add: [t.goal]}, {db: info.databases!.accounts, id: account.id});
  expect(own.status).toBe(403);
});

it('is told apart from a server that is too old', async () => {
  const client = (fetchImpl: typeof fetch) => new HttpDataClient('http://test', undefined, {fetchImpl});
  const here = client(((url: string, init: RequestInit) => app.request(url, {...init, headers: {...(init.headers as Record<string, string>), 'X-OpenBook-Client': '1', ...f.headers.writer}})) as typeof fetch);
  await expect(here.linkRows(t.tasks, t.task, goals({add: [NOWHERE]}))).rejects.toMatchObject({code: 'row-not-found', status: 404});
  await expect(here.linkRows(t.tasks, NOWHERE, goals({add: [t.goal]}))).rejects.toThrow('page not found');
  await expect(here.linkRows(t.tasks, t.task, goals({add: [t.goal]}))).resolves.toMatchObject({row: {id: t.task}});
  await expect(client((async () => new Response('404 Not Found', {status: 404})) as typeof fetch).linkRows(t.tasks, t.task, goals({}))).resolves.toBeNull();
});
