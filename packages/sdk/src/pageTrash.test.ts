import {expect, test} from 'vitest';
import {HttpDataClient} from './client';
test('R4 page-trash refusal survives the HTTP client as a distinct error', async () => {
  const client = new HttpDataClient('', undefined, {fetchImpl: async () => new Response(JSON.stringify({error: 'page is in trash; restore it before editing', code: 'page-trashed'}), {status: 409})});
  await expect(client.renamePage('p', 'pending')).rejects.toMatchObject({code: 'page-trashed', status: 409});
});
