import {expect, test} from 'vitest';
import {HttpDataClient} from './client';
test('R4 page-trash refusal survives the HTTP client as a distinct error', async () => {
  const client = new HttpDataClient('', undefined, {fetchImpl: async () => new Response(JSON.stringify({error: 'page is in trash; restore it before editing', code: 'page-trashed'}), {status: 409})});
  await expect(client.renamePage('p', 'pending')).rejects.toMatchObject({code: 'page-trashed', status: 409});
});

for (const reason of ['ancestor', 'live-descendant'] as const) {
  test(`Z3 trash refusal preserves ${reason} and its explanation in the HTTP client`, async () => {
    const client = new HttpDataClient('', undefined, {fetchImpl: async () => new Response(JSON.stringify({code: 'trash-blocked', reason, page: {id: 'live', name: 'Live child'}}), {status: 409})});
    await expect(client.purgePage('p')).rejects.toMatchObject({code: 'trash-blocked', status: 409, reason, page: {id: 'live', name: 'Live child'}});
    await expect(client.purgePage('p')).rejects.toThrow(reason === 'ancestor' ? 'containing page is in trash' : 'contains a live page');
  });
}

test('AA3 containing-page refusal and bulk details survive HTTP without breaking numeric callers', async () => {
  const detail = {purged: 3, blockedCount: 1, blocked: [{id: 'root', name: 'Root'}]};
  const client = new HttpDataClient('', undefined, {fetchImpl: async () => new Response(JSON.stringify(detail))});
  expect(await client.emptyTrash()).toBe(3);
  expect(await client.emptyTrashDetails()).toEqual(detail);
  const blocked = new HttpDataClient('', undefined, {fetchImpl: async () => new Response(JSON.stringify({code: 'page-trashed', containing: true}), {status: 409})});
  await expect(blocked.renamePage('live', 'edit')).rejects.toMatchObject({containing: true, message: 'containing page is in trash; restore it before editing'});
});
