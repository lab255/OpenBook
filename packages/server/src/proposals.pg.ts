/**
 * What waits for a person, with the driver for PostgreSQL: how it sends values isn't how the
 * embedded database gets them. The rules are in proposals.test.ts. Without a server, the driver
 * talks to the embedded database.
 */
import {afterAll, beforeAll, expect, it} from 'vitest';
import {emptyPageSnapshot, type Principal, type ProposalInput} from '@book.dev/sdk';
import type {Db} from './dbCore';
import {externalPgUrl, provisionPostgres} from './ledgerFixtureSeed';
import {PageStore} from './store';
import {socketPostgres} from './testUtils/socketPostgres';

const issuer = 'https://account.book.pub';
const owner: Principal = {kind: 'user', subject: `${issuer}#owner`, issuer, name: 'owner', verifiedVia: 'jws'};
const app: Principal = {...owner, name: 'Connector (agent)', verifiedVia: 'pat'};

const url = externalPgUrl();
let f: {db: Db; destroy: () => Promise<void>};
let store: PageStore;
beforeAll(async () => {
  f = url ? await provisionPostgres(url, 'ob_cwd11_') : await socketPostgres();
  store = new PageStore(f.db);
  await store.migrate();
  await store.updateInstanceConfig({trustedIssuers: [{issuer, jwks: {keys: []}}], ownerSubject: owner.subject});
}, 60_000);
afterAll(() => f.destroy());

let serial = 0;
/** A page that something waits on, with a picture for it. */
const shelf = async () => {
  const {id: up} = await store.upsertPage({name: 'Shelf', data: emptyPageSnapshot()});
  const {id: file} = await store.putAssetAndRef(new TextEncoder().encode(`picture ${serial += 1}`), 'image/png', up, {held: true});
  return {up, file, picture: {type: 'image', props: {assetId: file}}};
};
const propose = async (up: string, input: ProposalInput) => {
  const {id} = await store.proposals.propose(up, input, app);
  expect((await store.proposals.list(up, owner)).proposals).toMatchObject([{id, status: 'open', canAccept: true}]);
  return id;
};
const accept = async (id: string) => {
  const {pageId} = await store.proposals.accept(id, (await store.proposals.get(id, owner)).fingerprint, owner);
  expect(await store.proposals.get(id, owner)).toMatchObject({status: 'accepted', made: {pageId}});
  return pageId;
};
const refs = (file: string) => f.db.query('SELECT page_id, held FROM asset_refs WHERE asset_id = $1', [file]);

it('accepts a page with its picture', async () => {
  const {up, file, picture} = await shelf();
  const id = await propose(up, {kind: 'page', name: 'Plan', blocks: [{type: 'paragraph', text: 'First line'}, picture]});
  expect((await store.proposals.get(id, owner)).shown).toMatchObject({name: 'Plan', lines: ['First line'], also: [{part: 'image', count: 1}]});
  const made = await accept(id);
  expect(await store.getPage(made)).toMatchObject({name: 'Plan', parentId: up, data: {blockdoc: {blocks: [{type: 'paragraph', text: [{t: 'First line'}]}, picture]}}});
  expect(await refs(file)).toEqual([{page_id: made, held: false}]);
});

it('accepts a database', async () => {
  const {up} = await shelf();
  const made = await accept(await propose(up, {kind: 'database', name: 'Books', properties: [{name: 'State', type: 'select', options: ['Read', 'Lent']}]}));
  expect(await store.getPage(made)).toMatchObject({name: 'Books', parentId: up});
  const {schema} = (await store.getDatabaseByPage(made))!;
  expect(schema.properties).toMatchObject([{name: 'State', type: 'select', options: [{label: 'Read'}, {label: 'Lent'}]}]);
});

it('accepts a row with its values', async () => {
  const {up} = await shelf();
  const {id: databaseId} = await store.createDatabase({pageId: up, name: 'Tasks', schema: {views: [], properties: [
    {id: 'p1', name: 'State', type: 'select', options: [{id: 'o1', label: 'Open'}]}, {id: 'p2', name: 'Cost', type: 'number'}, {id: 'p3', name: 'Paid', type: 'checkbox'},
  ]}});
  const made = await accept(await propose(up, {kind: 'row', name: 'Paint', properties: {State: 'Open', Cost: 5, Paid: true}, blocks: [{type: 'paragraph', text: 'Two coats'}]}));
  expect(await store.getPage(made)).toMatchObject({name: 'Paint', databaseId, properties: {p1: 'o1', p2: 5, p3: true}});
});

it('rejects a page with a picture and lets go of both', async () => {
  const {up, file, picture} = await shelf();
  const id = await propose(up, {kind: 'page', name: 'Plan', blocks: [picture]});
  await store.proposals.reject(id, owner);
  expect(await store.proposals.get(id, owner)).not.toHaveProperty('shown');
  expect(await f.db.query('SELECT status, name, content FROM proposals WHERE id = $1', [id])).toEqual([{status: 'rejected', name: null, content: null}]);
  expect(await refs(file)).toEqual([]);
  await expect(store.proposals.propose(up, {kind: 'page', name: 'Plan', blocks: [picture]}, app)).rejects.toMatchObject({status: 400});
});
