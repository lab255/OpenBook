import {expect, it, vi} from 'vitest';
import type {DataClient} from './client.js';
import {writeViaBundle, writeViaCreateApis, type ImportedDoc} from './import.js';
import {Repeat, UsedSince, isFinalAnswer} from './repeat.js';
import {PAGE_TEMPLATES, instantiateTemplate} from './templates.js';

type Thing = {id: string; pageId?: string; of: unknown};

/** A library that makes each thing once per key or id. `next` says what happens to the next
 *  requests: `lost` is stored but never answered, `failed` never arrives. */
function library(...next: ('lost' | 'failed' | 'ok')[]) {
  const things = {page: [] as Thing[], row: [] as Thing[], database: [] as Thing[], comment: [] as Thing[], suggestion: [] as Thing[]};
  const keys: string[] = [];
  const byKey = new Map<string, Thing>();
  const store = async (kind: keyof typeof things, key: string, of: {id?: string; pageId?: string}): Promise<Thing> => {
    const happens = next.shift() ?? 'ok';
    keys.push(key);
    if (happens === 'failed') throw new TypeError('Failed to fetch');
    let thing = byKey.get(key);
    if (!thing) {
      thing = {id: of.id ?? `${kind}-${things[kind].length + 1}`, pageId: of.pageId, of};
      byKey.set(key, thing);
      things[kind].push(thing);
    } else if (taken && (kind === 'comment' || kind === 'suggestion')) throw new Error('OpenBook request failed (409 Conflict): a conflicting record already exists');
    if (happens === 'lost') throw new TypeError('Failed to fetch');
    return thing;
  };
  let taken = false;
  const client = {
    savePage: ({idempotencyKey, ...input}: {idempotencyKey: string}) => store('page', idempotencyKey, input),
    createRow: (_: string, input: object, {idempotencyKey}: {idempotencyKey: string}) => store('row', idempotencyKey, input),
    createDatabase: (input: {id: string}) => store('database', input.id, input),
    createComment: (input: {id: string}) => store('comment', input.id, input),
    createSuggestion: (input: {id: string}) => store('suggestion', input.id, input),
    getPage: async (id: string) => [...things.page, ...things.row].find((thing) => thing.id === id) ?? null,
    getPageDatabase: async (id: string) => things.database.find((thing) => thing.pageId === id) ?? null,
    listPages: async () => things.page,
    updateRow: async () => ({}),
    ledgerInit: async () => ({}),
    ledgerCreateAccount: async ({name}: {name: string}) => ({id: name}),
    ledgerCreateDraft: async () => ({id: 'draft'}),
    ledgerPostTransaction: async () => ({}),
    listComments: async () => things.comment,
    listSuggestions: async () => things.suggestion,
  };
  return {client: client as unknown as DataClient, things, keys, older: () => { taken = true; }, then: (...more: typeof next) => { next.push(...more); }};
}

const makes: Record<string, (client: DataClient, text: string) => Promise<{id: string}>> = {
  page: (client, name) => client.savePage({name, data: {} as never}),
  row: (client, name) => client.createRow('d', {name}),
  database: (client, name) => client.createDatabase({pageId: 'p', name, schema: {} as never}),
  comment: (client, t) => client.createComment({pageId: 'p', body: [{t}]} as never),
  suggestion: (client, after) => client.createSuggestion({pageId: 'p', kind: 'edit', after} as never),
};

it.each(Object.keys(makes).flatMap((kind) => (['lost', 'failed'] as const).map((how) => [kind, how] as const)))('makes one %s when the first try was %s', async (kind, how) => {
  const {client, things, keys} = library(how);
  const repeat = new Repeat();
  await expect(makes[kind](repeat.through(client), 'A')).rejects.toThrow('Failed to fetch');
  const made = await makes[kind](repeat.again().through(client), 'A');
  expect(things[kind as 'page']).toEqual([made]);
  expect(new Set(keys).size).toBe(1);
});

it.each(['comment', 'suggestion'])('takes the %s an older library says it has', async (kind) => {
  const {client, things, older} = library('lost');
  older();
  const repeat = new Repeat();
  await expect(makes[kind](repeat.through(client), 'A')).rejects.toThrow('Failed to fetch');
  expect(await makes[kind](repeat.again().through(client), 'A')).toEqual(things[kind as 'comment'][0]);
});

it('doesn’t take a refusal for a comment that is there', async () => {
  const {client} = library();
  client.createComment = async () => { throw new Error('OpenBook request failed (409 Conflict): a conflicting record already exists'); };
  await expect(makes.comment(new Repeat().through(client), 'A')).rejects.toThrow('409');
});

it('makes another one of what has changed, and two of what is wanted twice', async () => {
  const {client, things, keys} = library('lost');
  const repeat = new Repeat();
  await expect(makes.row(repeat.through(client), 'A')).rejects.toThrow();
  const once = repeat.again().through(client);
  await makes.row(once, 'B');
  await makes.row(once, 'B');
  expect(things.row.map(({of}) => of)).toEqual([{name: 'A'}, {name: 'B'}, {name: 'B'}]);
  expect(new Set(keys).size).toBe(3);
});

it('makes what was deleted since anew', async () => {
  const {client, things} = library('lost');
  const repeat = new Repeat();
  await expect(makes.page(repeat.through(client), 'A')).rejects.toThrow();
  things.page.length = 0;
  const {id} = await makes.page(repeat.again().through(client), 'A');
  expect(things.page.map((page) => page.id)).toEqual([id]);
});

it('sends it again by itself only if asked to, and not after an answer', async () => {
  vi.useFakeTimers();
  try {
    const {client, things, keys, then} = library('lost', 'failed');
    const made = makes.row(new Repeat().through(client, true), 'A');
    await vi.runAllTimersAsync();
    await made;
    expect([things.row.length, keys.length]).toEqual([1, 3]);
    then('failed', 'failed', 'failed');
    const given = expect(makes.row(new Repeat().through(client, true), 'B')).rejects.toThrow('Failed to fetch');
    await vi.runAllTimersAsync();
    await given;
    expect(keys.length).toBe(6);
    const refuse = client.createRow = vi.fn(async () => { throw new Error('OpenBook request failed (403 Forbidden): no'); });
    await expect(makes.row(new Repeat().through(client, true), 'C')).rejects.toThrow('403');
    expect(refuse).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it('knows what a library would say again', () => {
  const answer = (status: string) => isFinalAnswer(new Error(`OpenBook request failed (${status}): x`));
  expect(['400 Bad Request', '403 Forbidden', '409 Conflict'].map(answer)).toEqual([true, true, true]);
  expect(['408 Request Timeout', '429 Too Many Requests', '500 Internal Server Error', '502 Bad Gateway'].map(answer)).toEqual([false, false, false, false]);
  expect(isFinalAnswer(new TypeError('Failed to fetch'))).toBe(false);
});

it('remembers what it found at the first try', async () => {
  const repeat = new Repeat();
  const find = vi.fn().mockResolvedValueOnce('a').mockResolvedValueOnce('b').mockResolvedValue('c');
  expect([await repeat.keep(find), await repeat.keep(find)]).toEqual(['a', 'b']);
  repeat.again();
  expect([await repeat.keep(find), await repeat.keep(find), await repeat.keep(find)]).toEqual(['a', 'b', 'c']);
});

const everyOther = (n: number) => Array.from({length: n}, (_, i) => (i % 2 ? 'ok' as const : 'lost' as const));
const made = ({things}: ReturnType<typeof library>) => Object.fromEntries(Object.entries(things).map(([kind, all]) => [kind, all.length]));

it.each(PAGE_TEMPLATES.map((template) => [template.id, template] as const))('makes the template %s once, whatever gets lost', async (_, template) => {
  vi.useFakeTimers();
  try {
    const clean = library();
    await instantiateTemplate(clean.client, template);
    // It gives up twice: at the first thing, and later on.
    const flaky = library('lost', 'failed', 'failed', 'ok', 'failed', 'failed', 'failed', ...everyOther(200));
    const repeat = new Repeat();
    for (let tries = 0; tries < 3; tries += 1) {
      const going = instantiateTemplate(flaky.client, template, {repeat: repeat.again()}).then(() => true, () => false);
      await vi.runAllTimersAsync();
      if (await going) break;
    }
    expect(made(flaky)).toEqual(made(clean));
  } finally { vi.useRealTimers(); }
});

it('imports everything once, whatever gets lost', async () => {
  vi.useFakeTimers();
  try {
    const schema = {properties: [], views: []} as never;
    const doc = {pages: [{title: 'A', blocks: [], children: [{title: 'B', blocks: []}], database: {schema, rows: [{title: 'One', properties: {}}, {title: 'One', properties: {}}]}}]} as unknown as ImportedDoc;
    const flaky = library('lost', 'ok', 'failed', 'failed', 'failed', ...everyOther(50));
    const repeat = new Repeat();
    const write = async () => {
      const going = writeViaCreateApis(flaky.client, doc, {repeat: repeat.again()}).then(() => true, () => false);
      await vi.runAllTimersAsync();
      return going;
    };
    expect([await write(), await write()]).toEqual([false, true]);
    expect(made(flaky)).toMatchObject({page: 2, database: 1, row: 2});
    expect([...flaky.things.page, ...flaky.things.row].map(({of}) => (of as {name: string}).name)).toEqual(['A', 'B', 'One', 'One']);
  } finally { vi.useRealTimers(); }
});

it('sends a file to import again as it was', async () => {
  vi.useFakeTimers();
  try {
    const sent: unknown[] = [];
    const client = {importLibrary: async (bundle: unknown) => {
      sent.push(bundle);
      if (sent.length === 1) throw new TypeError('Failed to fetch');
      return {idMap: {}, pages: {}, databases: {}};
    }} as never;
    const repeat = new Repeat();
    const doc = {pages: [{id: 'a', title: 'A', blocks: []}]} as unknown as ImportedDoc;
    await expect(writeViaBundle(client, doc, {repeat})).rejects.toThrow();
    vi.advanceTimersByTime(5000);
    await writeViaBundle(client, doc, {repeat: repeat.again()}).catch(() => {});
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  } finally { vi.useRealTimers(); }
});

it.each(['opened', 'changed', 'deleted', 'untouched'])('a template whose page was %s since', async (what) => {
  const {client, things} = library('ok', 'failed', 'failed', 'failed');
  const template = PAGE_TEMPLATES.find(({id}) => id === 'task-board')!;
  vi.useFakeTimers();
  try {
    const repeat = new Repeat();
    const first = expect(instantiateTemplate(client, template, {repeat})).rejects.toThrow('Failed to fetch');
    await vi.runAllTimersAsync();
    await first;
    const {id} = things.page[0];
    if (what === 'changed') Object.assign(things.page[0], {rev: 2});
    if (what === 'deleted') things.page.length = 0;
    const again = instantiateTemplate(client, template, {repeat: repeat.again((page) => what === 'opened' && page === id)});
    if (what !== 'untouched') return void await expect(again).rejects.toBeInstanceOf(UsedSince);
    expect((await again).id).toBe(id);
  } finally { vi.useRealTimers(); }
});
