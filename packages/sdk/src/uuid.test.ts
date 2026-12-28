import {afterEach, expect, it, vi} from 'vitest';
import {HttpDataClient} from './client';

afterEach(() => vi.unstubAllGlobals());

it('creates pages at plain http addresses, where browsers have no crypto.randomUUID', async () => {
  const {crypto} = globalThis;
  vi.stubGlobal('crypto', {getRandomValues: crypto.getRandomValues.bind(crypto)});
  const ids: string[] = [];
  const client = new HttpDataClient('', undefined, {fetchImpl: async (_url, init) => {
    ids.push((JSON.parse(String(init?.body)) as {id: string}).id);
    return new Response('{}');
  }});
  await client.savePage({name: 'one', data: {}} as never);
  await client.savePage({name: 'two', data: {}} as never);
  // The server takes only well-formed UUIDs.
  for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(new Set(ids).size).toBe(2);
});
