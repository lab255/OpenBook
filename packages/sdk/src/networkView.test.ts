import {describe, expect, it, vi} from 'vitest';
import {HttpDataClient, isNetworkViewOnly, NETWORK_VIEW_CODE, onNetworkView, onNetworkViewRefusal} from './index.js';

type Sent = {method: string; path: string; headers: Record<string, string>};

/** A library on the network: it refuses a sign-in, a token and every change. */
function library() {
  const sent: Sent[] = [];
  const streams: string[] = [];
  const fetchImpl = vi.fn(async (input: string, init: RequestInit = {}) => {
    const request = {method: init.method ?? 'GET', path: input.replace('http://mac.local:4319', ''), headers: init.headers as Record<string, string>};
    sent.push(request);
    const refused = request.method !== 'GET' || request.path === '/api/trash' || request.headers['X-OpenBook-Identity'] || request.headers.Authorization;
    return refused
      ? Response.json({error: 'View only.', code: NETWORK_VIEW_CODE}, {status: 403})
      : Response.json([]);
  });
  const client = new HttpDataClient('http://mac.local:4319', 'token', {
    fetchImpl: fetchImpl as never,
    getIdentity: () => ({jws: 'a.b.c', guestName: 'Ada'}),
    createLiveSource: (url) => { streams.push(url); return {addEventListener: () => {}, close: () => {}}; },
  });
  return {client, sent, streams};
}

describe('a library that can only be viewed over the network', () => {
  it('is read as a guest once it has refused the sign-in, and says so', async () => {
    const {client, sent, streams} = library();
    const told = vi.fn();
    const stop = onNetworkView(told);
    const unsubscribe = client.subscribePages(() => {});
    expect(streams[0]).toContain('identity=a.b.c');

    expect(await client.listPages()).toEqual([]);
    expect(isNetworkViewOnly(client)).toBe(true);
    expect(told).toHaveBeenCalledTimes(1);
    expect(streams[streams.length - 1]).toBe('http://mac.local:4319/api/live');

    sent.length = 0;
    await client.listPages();
    expect(sent).toHaveLength(1);
    expect(sent[0].headers).not.toHaveProperty('X-OpenBook-Identity');
    expect(sent[0].headers).not.toHaveProperty('Authorization');
    expect(sent[0].headers['X-OpenBook-Guest-Name']).toBe('Ada');
    expect(told).toHaveBeenCalledTimes(1);
    unsubscribe();
    stop();
  });

  it('says that it is not searched instead of finding nothing, and a refused search is no lost change', async () => {
    const {client, sent} = library();
    const refused = vi.fn();
    const stop = onNetworkViewRefusal(refused);
    await expect(client.aiSearch('word')).rejects.toThrow('View only.');
    await expect(client.aiSearch('word')).rejects.toMatchObject({message: expect.stringContaining('can only be viewed'), status: 403, code: NETWORK_VIEW_CODE});
    expect(sent).toHaveLength(1);
    expect(refused).not.toHaveBeenCalled();
    stop();
  });

  it('reports a refused change, which fails and is not sent again', async () => {
    const {client, sent} = library();
    const refused = vi.fn();
    const stop = onNetworkViewRefusal(refused);
    await expect(client.renamePage('p', 'New name')).rejects.toThrow('View only.');
    expect(sent).toHaveLength(1);
    expect(refused).toHaveBeenCalledExactlyOnceWith(client);
    expect(isNetworkViewOnly(client)).toBe(true);
    // Presence is no work of anyone's, and a refused read loses nothing.
    await client.postPageAwareness('p', 'x', 1).catch(() => {});
    await expect(client.listTrash()).rejects.toThrow('View only.');
    expect(refused).toHaveBeenCalledTimes(1);
    stop();
  });

  it('keeps the sign-in after any other refusal', async () => {
    const client = new HttpDataClient('', undefined, {
      fetchImpl: (async () => Response.json({error: 'no'}, {status: 403})) as never,
      getIdentity: () => ({jws: 'a.b.c'}),
    });
    await expect(client.listPages()).rejects.toThrow('no');
    expect(isNetworkViewOnly(client)).toBe(false);
  });
});
