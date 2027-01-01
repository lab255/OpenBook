import {createServer, request as httpRequest} from 'node:http';
import type {AddressInfo} from 'node:net';
import {getRequestListener} from '@hono/node-server';
import {DEVICE_MARK_HEADER, DOOR_CALL_HEADER, FORWARDED_HEADER, LOCAL_OWNER_HEADER, localPrincipal, type LibraryDevice} from '@book.dev/sdk';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import * as Y from 'yjs';
import {Awareness, encodeAwarenessUpdate} from 'y-protocols/awareness';
import type {Db} from './dbCore';
import {deviceMayCall, Devices, DEVICE_ROUTES, plainName, type DeviceFor} from './devices';
import {takesMarks} from './deviceRequest';
import {deviceMark, doorCall} from './doorMark';
import {networkView} from './networkView';
import {hostBridgeProof, HOST_BRIDGE_HEADER, requireKey} from './portKey';
import {accessFixture, ISS, snapshot, type AccessFixture} from './testUtils/accessFixture';
import {PageStore} from './store';
import {asDevice, asDoor, DOOR, DOOR_SECRET, keyOf, letDevicesIn, startDoor, throughDoor, type Ask} from './testUtils/deviceFixture';

const OWNER = `${ISS}#owner`;
const KEY = keyOf(77);
const LOCAL = {[LOCAL_OWNER_HEADER]: 'fixture-secret'};
const now = () => Math.floor(Date.now() / 1000);
const text = (words: string) => ({editorjs: {blocks: [{type: 'paragraph', data: {text: words}}]}, values: [], names: []});

let f: AccessFixture;
let app: ReturnType<AccessFixture['app']>;
beforeEach(async () => {
  f = await accessFixture();
  app = f.app({doorSecret: DOOR_SECRET});
  await startDoor(app);
  await f.store.devices.setOwnerHere(OWNER);
});
afterEach(() => f.close());

const json = async (res: Response | Promise<Response>) => [(await res).status, await (await res).json()] as const;
const code = async (res: Response | Promise<Response>) => { const [status, body] = await json(res); return [status, (body as {code?: string}).code]; };
const letIn = async (whom: DeviceFor, key = KEY): Promise<{id: string; ask: Ask}> => {
  const {id} = await f.store.devices.add({key, door: DOOR, name: 'Ben\'s MacBook', for: whom});
  return {id, ask: asDevice(app, key)};
};
const pageAs = async (visibility: 'public' | 'authenticated' | 'members' | 'restricted') => {
  const page = await f.store.upsertPage({name: visibility, data: snapshot});
  await f.store.setPageVisibility(page.id, visibility);
  return page.id;
};
const local = (path: string, init: RequestInit = {}) => app.request(path, {...init, headers: {'X-OpenBook-Client': '1', ...LOCAL, ...init.headers as Record<string, string>}});

describe('what a device may open', () => {
  it('is what whoever uses it may open, and nothing for somebody new but public pages', async () => {
    const pages = {
      public: await pageAs('public'), authenticated: await pageAs('authenticated'), members: await pageAs('members'),
      restricted: await pageAs('restricted'), shared: (await f.page()).id,
    };
    const devices = await letDevicesIn(f.store, app);
    const viewer = await letIn({person: `${ISS}#viewer`});
    const opens = async (ask: Ask) => {
      const read = (await Promise.all(Object.entries(pages).map(async ([name, id]) => (await ask(`/api/pages/${id}`)).status === 200 ? [name] : []))).flat();
      const listed = ((await (await ask('/api/pages')).json()) as Array<{id: string}>).map(({id}) => id);
      expect(Object.entries(pages).filter(([, id]) => listed.includes(id)).map(([name]) => name)).toEqual(read);
      return read.join(' ');
    };
    const signedIn = (who: string): Ask => async (path) => app.request(path, {headers: f.headers[who]});
    expect(await opens(devices['device-me'].request)).toBe('public authenticated members restricted shared');
    expect(await opens(devices['device-admin'].request)).toBe(await opens(signedIn('admin')));
    expect(await opens(viewer.ask)).toBe(await opens(signedIn('viewer')));
    expect(await opens(viewer.ask)).toBe('public authenticated members');
    expect(await opens(devices['device-reader'].request)).toBe('public authenticated shared');
    expect(await opens(devices['device-new'].request)).toBe('public');

    // Sharing with somebody new opens that page to them, and no other.
    await f.store.setPageAcl(pages.restricted, {subject: `device:${devices['device-new'].id}`, level: 'write'});
    expect(await opens(devices['device-new'].request)).toBe('public restricted');
    await f.store.updateInstanceConfig({guestAccess: 'off'});
    expect(await opens(devices['device-new'].request)).toBe('restricted');
    expect(await opens(devices['device-reader'].request)).toBe('public authenticated shared');
  });

  it('follows the person: a role, a share and an account that was only known by its address', async () => {
    await f.store.updateInstanceConfig({emailAuthority: ISS});
    const page = await pageAs('restricted');
    await f.store.setPageAcl(page, {email: 'Ben@example.com', level: 'read'});
    const ben = await letIn({person: 'ben@example.com'});
    const save = () => ben.ask(`/api/pages/${page}`, {method: 'PUT', body: JSON.stringify({name: 'x', data: snapshot})});
    expect([(await ben.ask(`/api/pages/${page}`)).status, (await save()).status]).toEqual([200, 403]);
    // Ben signs in: what is shared with the address moves to the account, and so does the device.
    expect((await app.request(`/api/pages/${page}`, {headers: await f.identity('ben', {email: 'ben@example.com'})})).status).toBe(200);
    expect((await f.store.devices.list(DOOR))[0]).toMatchObject({use: 'person', subject: `${ISS}#ben`, refused: null});
    expect((await ben.ask(`/api/pages/${page}`)).status).toBe(200);
    await f.store.setPageAcl(page, {subject: `${ISS}#ben`, level: 'write'});
    expect((await save()).status).toBe(200);
  });

  it('stays when a page is shared with the person twice, by address and by account', async () => {
    await f.store.updateInstanceConfig({emailAuthority: ISS});
    const page = await pageAs('restricted');
    await f.store.setPageAcl(page, {subject: `${ISS}#ben`, level: 'read'});
    await f.store.setPageAcl(page, {email: 'ben@example.com', level: 'read'});
    const ben = await letIn({person: 'ben@example.com'});
    expect((await app.request(`/api/pages/${page}`, {headers: await f.identity('ben', {email: 'ben@example.com'})})).status).toBe(200);
    expect((await f.store.devices.list(DOOR))[0]).toMatchObject({subject: `${ISS}#ben`, refused: null});
    expect((await ben.ask(`/api/pages/${page}`)).status).toBe(200);
  });

  it('never includes managing the library', async () => {
    const {ask} = await letIn({me: true});
    const page = await pageAs('members');
    for (const [method, path, body] of [
      ['GET', '/api/devices'], ['GET', '/api/access'], ['GET', '/api/export'], ['GET', '/health/../api/access'], ['PUT', '/api/instance', {guestAccess: 'write'}],
      ['POST', `/api/pages/${page}/acl`, {subject: 'x', level: 'read'}], ['PUT', `/api/pages/${page}/visibility`, {visibility: 'public'}], ['GET', '/'], ['OPTIONS', '/api/pages'],
    ] as const) {
      const [status, why] = await code(ask(path, {method, ...(body && {body: JSON.stringify(body)})}));
      expect([403, 401], `${method} ${path}`).toContain(status);
      expect(['device-not-here', 'device-mark'], `${method} ${path}`).toContain(why);
    }
    // Nor letting more people in by moving a page.
    expect(await code(ask(`/api/pages/${page}/move`, {method: 'PUT', body: JSON.stringify({parentId: null, orderedIds: [page], confirm: 'x'})}))).toEqual([403, 'device-not-here']);
    expect(DEVICE_ROUTES.some((route) => route.includes('mcp'))).toBe(false);
    expect([deviceMayCall('GET', '/api/new'), deviceMayCall('POST', '/api/pages/a/b'), deviceMayCall('HEAD', '/api/pages')]).toEqual([false, false, true]);
    expect((await json(ask('/api/instance')))[1]).toMatchObject({ownerSubject: null, localOwner: false});
  });
});

describe('a request with a mark', () => {
  const marked = (path = '/api/pages', method = 'GET') => ({[DEVICE_MARK_HEADER]: deviceMark(DOOR_SECRET, KEY, now(), method, path)});

  it('counts only as the door made it, and only where the app itself asks', async () => {
    await letIn({me: true});
    const ask = (headers: Record<string, string>, env: object | undefined = throughDoor('/api/pages'), path = '/api/pages') => app.request(path, {headers}, env);
    expect((await ask(marked())).status).toBe(200);
    const refused = [401, 'device-mark'];
    const made = deviceMark(new Uint8Array(32), KEY, now(), 'GET', '/api/pages');
    expect(await code(ask({[DEVICE_MARK_HEADER]: made}))).toEqual(refused);
    expect(await code(ask({[DEVICE_MARK_HEADER]: ''}))).toEqual(refused);
    // Right, but on a port for others, on the network, or from outside.
    expect(await code(ask(marked(), {}))).toEqual(refused);
    expect(await code(ask(marked(), {incoming: {url: '/api/pages'}, keyRequired: true}))).toEqual(refused);
    expect(await code(ask(marked(), {incoming: {url: '/api/pages'}, networkView: true}))).toEqual(refused);
    expect(await code(ask(marked(), {door: 'port', incoming: {url: '/api/pages', socket: {remoteAddress: '192.168.1.9', localAddress: '192.168.1.2'}}}))).toEqual(refused);
    // Signed for one address, asked for at another.
    expect(await code(ask(marked('/api/trash')))).toEqual(refused);
    expect(await code(ask(marked('/api/x/../pages'), throughDoor('/api/x/../pages')))).toEqual(refused);
    // No other way to say who is asking goes with it, and none of them counts.
    for (const other of [LOCAL, {[FORWARDED_HEADER]: '1'}, {[HOST_BRIDGE_HEADER]: hostBridgeProof('fixture-secret')}, f.headers.owner, f.headers['write-pat'], {[DOOR_CALL_HEADER]: doorCall(DOOR_SECRET, now(), 'GET', '/api/pages')}]) {
      expect(await code(ask({...marked(), ...other})), Object.keys(other)[0]).toEqual(refused);
    }
    for (const query of ['?identity=x', '?token=x', '?%74oken=x']) {
      expect(await code(ask(marked(`/api/pages${query}`), throughDoor(`/api/pages${query}`), `/api/pages${query}`))).toEqual(refused);
    }
    // Without the secret there is no door, and a mark is still nobody's.
    for (const path of ['/health', '/api/pages', '/api/agent-proof', '/api/mcp', '/']) {
      expect(await code(f.app().request(path, {headers: {...marked(path), ...LOCAL}}, throughDoor(path))), path).toEqual(refused);
      expect(await code(app.request(path, {method: 'OPTIONS', headers: {...marked(path), Origin: 'http://localhost:3000'}})), path).toEqual(refused);
    }
  });

  it('is refused until the door has started, for good reasons afterwards, and by the other ports', async () => {
    const fresh = f.app({doorSecret: DOOR_SECRET});
    await letIn({me: true});
    expect(await code(asDevice(fresh, KEY)('/api/pages'))).toEqual([503, 'door-not-started']);
    expect(await code(asDoor(fresh)('/api/door'))).toEqual([503, 'door-not-started']);
    expect(await code(asDevice(app, keyOf(5))('/api/pages'))).toEqual([401, 'device-unknown']);
    // A copy of the library on another computer: that one's door has another key.
    const {list} = await f.store.devices.state(DOOR);
    await startDoor(fresh, 'e'.repeat(64), list);
    expect(await code(asDevice(fresh, KEY)('/api/pages'))).toEqual([401, 'device-unknown']);
    expect(await code(startDoor(fresh, DOOR, list))).toEqual([409, 'door-started']);
    expect((await asDevice(app, KEY)('/api/pages')).status).toBe(200);
  });
});

describe('access ends', () => {
  const ends: Array<[string, DeviceFor, (id: string) => Promise<unknown>, string, boolean]> = [
    ['with Remove', {me: true}, async (id) => expect((await local(`/api/devices/${id}`, {method: 'DELETE'})).status).toBe(204), '401 device-removed', true],
    ['with the person', {person: `${ISS}#admin`}, async () => f.store.removeMember((await f.store.listMembers()).find(({subject}) => subject === `${ISS}#admin`)!.id), '403 device-person-gone', true],
    ['with the last page shared with them', {person: `${ISS}#writer`}, async () => f.store.removePageAcl(shared, {subject: `${ISS}#writer`}), '403 device-person-gone', true],
    ['when an older version removes the person', {person: `${ISS}#admin`}, () => f.db.query('DELETE FROM members WHERE subject = $1', [`${ISS}#admin`]), '403 device-person-gone', true],
    ['with another owner', {me: true}, () => f.store.repairOwnership(`${ISS}#next`), '403 device-owner-changed', true],
    ['for the person who becomes the owner', {person: `${ISS}#admin`}, () => f.store.repairOwnership(`${ISS}#admin`), '403 device-owner-changed', true],
    ['when who owns the library is written anew', {me: true}, () => f.db.begin(async (tx) => {
      const [{value}] = await tx.query<{value: unknown}>('SELECT value FROM settings WHERE key = \'instance\'');
      await tx.query('DELETE FROM settings WHERE key = \'instance\'');
      await tx.query('INSERT INTO settings (key, value) VALUES (\'instance\', $1::jsonb)', [typeof value === 'string' ? value : JSON.stringify(value)]);
    }), '403 device-owner-changed', true],
    ['while the owner is signed out', {me: true}, async () => expect((await local('/api/instance', {method: 'PUT', body: '{"devicesOwner":null}'})).status).toBe(200), '403 device-owner-signed-out', false],
  ];
  let shared = '';
  it.each(ends)('%s: at the next request, for a change on its way, and on open streams', async (_name, whom, end, refusal, forGood) => {
    shared = (await f.page()).id;
    const {id, ask} = await letIn(whom);
    const live = await ask('/api/live');
    const reader = live.body!.getReader();
    await reader.read();
    // A save whose last part comes after access has ended.
    let finish!: () => void;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"name":"late",'));
        finish = () => { controller.enqueue(new TextEncoder().encode('"data":{}}')); controller.close(); };
      },
    });
    const path = `/api/pages/${shared}`;
    const saving = app.request(new Request(`http://localhost${path}`, {
      method: 'PUT', body, duplex: 'half', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', [DEVICE_MARK_HEADER]: deviceMark(DOOR_SECRET, KEY, now(), 'PUT', path)},
    } as RequestInit), undefined, throughDoor(path));
    await new Promise((resolve) => setTimeout(resolve, 20));

    await end(id);
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const at = Date.now();
    const refused = async (asked: Response | Promise<Response>) => (await code(asked)).join(' ');
    expect(await refused(ask('/api/pages'))).toBe(refusal);
    finish();
    expect(await refused(saving)).toBe(refusal);
    expect(said).not.toHaveBeenCalled();
    said.mockRestore();
    expect((await f.store.getPage(shared))?.name).toBe('restricted-fixture');
    // It breaks off, so that nobody takes what came for everything.
    await expect((async () => { while (!(await reader.read()).done); })()).rejects.toThrow();
    expect(Date.now() - at).toBeLessThan(1000);

    // What brings the person or the owner back doesn't bring the device back.
    await f.store.repairOwnership(OWNER);
    await f.store.devices.setOwnerHere(OWNER);
    if (!(await f.store.listMembers()).some(({subject}) => subject === `${ISS}#admin`)) await f.store.addMember({subject: `${ISS}#admin`, role: 'admin', status: 'active'});
    await f.store.setPageAcl(shared, {subject: `${ISS}#writer`, level: 'write'});
    expect((await ask('/api/pages')).status === 200).toBe(!forGood);
    expect(await f.store.devices.list(DOOR)).toHaveLength(forGood ? 0 : 1);
  });

  it('also with an older copy of the library on the same computer', async () => {
    const door = asDoor(app);
    const {id} = await letIn({me: true});
    const {list} = (await json(door('/api/door')))[1] as {list: string};
    const restart = async (last: string | null) => {
      app = f.app({doorSecret: DOOR_SECRET});
      return (await json(startDoor(app, DOOR, last)))[1] as {open: boolean; code?: string; list: string};
    };
    // Nothing has changed since: it stays.
    expect(await restart(list)).toEqual({open: true, list});
    // The app knows of a later list, or of none.
    const after = await restart('a list from later');
    expect(after).toMatchObject({open: false, code: 'device-none'});
    expect(after.list).not.toBe(list);
    await letIn({me: true});
    expect(await restart(null)).toMatchObject({open: false, code: 'device-none'});
    expect(await f.store.devices.remove(id, DOOR)).toBe(false);
  });
});

/** A database that stops the first transaction at its end, as PostgreSQL does in a circle. */
const stopsOnce = (db: Db): Db => {
  let stopped = false;
  return {query: (...asked) => db.query(...asked), close: () => db.close(), begin: (run, options) => db.begin(async (tx) => {
    const done = await run(tx);
    if (!stopped) { stopped = true; throw Object.assign(new Error('deadlock detected'), {code: '40P01'}); }
    return done;
  }, options)};
};

it('removing a computer, and letting one in, runs again when the database stops it in favour of another change', async () => {
  const devices = () => new Devices(stopsOnce(f.db), (db) => new PageStore(db).getInstanceConfig(), () => undefined);
  const {id} = await devices().add({key: KEY, door: DOOR, name: 'x', for: {me: true}});
  expect(await f.store.devices.list(DOOR)).toHaveLength(1);
  expect(await devices().remove(id, DOOR)).toBe(true);
  expect(await f.store.devices.list(DOOR)).toEqual([]);
});

describe('a change that passed every check before its device was removed', () => {
  /** What devices write that stays. The others change only what is open at the moment. */
  const MOMENTARY = /\/(?:awareness|sync|search|updates)$/;
  const UUID = '0190a2b4-1111-7000-8000-00000000000';
  const text1 = {t: 'x'};
  const routes: Array<[string, (at: Record<string, string>) => [string, unknown]]> = [
    ['POST /api/pages', () => ['/api/pages', {name: 'late', data: snapshot}]],
    ['PUT /api/pages/:id', ({page}) => [`/api/pages/${page}`, {name: 'late', data: text('late')}]],
    ['PATCH /api/pages/:id', ({page}) => [`/api/pages/${page}`, {name: 'late'}]],
    ['DELETE /api/pages/:id', ({page}) => [`/api/pages/${page}`, undefined]],
    ['PATCH /api/pages/:id/properties', ({page}) => [`/api/pages/${page}/properties`, {properties: {note: 'late'}}]],
    ['POST /api/pages/:id/updates/apply', ({page, update}) => [`/api/pages/${page}/updates/apply`, {update}]],
    ['POST /api/pages/:id/versions/:vid/restore', ({page, version}) => [`/api/pages/${page}/versions/${version}/restore`, {}]],
    ['PUT /api/pages/:id/move', ({page, other}) => [`/api/pages/${page}/move`, {parentId: other, orderedIds: [page]}]],
    ['POST /api/pages/:id/restore', ({trashed}) => [`/api/pages/${trashed}/restore`, {}]],
    ['POST /api/assets', ({page}) => [`/api/assets?pageId=${page}`, {data: 'AQID', mime: 'image/png'}]],
    ['POST /api/databases', ({other}) => ['/api/databases', {pageId: other, schema: {properties: [], views: []}}]],
    ['PATCH /api/databases/:id', ({database}) => [`/api/databases/${database}`, {name: 'late', schema: {properties: [], views: []}}]],
    ['DELETE /api/databases/:id', ({database}) => [`/api/databases/${database}`, undefined]],
    ['POST /api/databases/:id/rows', ({database}) => [`/api/databases/${database}/rows`, {name: 'late'}]],
    ['PUT /api/databases/:id/rows/order', ({database, row, row2}) => [`/api/databases/${database}/rows/order`, {orderedIds: [row2, row]}]],
    ['PATCH /api/databases/:id/rows/:rowId', ({database, row}) => [`/api/databases/${database}/rows/${row}`, {name: 'late'}]],
    ['POST /api/databases/:id/rows/:rowId/links', ({database, row, row2}) => [`/api/databases/${database}/rows/${row}/links`, {propertyId: 'before', add: [row2]}]],
    ['POST /api/pages/:pageId/forms/:formId/submissions', ({form}) => [`/api/pages/${form}/forms/form1/submissions`, {key: 'k'.repeat(43), values: {email: 'late@example.com'}, idempotencyKey: `${UUID}1`}]],
    ['POST /api/pages/:pageId/forms/:formId/uploads', ({form}) => [`/api/pages/${form}/forms/form1/uploads`, {key: 'k'.repeat(43), fieldId: 'file', name: 'a.png', mime: 'image/png', data: 'iVBORw0KGgo='}]],
    ['POST /api/pages/:id/comments', ({page}) => [`/api/pages/${page}/comments`, {body: [text1]}]],
    ['DELETE /api/comments/:id', ({comment}) => [`/api/comments/${comment}`, undefined]],
    ['POST /api/pages/:id/suggestions', ({page}) => [`/api/pages/${page}/suggestions`, {authorKind: 'human', authorName: 'x', kind: 'replace-text', target: {}, before: '', after: '', payload: {}}]],
    ['PATCH /api/suggestions/:id', ({suggestion}) => [`/api/suggestions/${suggestion}`, {status: 'rejected'}]],
    ['DELETE /api/suggestions/:id', ({suggestion}) => [`/api/suggestions/${suggestion}`, undefined]],
    ['POST /api/pages/:id/proposals', ({page}) => [`/api/pages/${page}/proposals`, {kind: 'page', name: 'late'}]],
    ['POST /api/proposals/:id/accept', ({proposal, fingerprint}) => [`/api/proposals/${proposal}/accept`, {fingerprint}]],
    ['POST /api/proposals/:id/reject', ({proposal}) => [`/api/proposals/${proposal}/reject`, {}]],
  ];
  const kept = async () => JSON.stringify(await Promise.all(['pages', 'databases', 'comments', 'suggestions', 'proposals', 'assets', 'asset_refs', 'form_uploads', 'page_versions', 'idempotency_responses']
    .map((table) => f.db.query(`SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY 1`))));

  it('isn\'t stored, whatever it is', async () => {
    expect(routes.map(([route]) => route).sort()).toEqual(DEVICE_ROUTES.filter((route) => !route.startsWith('GET ') && !MOMENTARY.test(route)).sort());
    const {store} = f;
    const page = await f.page();
    const schema = {properties: [{id: 'before', name: 'Before', type: 'dependency', syncedPropertyId: 'after'}, {id: 'after', name: 'After', type: 'dependency', syncedPropertyId: 'before'}], views: []};
    const database = await store.createDatabase({pageId: page.id, schema} as never);
    const [row, row2] = [await store.createRow(database.id, {name: '1'}), await store.createRow(database.id, {name: '2'})];
    await store.upsertPage({id: page.id, name: 'kept', data: text('before')});
    await store.upsertPage({id: page.id, name: 'kept', data: text('after')});
    const trashed = await f.page();
    await store.deletePage(trashed.id);
    const form = await f.page();
    const answers = await store.createDatabase({pageId: form.id, schema: {properties: [{id: 'email', name: 'Email', type: 'email'}, {id: 'file', name: 'File', type: 'files'}], views: []}});
    const own = {formId: 'form1', submissionKey: 'k'.repeat(43), enabled: true, databaseId: answers.id};
    const props = {...own, schema: {...own, fields: [{id: 'email', kind: 'email', label: 'Email', required: false, columnId: 'email'}, {id: 'file', kind: 'files', label: 'File', required: false, columnId: 'file'}], confirmation: {message: 'Thanks'}}};
    await store.upsertPage({id: form.id, name: 'form', data: {...snapshot, editor: 'blocks', blockdoc: {v: 1, update: '', blocks: [{id: 'b', type: 'form', props}]}, editorjs: {blocks: [{id: 'b', type: 'form', data: {props, text: ''}}]}} as never});
    const doc = new Y.Doc();
    doc.getMap('late').set('x', 1);
    const suggestion = await store.createSuggestion({pageId: page.id, authorKind: 'human', authorName: 'x', kind: 'replace-text', target: {}, before: '', after: '', payload: {}});
    const proposal = await store.proposals.propose(page.id, {kind: 'page', name: 'p'}, localPrincipal());
    const at = {
      page: page.id, other: (await f.page()).id, trashed: trashed.id, database: database.id, row: row.id, row2: row2.id, form: form.id, suggestion: suggestion.id, proposal: proposal.id,
      comment: (await store.createComment({pageId: page.id, authorName: 'x', body: []})).id, version: (await store.listPageVersions(page.id))[0].id,
      fingerprint: (await store.proposals.get(proposal.id, localPrincipal())).fingerprint!, update: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'),
    };
    doc.destroy();
    const before = await kept();
    const as = PageStore.prototype.as;
    const {id, ask} = await letIn({me: true});
    // With the change about to be made, the device goes first.
    let current = id;
    const going = vi.spyOn(store, 'as').mockImplementation(function (this: PageStore, by) { void store.devices.remove(current, DOOR); return as.call(store, by); });
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      for (const key of [undefined, `${UUID}2`]) {
        for (const [route, call] of key ? routes.slice(0, 3) : routes) {
          const [path, body] = call(at);
          going.mockClear();
          const res = await ask(path, {method: route.split(' ')[0], ...(body !== undefined && {body: JSON.stringify(body)}), ...(key && {headers: {'Idempotency-Key': key}})});
          expect([route, going.mock.calls.length > 0, res.status, await res.clone().text()]).toEqual([route, true, 401, expect.stringContaining('"device-removed"')]);
          expect(await kept(), route).toBe(before);
          current = (await letIn({me: true})).id;
        }
      }
      expect(said).not.toHaveBeenCalled();
    } finally {
      going.mockRestore();
      said.mockRestore();
    }
  }, 60_000);

  it.each([
    ['signed out', () => f.store.devices.setOwnerHere(null), 'device-owner-signed-out'],
    ['changed', () => f.store.repairOwnership(`${ISS}#next`), 'device-owner-signed-out'],
  ])('isn\'t stored either once the owner %s', async (_what, end, refusal) => {
    const page = await f.page();
    await f.store.setPageAcl(page.id, {subject: `${ISS}#writer`, level: 'write'});
    const {ask} = await letIn({person: `${ISS}#writer`});
    const as = PageStore.prototype.as;
    const going = vi.spyOn(f.store, 'as').mockImplementation(function (this: PageStore, by) { void end(); return as.call(f.store, by); });
    try {
      expect(await code(ask(`/api/pages/${page.id}`, {method: 'PUT', body: JSON.stringify({name: 'late', data: snapshot})}))).toEqual([403, refusal]);
    } finally {
      going.mockRestore();
    }
    expect((await f.store.getPage(page.id))?.name).toBe('restricted-fixture');
  });

  it('is no fault of the library, and real ones are still logged', async () => {
    const {ask} = await letIn({me: true});
    const fault = new Error('the disk is full');
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = vi.spyOn(PageStore.prototype, 'upsertPage').mockRejectedValue(fault);
    try {
      expect((await ask('/api/pages', {method: 'POST', body: JSON.stringify({name: 'x', data: snapshot})})).status).toBe(500);
      expect(said).toHaveBeenCalledWith('OpenBook server error:', fault);
    } finally {
      broken.mockRestore();
      said.mockRestore();
    }
  });
});

describe('an answer that isn\'t read', () => {
  it('asks for nothing more, as for HEAD', async () => {
    const {ask} = await letIn({me: true});
    const looks = vi.spyOn(f.store.devices, 'now');
    for (const path of ['/api/pages', '/api/live']) {
      const res = await ask(path, {method: 'HEAD'});
      expect([res.status, res.body]).toEqual([200, null]);
    }
    const unread = await ask('/api/pages');
    looks.mockClear();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(looks).not.toHaveBeenCalled();
    await unread.body!.cancel();
  });
});

it('somebody who signs in for the first time while their computer saves has to save again, and isn\'t removed', async () => {
  const page = await f.page();
  await f.store.setPageAcl(page.id, {email: 'kim@example.com', level: 'write'});
  const {ask} = await letIn({person: 'kim@example.com'});
  const kim = await f.identity('kim', {email: 'kim@example.com', name: 'Kim'});
  const path = `/api/pages/${page.id}`;
  const change = JSON.stringify({name: 'by Kim', data: snapshot});
  let finish!: () => void;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(change.slice(0, 9)));
      finish = () => { controller.enqueue(new TextEncoder().encode(change.slice(9))); controller.close(); };
    },
  });
  const saving = app.request(new Request(`http://localhost${path}`, {
    method: 'PUT', body, duplex: 'half', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', [DEVICE_MARK_HEADER]: deviceMark(DOOR_SECRET, KEY, now(), 'PUT', path)},
  } as RequestInit), undefined, throughDoor(path));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect((await app.request(path, {headers: kim})).status).toBe(200);
  const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  finish();
  const res = await saving;
  expect(said).not.toHaveBeenCalled();
  said.mockRestore();
  expect(res.headers.get('retry-after')).toBe('1');
  expect(await code(res.clone())).toEqual([503, 'device-again']);
  expect((await f.store.getPage(page.id))?.name).toBe('restricted-fixture');
  expect((await ask(path, {method: 'PUT', body: change})).status).toBe(200);
  await vi.waitFor(async () => expect((await f.store.listEdits(page.id))[0]).toMatchObject({authorName: 'Kim', verifiedVia: 'device'}));
});

describe('the door', () => {
  it('answers HEAD no more than GET, with a door and without', async () => {
    for (const one of [app, f.app()]) {
      for (const path of ['/api/door', `/api/door/devices/${KEY}`]) {
        for (const headers of [{}, LOCAL, {[FORWARDED_HEADER]: '1'}] as Array<Record<string, string>>) {
          expect((await one.request(path, {method: 'HEAD', headers}, throughDoor(path))).status).toBe(401);
        }
      }
    }
    expect((await asDoor(app)('/api/door', {method: 'HEAD'})).status).toBe(200);
  });

  it('lets no computer in while the owner is signed out, or there is none', async () => {
    const add = () => asDoor(app)('/api/devices', {method: 'POST', headers: LOCAL, body: JSON.stringify({fingerprint: KEY, name: 'x', for: {me: true}})});
    await f.store.devices.setOwnerHere(null);
    expect(await code(add())).toEqual([403, 'device-owner-signed-out']);
    await f.store.devices.setOwnerHere(`${ISS}#admin`);
    expect(await code(add())).toEqual([403, 'device-owner-signed-out']);
    await f.store.devices.setOwnerHere(OWNER);
    expect(await f.store.devices.list(DOOR)).toEqual([]);
    expect((await add()).status).toBe(201);
  });

  it('lets a computer in only with its own word and the owner\'s, and says who may come in', async () => {
    const door = asDoor(app);
    const add = (whom: unknown, headers: Record<string, string> = LOCAL, key = KEY) =>
      door('/api/devices', {method: 'POST', headers, body: JSON.stringify({fingerprint: key, name: 'Ben\'s \u202eMacBook\n', for: whom})});
    expect((await json(door('/api/door')))[1]).toMatchObject({open: false, code: 'device-none'});
    expect((await json(door(`/api/door/devices/${KEY}`)))[1]).toEqual({state: 'unknown'});
    expect((await add({me: true}, {})).status).toBe(403);
    expect(await code(add({me: true}, {...LOCAL, [FORWARDED_HEADER]: '1'}))).toEqual([401, 'device-mark']);
    const body = JSON.stringify({fingerprint: KEY, name: 'x', for: {me: true}});
    expect(await code(local('/api/devices', {method: 'POST', body}))).toEqual([401, 'device-mark']);
    for (const wrong of [{}, {me: false}, {me: true, new: 'Ann'}, {new: ' '}, {person: 'nobody'}, {person: OWNER}, null, 'me']) expect((await add(wrong)).status, JSON.stringify(wrong)).toBe(400);
    expect((await add({me: true}, LOCAL, 'short')).status).toBe(400);

    const viewer = (await f.store.listMembers()).find(({subject}) => subject === `${ISS}#viewer`)!;
    const [status, {id, list}] = await json(add({person: viewer.id}, {...LOCAL, [HOST_BRIDGE_HEADER]: hostBridgeProof('fixture-secret')})) as unknown as [number, {id: string; list: string}];
    expect(status).toBe(201);
    expect((await json(door('/api/door')))[1]).toEqual({open: true, list});
    expect((await json(door(`/api/door/devices/${KEY}`)))[1]).toEqual({state: 'allowed', id});
    expect((await f.store.devices.list(DOOR))[0]).toMatchObject({id, name: 'Ben\'s MacBook', use: 'person', subject: `${ISS}#viewer`, lastSeenAt: null, active: false});
    await f.store.removeMember(viewer.id);
    expect((await json(door(`/api/door/devices/${KEY}`)))[1]).toEqual({state: 'ended', id});
    // The same computer again is a new one.
    const again = (await json(add({new: 'Ann'})))[1] as unknown as {id: string};
    expect(again.id).not.toBe(id);
    await f.store.devices.remove(again.id, DOOR);
    expect((await json(door(`/api/door/devices/${KEY}`)))[1]).toEqual({state: 'removed', id: again.id});
    // Its calls are for what it asks, and nothing else.
    expect(await code(door('/api/pages'))).toEqual([401, 'device-mark']);
    expect(await code(door('/api/door/start', {method: 'POST', body: 'x'.repeat(5000)}))).toEqual([401, 'device-mark']);
  });

  it('hears who is signed in only from the app, and the library stays closed without', async () => {
    const say = (subject: unknown, headers: Record<string, string>) => app.request('/api/instance', {method: 'PUT', headers: {'X-OpenBook-Client': '1', ...headers}, body: JSON.stringify({devicesOwner: subject})});
    await letIn({me: true});
    await f.store.devices.setOwnerHere(null);
    for (const [subject, headers, status] of [
      [OWNER, f.headers.owner, 403], [OWNER, LOCAL, 403], [OWNER, {...LOCAL, ...f.headers.admin}, 403], [`${ISS}#admin`, {...LOCAL, ...f.headers.admin}, 403],
      [OWNER, {...LOCAL, ...f.headers.owner, [FORWARDED_HEADER]: '1'}, 403], [7, LOCAL, 400],
    ] as const) expect((await say(subject, headers)).status, JSON.stringify([subject, Object.keys(headers)])).toBe(status);
    expect((await json(asDoor(app)('/api/door')))[1]).toMatchObject({open: false, code: 'device-owner-signed-out'});
    expect((await say(OWNER, {...LOCAL, ...f.headers.owner})).status).toBe(200);
    expect((await json(asDoor(app)('/api/door')))[1]).toMatchObject({open: true});
    expect(await f.store.getInstanceConfig()).not.toHaveProperty('devicesOwner');
  });
});

describe('the list of computers', () => {
  it('is for the owner at the computer with the library, and isn\'t there without a door', async () => {
    const {id} = await letIn({me: true});
    await asDevice(app, KEY)('/api/pages');
    const [status, body] = await json(local('/api/devices'));
    expect([status, body]).toMatchObject([200, {door: true, devices: [{id, active: true}]}]);
    expect(JSON.stringify(body)).not.toMatch(new RegExp(`${KEY}|${DOOR}`));
    const summary = async (headers: Record<string, string>, of = app) => ((await json(of.request('/api/access', {headers})))[1] as {devices?: LibraryDevice[]}).devices;
    expect(await summary(LOCAL)).toHaveLength(1);
    for (const who of ['owner', 'admin'] as const) {
      expect(await summary(f.headers[who]), who).toBeUndefined();
      for (const method of ['GET', 'DELETE']) {
        expect((await app.request(method === 'GET' ? '/api/devices' : `/api/devices/${id}`, {method, headers: {'X-OpenBook-Client': '1', ...f.headers[who]}})).status).toBe(403);
      }
    }
    expect((await json(f.app().request('/api/devices', {headers: LOCAL})))[1]).toEqual({door: false});
    expect(await summary(LOCAL, f.app())).toBeUndefined();
  });

  it('shows names as plain text of one line', () => {
    expect(plainName(' a\u0000b\u2066\n c\u200b ')).toBe('a b c');
    expect([...plainName('😀'.repeat(99))]).toHaveLength(60);
    expect(plainName(7)).toBe('');
  });
});

describe('what others see of a device', () => {
  it('is who uses it, or that it was somebody, and never the computer', async () => {
    await local('/api/instance', {method: 'PUT', headers: f.headers.owner, body: JSON.stringify({devicesOwner: OWNER})});
    await f.store.logEdit({pageId: null, author: {kind: 'user', subject: `${ISS}#admin`, issuer: ISS, name: 'Ben Example', verifiedVia: 'jws'}, kind: 'page.update'});
    const page = await pageAs('public');
    await f.store.setPageAgentEdits(page, 'direct');
    const seen: string[] = [];
    for (const [n, [whom, name]] of ([[{me: true}, 'owner'], [{person: `${ISS}#admin`}, 'Ben Example'], [{person: `${ISS}#writer`}, ''], [{new: 'Ann Example'}, '']] as Array<[DeviceFor, string]>).entries()) {
      const {id, ask} = await letIn(whom, keyOf(100 + n));
      for (const who of [`device:${id}`, `${ISS}#writer`]) await f.store.setPageAcl(page, {subject: who, level: 'write'});
      const write = async (path: string, method: string, body: unknown) => expect((await ask(path, {method, body: JSON.stringify(body)})).status, path).toBeLessThan(300);
      await write(`/api/pages/${page}`, 'PUT', {name: `by ${n}`, data: text(`words ${n}`)});
      await write(`/api/pages/${page}/comments`, 'POST', {body: [{type: 'text', text: 'hm'}]});
      await write(`/api/pages/${page}/suggestions`, 'POST', {kind: 'replace-text', target: {}, before: '', after: 'x', payload: {}});
      const doc = new Y.Doc();
      const awareness = new Awareness(doc);
      awareness.setLocalState({user: {name: 'made up'}});
      await write(`/api/pages/${page}/awareness`, 'POST', {update: Buffer.from(encodeAwarenessUpdate(awareness, [doc.clientID])).toString('base64'), clientId: doc.clientID});
      awareness.destroy();
      await vi.waitFor(async () => expect((await f.store.listEdits(page))[0].kind).toBe('suggestion.create'));
      expect((await f.store.listEdits(page))[0]).toMatchObject({authorName: name, assertionKid: null});
      expect((await f.store.listComments(page)).at(-1)).toMatchObject({authorName: name || 'Someone', authorVerified: 'device'});
      seen.push(id, `device:${id}`);
    }
    const shown: string[] = [];
    for (const who of ['guest', 'viewer', 'writer', 'admin']) {
      for (const path of ['', '/edits', '/edits?review=1', '/versions', '/comments', '/suggestions', '/awareness', '/access']) {
        const res = await app.request(`/api/pages/${page}${path}`, {headers: f.headers[who]});
        const body = await res.text();
        shown.push(path === '/awareness' ? (JSON.parse(body) as {updates: string[]}).updates.map((one) => Buffer.from(one, 'base64').toString()).join() : body);
      }
    }
    const all = shown.join('\n');
    expect(all).toContain('Ben Example');
    expect(all).toContain('"via":"device"');
    for (const trace of [...seen, 'MacBook', 'Ann Example', KEY, DOOR]) expect(all, trace).not.toContain(trace);
    // Presence tells people apart by an id. Somebody new has one that stands for nothing.
    expect(new Set([...all.matchAll(/"id":"(device-[^"]+)"/g)].map(([, one]) => one)).size).toBe(1);
  });

  it('is for its own app what whoever uses it may change, and no role', async () => {
    const devices = await Promise.all((Object.entries({me: {me: true}, admin: {person: `${ISS}#admin`}, viewer: {person: `${ISS}#viewer`}, writer: {person: `${ISS}#writer`}, somebody: {new: 'Ann'}}) as Array<[string, DeviceFor]>)
      .map(async ([name, whom], n) => {
        if (name === 'writer') await f.page();
        return [name, (await letIn(whom, keyOf(200 + n))).ask] as const;
      }));
    const page = await f.page();
    await f.store.setPageVisibility(page.id, 'public');
    const expected: Record<string, [boolean, boolean, boolean]> = {me: [true, true, true], admin: [true, true, true], viewer: [false, true, false], writer: [false, false, true], somebody: [false, false, false]};
    for (const [name, ask] of devices) {
      const [everyPage, member, edit] = expected[name];
      const [, info] = await json(ask('/api/instance'));
      expect(info, name).toMatchObject({youRole: null, localOwner: false, device: {everyPage, member}});
      expect((await json(ask(`/api/pages/${page.id}/access`)))[1], name).toEqual({edit});
      // It is what the library then allows.
      expect((await ask('/api/pages', {method: 'POST', body: JSON.stringify({name: 'new', data: snapshot})})).status < 300, name).toBe(everyPage);
      expect((await ask('/api/members')).status, name).toBe(403);
    }
    expect((await json(app.request('/api/instance', {headers: f.headers.owner})))[1]).not.toHaveProperty('device');
  });
});

describe('what stays of a device', () => {
  it('is an entry for each of its edits, also where the change makes none of its own', async () => {
    const page = await f.page();
    const {id, ask} = await letIn({person: `${ISS}#writer`});
    await f.store.setPageAgentEdits(page.id, 'direct');
    const write = async (path: string, method: string, body: unknown) => {
      const before = (await f.store.listEdits()).length;
      const res = await ask(path, {method, body: JSON.stringify(body)});
      expect(res.status, `${method} ${path}`).toBeLessThan(300);
      await vi.waitFor(async () => expect((await f.store.listEdits()).length, path).toBeGreaterThan(before));
      const [last] = await f.db.query('SELECT verified_via, assertion_kid, author_subject FROM edit_log ORDER BY created_at DESC LIMIT 1');
      expect(last).toEqual({verified_via: 'device', assertion_kid: id, author_subject: `${ISS}#writer`});
      return res;
    };
    await write(`/api/pages/${page.id}`, 'PUT', {name: 'saved', data: text('new')});
    await write(`/api/pages/${page.id}/comments`, 'POST', {body: [{type: 'text', text: 'hm'}]});
    await write(`/api/pages/${page.id}/properties`, 'PATCH', {properties: {note: 'x'}});
    await write('/api/assets?pageId=' + page.id, 'POST', {data: 'AQID', mime: 'image/png'});
    const before = (await f.store.listEdits()).length;
    await ask(`/api/pages/${page.id}/awareness`, {method: 'POST', body: '{}'});
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await f.store.listEdits()).toHaveLength(before);
  });

  it('is nothing in a backup or an export', async () => {
    const {id, ask} = await letIn({new: 'Ann Example'});
    const page = await f.page();
    await f.store.setPageAcl(page.id, {subject: `device:${id}`, level: 'write'});
    expect((await ask(`/api/pages/${page.id}`, {method: 'PUT', body: JSON.stringify({name: 'hers', data: text('hello')})})).status).toBe(200);
    await ask(`/api/pages/${page.id}/comments`, {method: 'POST', body: JSON.stringify({body: [{type: 'text', text: 'hm'}]})});
    let whole = '';
    await f.store.exportAllTo(async (chunk) => { whole += chunk; });
    for (const out of [whole, JSON.stringify(await f.store.exportAll()), await (await local('/api/export')).text()]) {
      expect(out).toContain('hello');
      for (const trace of [id, KEY, DOOR, 'device:', 'MacBook', 'Ann Example', 'devicesOwner', 'devicesList']) expect(out, trace).not.toContain(trace);
    }
  });

  it('keeps one answer apart from another person\'s for the same key', async () => {
    const {ask} = await letIn({me: true});
    const key = '0190a2b4-1111-7000-8000-000000000001';
    const body = JSON.stringify({name: 'once', data: snapshot});
    const first = await json(ask('/api/pages', {method: 'POST', body, headers: {'Idempotency-Key': key}}));
    expect((await json(ask('/api/pages', {method: 'POST', body, headers: {'Idempotency-Key': key}})))[1]).toEqual(first[1]);
    const owner = await json(app.request('/api/pages', {method: 'POST', body, headers: {'X-OpenBook-Client': '1', 'Content-Type': 'application/json', 'Idempotency-Key': key, ...f.headers.owner}}));
    expect((owner[1] as {id: string}).id).not.toBe((first[1] as {id: string}).id);
  });
});

describe('over a real connection', () => {
  const serve = async (fetch: typeof app.fetch | ReturnType<typeof takesMarks>) => {
    const server = createServer(getRequestListener(fetch as typeof app.fetch));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const {port} = server.address() as AddressInfo;
    const ask = (target: string, headers: Record<string, string | string[]>, method = 'GET', body?: string) => new Promise<{status: number; body: string; broken: boolean}>((resolve, reject) => {
      const req = httpRequest({port, host: '127.0.0.1', path: target, method, headers}, (res) => {
        let all = '';
        res.on('data', (part: Buffer) => { all += part.toString(); });
        res.on('close', () => resolve({status: res.statusCode!, body: all, broken: !res.complete}));
        res.on('error', () => undefined);
      });
      req.on('error', reject);
      req.end(body);
    });
    return {ask, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); })};
  };
  const mark = (target: string, method = 'GET') => deviceMark(DOOR_SECRET, KEY, now(), method, target);

  it('the port the app uses takes marks, ahead of the key for that port; others don\'t', async () => {
    await letIn({me: true});
    const own = await serve(takesMarks(networkView(requireKey(app.fetch)), 'port'));
    const other = await serve(requireKey(app.fetch));
    try {
      expect((await own.ask('/api/pages', {[DEVICE_MARK_HEADER]: mark('/api/pages')})).status).toBe(200);
      const saved = await own.ask('/api/pages', {[DEVICE_MARK_HEADER]: mark('/api/pages', 'POST'), 'X-OpenBook-Client': '1', 'Content-Type': 'application/json'}, 'POST', JSON.stringify({name: 'made', data: snapshot}));
      expect(saved.status).toBe(201);
      expect(JSON.parse((await own.ask('/api/door', {[DOOR_CALL_HEADER]: doorCall(DOOR_SECRET, now(), 'GET', '/api/door')})).body)).toMatchObject({open: true});
      // Sent twice, or for an address that the routes would read another way.
      expect((await own.ask('/api/pages', {[DEVICE_MARK_HEADER]: [mark('/api/pages'), mark('/api/pages')]})).body).toContain('device-mark');
      expect((await own.ask('/api/trash/../pages', {[DEVICE_MARK_HEADER]: mark('/api/trash/../pages')})).body).toContain('device-mark');
      expect((await other.ask('/api/pages', {[DEVICE_MARK_HEADER]: mark('/api/pages')})).body).toContain('device-mark');
    } finally {
      await Promise.all([own.close(), other.close()]);
    }
  });

  it('an answer that is cut looks broken off', async () => {
    const {id} = await letIn({me: true});
    const own = await serve(takesMarks(app.fetch, 'socket'));
    try {
      const live = own.ask('/api/live', {[DEVICE_MARK_HEADER]: mark('/api/live')});
      await new Promise((resolve) => setTimeout(resolve, 100));
      await f.store.devices.remove(id, DOOR);
      expect(await live).toMatchObject({status: 200, broken: true});
    } finally {
      await own.close();
    }
  });
});
