import {expect, test} from 'vitest';
import {HttpDataClient} from './client';
test('R4 page-trash refusal survives the HTTP client as a distinct error', async () => {
  const client = new HttpDataClient('', undefined, {fetchImpl: async () => new Response(JSON.stringify({error: 'page is in trash; restore it before editing', code: 'page-trashed'}), {status: 409})});
  await expect(client.renamePage('p', 'pending')).rejects.toMatchObject({code: 'page-trashed', status: 409});
});

for (const reason of ['ancestor', 'live-descendant'] as const) {
  test(`Z3 trash refusal preserves ${reason} and its explanation in the HTTP client`, async () => {
    const client = new HttpDataClient('', undefined, {fetchImpl: async () => new Response(JSON.stringify({code: 'trash-blocked', reason}), {status: 409})});
    await expect(client.purgePage('p')).rejects.toMatchObject({code: 'trash-blocked', status: 409, reason});
    await expect(client.purgePage('p')).rejects.toThrow(reason === 'ancestor' ? 'containing page' : 'live page');
  });
}
