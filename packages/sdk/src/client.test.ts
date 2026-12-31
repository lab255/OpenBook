import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  HttpDataClient,
  IdentityRejectedError,
  LIVE_OPEN_GRACE_MS,
  LIVE_POLL_AFTER_ERRORS,
  LIVE_POLL_INTERVAL_MS,
  LIVE_RECONNECT_DEBOUNCE_MS,
} from './client';
import {b64uEncodeString} from './forwarding/encoding';
import type {LiveSourceLike} from './client';

/**
 * A hand-driven {@link LiveSourceLike} standing in for `EventSource`: tests fire
 * `open`/`error` explicitly, so the live stream's SSE-vs-poll decision is fully
 * deterministic under fake timers.
 */
class FakeSource implements LiveSourceLike {
  readonly handlers = new Map<string, Array<(e: {data?: string}) => void>>();
  closed = false;

  addEventListener(type: string, handler: (e: {data?: string}) => void): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler);
    this.handlers.set(type, list);
  }

  close(): void {
    this.closed = true;
  }

  emit(type: string, data?: string): void {
    for (const h of this.handlers.get(type) ?? []) h({data});
  }
}

/**
 * An {@link HttpDataClient} whose live source and fetch transport are both fake.
 * `paths` records every request the client makes, so the number of resyncs (each
 * poll/reconnect issues exactly one `GET /api/pages` when only a page-list
 * listener is open) is observable as `paths.length`.
 */
function makeClient() {
  let source: FakeSource | null = null;
  const paths: string[] = [];
  const client = new HttpDataClient('', undefined, {
    fetchImpl: (input: string): Promise<Response> => {
      paths.push(input);
      return Promise.resolve(new Response('[]', {status: 200, headers: {'content-type': 'application/json'}}));
    },
    createLiveSource: () => {
      source = new FakeSource();
      return source;
    },
  });
  return {client, paths, getSource: (): FakeSource => source as FakeSource};
}

describe('LiveStream unlisted-page fallback (UP-2 security round)', () => {
  it('patches list subscribers when a page frame arrives without a following list frame', () => {
    const {client, getSource} = makeClient();
    const lists: Array<Array<{id: string; name: string | null}>> = [];
    const unsub = client.subscribePages((pages) => lists.push(pages));
    getSource().emit('list', JSON.stringify({type: 'list', pages: [{id: 'p1', name: 'Before'}]}));
    getSource().emit('page', JSON.stringify({type: 'page', page: {id: 'p1', name: 'After'}}));
    expect(lists[lists.length - 1]?.[0]?.name).toBe('After');
    unsub();
  });

  it('does not add an unlisted page to list subscribers from a page frame', () => {
    const {client, getSource} = makeClient();
    const lists: Array<Array<{id: string}>> = [];
    const unsub = client.subscribePages((pages) => lists.push(pages));
    getSource().emit('list', JSON.stringify({type: 'list', pages: [{id: 'p1', name: 'Listed'}]}));

    getSource().emit('page', JSON.stringify({type: 'page', page: {id: 'p2', name: 'Private'}}));

    expect(lists).toHaveLength(1);
    expect(lists[0]).toEqual([{id: 'p1', name: 'Listed'}]);
    expect(lists[0]?.some((meta) => meta.id === 'p2')).toBe(false);
    unsub();
  });

  it('does not notify list subscribers when projected page metadata is unchanged', () => {
    const {client, getSource} = makeClient();
    const lists: Array<Array<{id: string}>> = [];
    const unsub = client.subscribePages((pages) => lists.push(pages));
    const meta = {
      id: 'p1', name: 'Same', hostedDatabaseId: null, parentId: null, deletedAt: null,
      updatedAt: '2026-01-01T00:00:00.000Z', icon: null,
    };
    getSource().emit('list', JSON.stringify({type: 'list', pages: [meta]}));

    getSource().emit('page', JSON.stringify({
      type: 'page',
      page: {
        ...meta,
        updatedAt: '2026-01-01T00:00:01.000Z',
        properties: {},
        data: {editorjs: {blocks: [{id: 'autosaved'}]}, values: [], names: []},
      },
    }));

    expect(lists).toHaveLength(1);
    unsub();
  });

  it('patches the fresh list base established by resync', async () => {
    const resynced = {
      id: 'p1', name: 'Resynced', hostedDatabaseId: null, parentId: null, deletedAt: null,
      updatedAt: '2026-01-01T00:00:01.000Z', icon: null,
    };
    let source: FakeSource | null = null;
    const client = new HttpDataClient('', undefined, {
      fetchImpl: () => Promise.resolve(new Response(JSON.stringify([resynced]), {
        status: 200, headers: {'content-type': 'application/json'},
      })),
      createLiveSource: () => (source = new FakeSource()),
    });
    const lists: Array<Array<{id: string; name: string | null}>> = [];
    const unsub = client.subscribePages((pages) => lists.push(pages));
    source!.emit('list', JSON.stringify({type: 'list', pages: [{...resynced, name: 'Stale'}]}));
    source!.emit('error');
    source!.emit('open');
    await vi.waitFor(() => expect(lists[lists.length - 1]?.[0]?.name).toBe('Resynced'));

    source!.emit('page', JSON.stringify({
      type: 'page',
      page: {...resynced, name: 'Patched', updatedAt: '2026-01-01T00:00:02.000Z', properties: {}},
    }));

    expect(lists[lists.length - 1]?.[0]?.name).toBe('Patched');
    unsub();
  });

  it('uses the read-gated per-page SSE only while an open page is absent from the firehose list', () => {
    const sources: Array<{url: string; source: FakeSource}> = [];
    const client = new HttpDataClient('https://remote.example', 'instance-token', {
      fetchImpl: () => Promise.resolve(new Response('[]', {status: 200})),
      getIdentity: () => ({jws: 'visitor-jws'}),
      createLiveSource: (url) => {
        const source = new FakeSource();
        sources.push({url, source});
        return source;
      },
    });
    const pages: string[] = [];
    const deleted: string[] = [];
    const unsubscribe = client.subscribePage('hidden/page', {
      onPage: (page) => pages.push(page.name ?? ''),
      onDeleted: (id) => deleted.push(id),
    });

    expect(sources).toHaveLength(1);
    expect(sources[0].url).toBe(
      'https://remote.example/api/live?token=instance-token&identity=visitor-jws',
    );

    // The filtered firehose list omits this deliberately-opened unlisted page,
    // which starts exactly one direct page stream with the same credentials.
    sources[0].source.emit('list', JSON.stringify({type: 'list', pages: []}));
    expect(sources).toHaveLength(2);
    expect(sources[1].url).toBe(
      'https://remote.example/api/pages/hidden%2Fpage/stream?token=instance-token&identity=visitor-jws',
    );

    sources[1].source.emit('page', JSON.stringify({id: 'hidden/page', name: 'updated'}));
    sources[1].source.emit('deleted', JSON.stringify({id: 'hidden/page'}));
    expect(pages).toEqual(['updated']);
    expect(deleted).toEqual(['hidden/page']);

    // If the page later becomes discoverable, the multiplexed firehose owns it
    // again and the exceptional extra connection is closed.
    sources[0].source.emit(
      'list',
      JSON.stringify({type: 'list', pages: [{id: 'hidden/page', name: 'updated'}]}),
    );
    expect(sources[1].source.closed).toBe(true);

    unsubscribe();
    expect(sources[0].source.closed).toBe(true);
  });
});

describe('LiveStream poll fallback', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('delivers a server rename to an open page listener within one poll interval', async () => {
    vi.useFakeTimers();
    let name = 'Before';
    const page = () => ({
      id: 'p1', name, data: {editorjs: {blocks: []}, values: [], names: []},
      hostedDatabaseId: null, databaseId: null, parentId: null, properties: {}, deletedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: name === 'Before' ? '2026-01-01T00:00:00.000Z' : '2026-01-01T00:00:01.000Z',
    });
    const client = new HttpDataClient('', undefined, {
      fetchImpl: (input: string) => Promise.resolve(new Response(
        JSON.stringify(input === '/api/pages' ? [] : page()),
        {status: 200, headers: {'content-type': 'application/json'}},
      )),
      createLiveSource: () => new FakeSource(),
    });
    const seen: string[] = [];
    const unsub = client.subscribePage('p1', {onPage: (value) => seen.push(value.name ?? '')});

    await vi.advanceTimersByTimeAsync(LIVE_OPEN_GRACE_MS);
    expect(seen).toEqual(['Before']);
    name = 'After';
    await vi.advanceTimersByTimeAsync(LIVE_POLL_INTERVAL_MS);
    expect(seen).toEqual(['Before', 'After']);
    unsub();
  });

  it('falls back to polling when the SSE stream never opens', async () => {
    vi.useFakeTimers();
    const {client, paths} = makeClient();
    const unsub = client.subscribePages(() => {});

    // No polling before the grace window elapses — we still trust pure SSE.
    expect(paths.length).toBe(0);

    // Grace expires without an `open` → enter poll mode with an immediate resync.
    await vi.advanceTimersByTimeAsync(LIVE_OPEN_GRACE_MS);
    expect(paths.length).toBe(1);

    // One resync per interval thereafter.
    await vi.advanceTimersByTimeAsync(LIVE_POLL_INTERVAL_MS);
    expect(paths.length).toBe(2);
    await vi.advanceTimersByTimeAsync(LIVE_POLL_INTERVAL_MS);
    expect(paths.length).toBe(3);

    unsub();
  });

  it('starts polling after repeated pre-open errors without waiting the grace window', async () => {
    vi.useFakeTimers();
    const {client, paths, getSource} = makeClient();
    const unsub = client.subscribePages(() => {});
    const source = getSource();

    // Below the threshold: still waiting on SSE, no polling yet.
    for (let i = 0; i < LIVE_POLL_AFTER_ERRORS - 1; i++) source.emit('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(paths.length).toBe(0);

    // The threshold-th pre-open error trips poll mode early (an immediate resync).
    source.emit('error');
    await vi.advanceTimersByTimeAsync(0);
    expect(paths.length).toBe(1);

    unsub();
  });

  it('never polls once the SSE stream opens, and clears the pending grace timer', async () => {
    vi.useFakeTimers();
    const {client, paths, getSource} = makeClient();
    const unsub = client.subscribePages(() => {});

    // `open` lands inside the grace window → pure SSE, grace timer cleared.
    getSource().emit('open');
    await vi.advanceTimersByTimeAsync(LIVE_OPEN_GRACE_MS + 5 * LIVE_POLL_INTERVAL_MS);
    expect(paths.length).toBe(0);

    unsub();
  });

  it('exits poll mode when the SSE stream finally opens', async () => {
    vi.useFakeTimers();
    const {client, paths, getSource} = makeClient();
    const unsub = client.subscribePages(() => {});

    await vi.advanceTimersByTimeAsync(LIVE_OPEN_GRACE_MS); // → poll mode
    await vi.advanceTimersByTimeAsync(LIVE_POLL_INTERVAL_MS);
    expect(paths.length).toBe(2);

    // SSE recovers: the poll timer is cleared and no further polling happens.
    getSource().emit('open');
    const settled = paths.length;
    await vi.advanceTimersByTimeAsync(5 * LIVE_POLL_INTERVAL_MS);
    expect(paths.length).toBe(settled);

    unsub();
  });

  it('cleans up the source and the poll timer on unsubscribe', async () => {
    vi.useFakeTimers();
    const {client, paths, getSource} = makeClient();
    const unsub = client.subscribePages(() => {});

    await vi.advanceTimersByTimeAsync(LIVE_OPEN_GRACE_MS); // enter poll mode
    const source = getSource();
    expect(source.closed).toBe(false);
    const atUnsub = paths.length;

    unsub();
    expect(source.closed).toBe(true); // EventSource closed

    // Poll timer cleared: no resyncs leak after the last listener is gone.
    await vi.advanceTimersByTimeAsync(10 * LIVE_POLL_INTERVAL_MS);
    expect(paths.length).toBe(atUnsub);

    unsub(); // idempotent
  });
});

/**
 * Collab T7 — the reopen-after-drop reconnect signal that lets the relay/awareness
 * providers re-handshake tightly (rather than waiting out the coarse snapshot resync).
 * Fires only on a genuine reopen (a drop then a fresh `open`), trailing-debounced against
 * a flapping connection, and never in poll-mode — where convergence stays at snapshot-rate.
 */
describe('LiveStream reconnect signal (Collab T7)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires on SSE reopen-after-drop (trailing-debounced), never on the first open', async () => {
    vi.useFakeTimers();
    const {client, getSource} = makeClient();
    let reconnects = 0;
    const unsubContent = client.subscribePages(() => {}); // opens the stream
    const unsubReconnect = client.subscribeReconnect(() => {
      reconnects += 1;
    });
    const source = getSource();

    // First open (no prior error) → the one-shot handshakes cover connect; no reconnect.
    source.emit('open');
    await vi.advanceTimersByTimeAsync(LIVE_RECONNECT_DEBOUNCE_MS + 50);
    expect(reconnects).toBe(0);

    // A drop then a reopen → the reconnect signal fires, but only after it settles.
    source.emit('error');
    source.emit('open');
    expect(reconnects).toBe(0); // trailing-debounced — not synchronous with the reopen
    await vi.advanceTimersByTimeAsync(LIVE_RECONNECT_DEBOUNCE_MS);
    expect(reconnects).toBe(1);

    unsubReconnect();
    unsubContent();
  });

  it('coalesces a flapping reconnect into a single signal (flap-guard)', async () => {
    vi.useFakeTimers();
    const {client, getSource} = makeClient();
    let reconnects = 0;
    const unsubContent = client.subscribePages(() => {});
    const unsubReconnect = client.subscribeReconnect(() => {
      reconnects += 1;
    });
    const source = getSource();
    source.emit('open'); // initial connect

    // Flap: repeated error/open within the debounce window. Each reopen restarts the
    // trailing timer, so nothing fires while it's still flapping.
    for (let i = 0; i < 5; i += 1) {
      source.emit('error');
      source.emit('open');
      await vi.advanceTimersByTimeAsync(LIVE_RECONNECT_DEBOUNCE_MS / 2);
    }
    expect(reconnects).toBe(0);

    // Once it stabilises for the full window, exactly ONE signal fires — not one per flap.
    await vi.advanceTimersByTimeAsync(LIVE_RECONNECT_DEBOUNCE_MS);
    expect(reconnects).toBe(1);

    unsubReconnect();
    unsubContent();
  });

  it('never fires in poll-mode (no live SSE → convergence stays at snapshot-rate)', async () => {
    vi.useFakeTimers();
    const {client} = makeClient();
    let reconnects = 0;
    const unsubContent = client.subscribePages(() => {}); // opens; never emits `open`
    const unsubReconnect = client.subscribeReconnect(() => {
      reconnects += 1;
    });

    // The stream never opens → poll fallback. Poll resyncs must not masquerade as reconnects.
    await vi.advanceTimersByTimeAsync(LIVE_OPEN_GRACE_MS + 5 * LIVE_POLL_INTERVAL_MS);
    expect(reconnects).toBe(0);

    unsubReconnect();
    unsubContent();
  });

  it('stops firing once unsubscribed', async () => {
    vi.useFakeTimers();
    const {client, getSource} = makeClient();
    let reconnects = 0;
    const unsubContent = client.subscribePages(() => {});
    const unsubReconnect = client.subscribeReconnect(() => {
      reconnects += 1;
    });
    const source = getSource();
    source.emit('open');

    source.emit('error');
    source.emit('open');
    await vi.advanceTimersByTimeAsync(LIVE_RECONNECT_DEBOUNCE_MS);
    expect(reconnects).toBe(1);

    unsubReconnect(); // gone
    source.emit('error');
    source.emit('open');
    await vi.advanceTimersByTimeAsync(LIVE_RECONNECT_DEBOUNCE_MS + 50);
    expect(reconnects).toBe(1); // no further signals

    unsubContent();
  });
});

/**
 * Assets A2 — the DataClient asset contract on the HTTP path. Both `putAsset`
 * (upload) and `getAsset` (fetch) go over base64-JSON, DELIBERATELY, so they stay
 * byte-exact on BOTH the web-http and desktop-IPC (`tauriFetch`) transports — the
 * IPC bridge corrupts raw binary bodies. These assert the wire shape + a byte-exact
 * round-trip (including high bytes and a large payload that would overflow a naive
 * `String.fromCharCode(...)` base64 encoder).
 */
describe('HttpDataClient assets (base64-JSON is byte-exact on the http path)', () => {
  const jsonRes = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});

  it('putAsset POSTs base64-JSON to /api/assets?pageId and returns {id}', async () => {
    let captured: {url: string; init?: RequestInit} | null = null;
    const client = new HttpDataClient('https://x', undefined, {
      fetchImpl: (url, init) => {
        captured = {url, init};
        return Promise.resolve(jsonRes({id: 'deadbeef'}, 201));
      },
    });
    const bytes = new Uint8Array([0, 1, 2, 3, 250, 251, 252, 253, 254, 255]);
    const {id} = await client.putAsset(bytes, 'image/png', 'page 1');

    expect(id).toBe('deadbeef');
    expect(captured!.url).toBe('https://x/api/assets?pageId=page%201'); // pageId url-encoded
    expect(captured!.init!.method).toBe('POST');
    const body = JSON.parse(String(captured!.init!.body)) as {data: string; mime: string};
    expect(body.mime).toBe('image/png');
    // The base64 body decodes byte-exact back to the original bytes.
    expect(Array.from(Uint8Array.from(atob(body.data), (c) => c.charCodeAt(0)))).toEqual(Array.from(bytes));
  });

  it('getAsset decodes the base64-JSON variant byte-exact', async () => {
    const bytes = new Uint8Array([9, 8, 7, 0, 255, 128, 64]);
    let seenUrl = '';
    const client = new HttpDataClient('https://x', undefined, {
      fetchImpl: (url) => {
        seenUrl = url;
        return Promise.resolve(
          jsonRes({id: 'abc', mime: 'image/webp', size: bytes.length, data: btoa(String.fromCharCode(...bytes))}),
        );
      },
    });
    const got = await client.getAsset('abc');
    expect(seenUrl).toBe('https://x/api/assets/abc?encoding=base64'); // the byte-safe variant
    expect(got).not.toBeNull();
    expect(got!.mime).toBe('image/webp');
    expect(Array.from(got!.bytes)).toEqual(Array.from(bytes));
  });

  it('takes a file for what it may be opened as, whatever the server calls it', async () => {
    const mimeOf = async (mime: unknown): Promise<string> => (await new HttpDataClient('https://x', undefined, {
      fetchImpl: () => Promise.resolve(jsonRes({id: 'abc', mime, data: ''})),
    }).getAsset('abc'))!.mime;
    for (const mime of ['image/png', 'image/jpeg', 'audio/webm', 'audio/mpeg']) expect(await mimeOf(mime)).toBe(mime);
    expect(await mimeOf('Image/PNG; charset=binary')).toBe('image/png');
    for (const mime of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'image/png\r\ntext/html', 'image/png,text/html', '', undefined]) {
      expect(await mimeOf(mime)).toBe('application/octet-stream');
    }
  });

  it('getAsset returns null on a 404 (missing or read-gated — no oracle)', async () => {
    const client = new HttpDataClient('https://x', undefined, {
      fetchImpl: () => Promise.resolve(jsonRes({error: 'asset not found'}, 404)),
    });
    expect(await client.getAsset('nope')).toBeNull();
  });

  it('round-trips a large payload through a fake in-memory store (chunked base64, no overflow)', async () => {
    // 300 KiB exercises the 32 KiB-chunked encoder; a naive spread would overflow.
    const bytes = new Uint8Array(300 * 1024);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = i % 256;
    const store = new Map<string, {mime: string; data: string}>();
    const client = new HttpDataClient('', undefined, {
      fetchImpl: (_url, init) => {
        if (init?.method === 'POST') {
          const b = JSON.parse(String(init.body)) as {data: string; mime: string};
          store.set('id1', b);
          return Promise.resolve(jsonRes({id: 'id1'}, 201));
        }
        const rec = store.get('id1')!;
        return Promise.resolve(jsonRes({id: 'id1', mime: rec.mime, size: 0, data: rec.data}));
      },
    });
    const {id} = await client.putAsset(bytes, 'image/png', 'p');
    const got = await client.getAsset(id);
    expect(got!.bytes.length).toBe(bytes.length);
    expect(Array.from(got!.bytes)).toEqual(Array.from(bytes)); // byte-exact end to end
  });
});

describe('HttpDataClient.putAsset for a page whose changes are reviewed', () => {
  const upload = async (policy: Response, hold: boolean) => {
    const sent: string[] = [];
    const client = new HttpDataClient('', undefined, {fetchImpl: async (input, init) => {
      sent.push(`${init?.method} ${input}`);
      return init?.method === 'POST' ? Response.json({id: 'a', ...(hold ? {held: true} : {})}, {status: 201}) : policy;
    }});
    const result = await client.putAsset(new Uint8Array([1]), 'image/png', 'p', {hold}).catch((error: Error & {code?: string}) => error);
    return {result, sent};
  };
  const ASKED = 'GET /api/pages/p/agent-edits';

  it('asks the server to hold the file, where it can', async () => {
    const {result, sent} = await upload(Response.json({agentEdits: 'inherit', effective: 'suggest', holdsFiles: true}), true);
    expect(result).toEqual({id: 'a', held: true});
    expect(sent).toEqual([ASKED, 'POST /api/assets?pageId=p&hold=1']);
  });

  it.each([
    ['says nothing about it', () => Response.json({agentEdits: 'inherit', effective: 'suggest'})],
    ['knows no such setting', () => Response.json({error: 'not found'}, {status: 404})],
  ])('sends nothing to an older server, which %s', async (_, policy) => {
    const {result, sent} = await upload(policy(), true);
    expect(result).toMatchObject({name: 'AssetUploadError', code: 'read-only'});
    expect(sent).toEqual([ASKED]);
  });

  it('sends nothing when it could not ask', async () => {
    const {result, sent} = await upload(Response.json({error: 'broken'}, {status: 500}), true);
    expect(result).toMatchObject({message: expect.stringContaining('500')});
    expect(sent).toEqual([ASKED]);
  });

  it('needs none of that where changes apply at once', async () => {
    const {sent} = await upload(Response.json({}), false);
    expect(sent).toEqual(['POST /api/assets?pageId=p']);
  });
});

describe('HttpDataClient form submissions', () => {
  it('stages form files as byte-exact base64 JSON and returns an opaque token', async () => {
    let captured: {url: string; init?: RequestInit} | null = null;
    const result = {token: 'upload-token', name: 'résumé.pdf', size: 4};
    const client = new HttpDataClient('https://x', undefined, {
      fetchImpl: (url, init) => {
        captured = {url, init};
        return Promise.resolve(
          new Response(JSON.stringify(result), {status: 201, headers: {'content-type': 'application/json'}}),
        );
      },
    });

    await expect(client.uploadFormFile('page/id', 'form id', {
      key: 'capability',
      fieldId: 'documents',
      name: 'résumé.pdf',
      mime: 'application/pdf',
      bytes: new Uint8Array([0, 1, 2, 255]),
    })).resolves.toEqual(result);

    expect(captured!.url).toBe('https://x/api/pages/page%2Fid/forms/form%20id/uploads');
    expect(captured!.init!.headers).toMatchObject({
      'Content-Type': 'application/json',
      'X-OpenBook-Client': '1',
    });
    expect(JSON.parse(String(captured!.init!.body))).toEqual({
      key: 'capability',
      fieldId: 'documents',
      name: 'résumé.pdf',
      mime: 'application/pdf',
      data: 'AAEC/w==',
    });
  });

  it('throws a typed status for rejected staged uploads', async () => {
    const client = new HttpDataClient('https://x', undefined, {
      fetchImpl: () => Promise.resolve(new Response(null, {status: 507})),
    });

    await expect(client.uploadFormFile('page', 'form', {
      key: 'capability',
      fieldId: 'documents',
      name: 'full.bin',
      mime: 'application/octet-stream',
      bytes: new Uint8Array([1]),
    })).rejects.toMatchObject({name: 'FormUploadError', status: 507});
  });

  it('POSTs the capability request to the page-scoped form route', async () => {
    let captured: {url: string; init?: RequestInit} | null = null;
    const result = {rowId: 'row-1', submittedAt: '2026-08-12T00:00:00.000Z'};
    const client = new HttpDataClient('https://x', undefined, {
      fetchImpl: (url, init) => {
        captured = {url, init};
        return Promise.resolve(
          new Response(JSON.stringify(result), {status: 201, headers: {'content-type': 'application/json'}}),
        );
      },
    });
    const input = {key: 'capability', values: {email: 'reader@example.com'}, idempotencyKey: 'submission-1'};

    await expect(client.submitForm('page/id', 'form id', input)).resolves.toEqual(result);
    expect(captured!.url).toBe('https://x/api/pages/page%2Fid/forms/form%20id/submissions');
    expect(captured!.init!.method).toBe('POST');
    expect(captured!.init!.headers).toMatchObject({
      'Content-Type': 'application/json',
      'X-OpenBook-Client': '1',
    });
    expect(JSON.parse(String(captured!.init!.body))).toEqual(input);
  });

  it('throws a typed status and validated inline errors for rejected submissions', async () => {
    const client = new HttpDataClient('https://x', undefined, {
      fetchImpl: () => Promise.resolve(new Response(JSON.stringify({
        errors: [
          {fieldId: 'email', code: 'email_format'},
          {fieldId: 'ignored', code: 'not-a-real-code'},
        ],
      }), {status: 400, statusText: 'Bad Request', headers: {'content-type': 'application/json'}})),
    });

    await expect(client.submitForm('page', 'form', {
      key: 'capability',
      values: {email: 'bad'},
      idempotencyKey: 'submission-1',
    })).rejects.toMatchObject({
      name: 'FormSubmissionError',
      status: 400,
      errors: [{fieldId: 'email', code: 'email_format'}],
    });
  });
});

/**
 * The live nav stream bakes the identity into its EventSource URL when it opens
 * (an EventSource can't send headers, so the JWS rides `?identity=`) and can never
 * refresh it afterwards, while one-shot content fetches read the identity fresh
 * per request. So a stale/stronger streamed identity kept the nav list showing
 * page TITLES whose bodies then 401/404'd — the cross-server blank-content bug.
 * The client rebuilds the stream when the identity credential ACTUALLY changes.
 */
describe('LiveStream identity re-mint (cross-server blank pages)', () => {
  function makeIdentityClient() {
    let jws: string | undefined;
    let onChange: (() => void) | null = null;
    const sources: Array<{url: string; source: FakeSource}> = [];
    const client = new HttpDataClient('https://remote.example', undefined, {
      fetchImpl: () => Promise.resolve(new Response('[]', {status: 200, headers: {'content-type': 'application/json'}})),
      createLiveSource: (url) => {
        const source = new FakeSource();
        sources.push({url, source});
        return source;
      },
      getIdentity: () => ({jws}),
      subscribeIdentity: (cb) => {
        onChange = cb;
        return () => void (onChange = null);
      },
    });
    return {
      client,
      sources,
      setIdentity: (v: string | undefined): void => void (jws = v),
      fireChange: (): void => onChange?.(),
    };
  }

  it('rebuilds the stream with the new identity when the credential changes', () => {
    const h = makeIdentityClient();
    h.setIdentity('jws-A');
    const unsub = h.client.subscribePages(() => {});
    expect(h.sources).toHaveLength(1);
    expect(h.sources[0].url).toContain('identity=jws-A');
    h.sources[0].source.emit('open'); // establish the connection

    // The account refreshes the identity to a new JWS → the stream is rebuilt so it
    // can't keep asserting the old one after content fetches move to the new one.
    h.setIdentity('jws-B');
    h.fireChange();
    expect(h.sources[0].source.closed).toBe(true); // old source torn down
    expect(h.sources).toHaveLength(2);
    expect(h.sources[1].url).toContain('identity=jws-B');

    unsub();
  });

  it('does not churn the connection when the credential is unchanged', () => {
    const h = makeIdentityClient();
    h.setIdentity('jws-A');
    const unsub = h.client.subscribePages(() => {});
    h.sources[0].source.emit('open');

    h.fireChange(); // same identity — a no-op set fired the listener
    expect(h.sources).toHaveLength(1);
    expect(h.sources[0].source.closed).toBe(false);

    unsub();
  });

  it('drops the identity from the stream URL when it lapses to guest', () => {
    const h = makeIdentityClient();
    h.setIdentity('jws-A');
    const unsub = h.client.subscribePages(() => {});
    h.sources[0].source.emit('open');

    // The verified identity lapses (refresh cleared it): the rebuilt stream must
    // stop asserting it, so the streamed list degrades to guest in lockstep with
    // the content fetches rather than out-ranking them.
    h.setIdentity(undefined);
    h.fireChange();
    expect(h.sources).toHaveLength(2);
    expect(h.sources[1].url).not.toContain('identity=');

    unsub();
  });

  // An open PAGE that is no longer readable under the new identity must be CLEARED,
  // not left rendered — otherwise account-A's body lingers under account-B until
  // the user navigates. The identity-scoped resync fires `onDeleted` for it.
  function makePageClient(pageStatusFor: (jws: string | undefined) => number) {
    let jws: string | undefined;
    let onChange: (() => void) | null = null;
    const sources: FakeSource[] = [];
    const client = new HttpDataClient('https://remote.example', undefined, {
      fetchImpl: (input: string): Promise<Response> => {
        if (input.includes('/api/pages/')) {
          const status = pageStatusFor(jws);
          const body = status === 200 ? JSON.stringify({id: 'p1', name: 'x', data: {}, updatedAt: 't'}) : '{}';
          return Promise.resolve(new Response(body, {status, headers: {'content-type': 'application/json'}}));
        }
        return Promise.resolve(new Response('[]', {status: 200, headers: {'content-type': 'application/json'}}));
      },
      createLiveSource: () => {
        const source = new FakeSource();
        sources.push(source);
        return source;
      },
      getIdentity: () => ({jws}),
      subscribeIdentity: (cb) => {
        onChange = cb;
        return () => void (onChange = null);
      },
    });
    return {
      client,
      sources,
      setIdentity: (v: string | undefined): void => void (jws = v),
      fireChange: (): void => onChange?.(),
    };
  }

  it('clears an open page that is unreadable under the new identity (drops stale content)', async () => {
    // p1 reads under jws-A, is hidden (404) under jws-B.
    const h = makePageClient((jws) => (jws === 'jws-A' ? 200 : 404));
    h.setIdentity('jws-A');
    const deleted: string[] = [];
    const unsub = h.client.subscribePage('p1', {onPage: () => {}, onDeleted: (id) => deleted.push(id)});
    h.sources[0].emit('open');

    // Identity lapses/switches to B → the identity-scoped resync finds p1 now 404 and
    // clears it (never leaving A's body under B).
    h.setIdentity('jws-B');
    h.fireChange();
    await vi.waitFor(() => expect(deleted).toContain('p1'));

    unsub();
  });

  it('a transient reconnect resync does NOT clear a briefly-failing page (only a credential change does)', async () => {
    // The page 200s under the (unchanged) identity, then briefly 404s during a
    // server restart. A reconnect resync must NOT treat that as a loss of access.
    let status = 200;
    const h = makePageClient(() => status);
    h.setIdentity('jws-A');
    const deleted: string[] = [];
    const unsub = h.client.subscribePage('p1', {onPage: () => {}, onDeleted: (id) => deleted.push(id)});
    h.sources[0].emit('open');

    status = 404; // server momentarily can't serve
    h.sources[0].emit('error'); // a drop…
    h.sources[0].emit('open'); // …then reopen → reconnect resync (clearUnreadable=false)
    await new Promise((r) => setTimeout(r, 20));
    expect(deleted).toHaveLength(0); // stale content kept; the next event heals it

    unsub();
  });
});

/**
 * `getPage` must tell a REJECTED identity (401) from a page that's genuinely gone
 * or hidden (404): 404 → an empty document, 401 → an auth error a caller surfaces
 * as re-auth. Collapsing 401 into "no content" is what rendered a blank page when
 * a remote-server identity lapsed.
 */
describe('HttpDataClient.getPage — 401 vs 404', () => {
  it('returns null on 404 (gone or hidden from this principal)', async () => {
    const client = new HttpDataClient('https://x', undefined, {
      fetchImpl: () => Promise.resolve(new Response('{}', {status: 404, headers: {'content-type': 'application/json'}})),
    });
    await expect(client.getPage('p1')).resolves.toBeNull();
  });

  it('throws IdentityRejectedError on 401 (auth problem, not empty content)', async () => {
    const client = new HttpDataClient('https://x', undefined, {
      fetchImpl: () =>
        Promise.resolve(
          new Response(JSON.stringify({error: 'identity rejected: expired'}), {
            status: 401,
            headers: {'content-type': 'application/json'},
          }),
        ),
    });
    await expect(client.getPage('p1')).rejects.toBeInstanceOf(IdentityRejectedError);
    await expect(client.getPage('p1')).rejects.toMatchObject({status: 401});
  });
});

describe('stored-page delta support', () => {
  it('returns unavailable on old servers without attempting a page write', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toBe('/health');
      return new Response('ok');
    });
    const client = new HttpDataClient('', undefined, {fetchImpl});
    expect(await client.applyPageUpdate('p', 'AA==', 1)).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe('/health');
  });

  it('doesn’t send a stored update as somebody else who signed in meanwhile', async () => {
    let jws = 'first';
    const fetchImpl = vi.fn(async () => { jws = 'second'; return new Response('ok', {headers: {'X-OpenBook-Stored-Updates': '1'}}); });
    const client = new HttpDataClient('', undefined, {fetchImpl, getIdentity: () => ({jws})});
    expect(await client.applyPageUpdate('p', 'AA==', 1)).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([403, 404, 500])('propagates HTTP %s after support is advertised', async (status) => {
    const fetchImpl = vi.fn(async (url: string) => url.endsWith('/health')
      ? new Response('ok', {headers: {'X-OpenBook-Stored-Updates': '1'}})
      : new Response(JSON.stringify({error: 'failed'}), {status}));
    const client = new HttpDataClient('', undefined, {fetchImpl});
    await expect(client.applyPageUpdate('p', 'AA==', 1)).rejects.toThrow(String(status));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

it('acknowledges a durable 204 without expecting a JSON body', async () => {
  const client = new HttpDataClient('', undefined, {fetchImpl: async (url) => url.endsWith('/health')
    ? new Response('ok', {headers: {'X-OpenBook-Stored-Updates': '1'}})
    : new Response(null, {status: 204})});
  expect(await client.applyPageUpdate('p', 'AA==', 1)).toBe(true);
});

it('guards collaborative tool edits only on revisioned reads and keys each attempt separately', async () => {
  const {updateDatabaseTool} = await import('./databaseTools');
  const writes: RequestInit[] = [];
  let rev: number | undefined;
  const client = new HttpDataClient('http://localhost', undefined, {fetchImpl: async (_url, init) => {
    if (init?.method === 'PATCH') writes.push(init);
    return Response.json({id: 'db', rev});
  }});
  await updateDatabaseTool(client, {pageId: 'host', name: 'Legacy'});
  rev = 1;
  await updateDatabaseTool(client, {pageId: 'host', name: 'First'});
  rev = 2;
  await updateDatabaseTool(client, {pageId: 'host', name: 'Second'});
  expect(writes.map((w) => JSON.parse(String(w.body)))).toEqual([
    {name: 'Legacy'}, {name: 'First', expectedRev: 1}, {name: 'Second', expectedRev: 2},
  ]);
  const keys = writes.map((w) => new Headers(w.headers).get('Idempotency-Key'));
  expect(keys[0]).toBeNull();
  expect(keys[1]).toBeTruthy();
  expect(keys[2]).toBeTruthy();
  expect(keys[1]).not.toBe(keys[2]);
});

it('isolates reply IDs and stops listening after a reply finishes', async () => {
  const posts: Array<{replyId: string} & Record<string, unknown>> = [];
  const answer = {asksFirst: true, approvalId: 'request-1', denied: true};
  const client = new HttpDataClient('', undefined, {fetchImpl: async (_, init) => {
    posts.push(JSON.parse(String(init?.body)));
    return new Response('data: {"done":true}\n\n');
  }});
  for (let i = 0; i < 2; i++) {
    const controller = new AbortController();
    await client.agentChat([{role: 'user', content: 'go'}], () => {}, {signal: controller.signal, ...answer});
    controller.abort();
  }
  expect(posts).toHaveLength(2);
  expect(posts[0]).toMatchObject(answer);
  expect(posts[0].replyId).toMatch(/^[a-f0-9]{64}$/);
  expect(posts[1].replyId).not.toBe(posts[0].replyId);
});

it.each(['refresh', 'switch', 'audience', 'disposed', 'truncated'])('cancels a broken reply with the right session (%s)', async mode => {
  const token = (sub: string, aud: string, exp: number) =>
    ['{}', JSON.stringify({iss: 'issuer', sub, aud, exp}), 'x'].map(b64uEncodeString).join('.');
  const original = token('ada', 'library', 1);
  const updated = token(mode === 'switch' ? 'other' : 'ada', mode === 'audience' ? 'other' : 'library', 4e9);
  let jws = original;
  const posts: RequestInit[] = [];
  const client = new HttpDataClient('https://library.test', undefined, {
    getIdentity: () => ({jws}),
    fetchImpl: async (_, init = {}) => {
      posts.push(init);
      if (init.keepalive) return new Response();
      jws = updated;
      if (mode === 'disposed') client.dispose();
      if (mode === 'truncated') return new Response('data: {"type":"token","text":"hi"}\n\n');
      throw new Error('offline');
    },
  });
  const controller = new AbortController();
  await expect(client.agentChat([{role: 'user', content: 'go'}], () => {}, {signal: controller.signal}))
    .rejects.toThrow(mode === 'truncated' ? 'Connection closed' : 'offline');
  controller.abort();
  expect(posts).toHaveLength(2);
  expect(JSON.parse(String(posts[1].body)).cancelReplyId).toBe(JSON.parse(String(posts[0].body)).replyId);
  expect(new Headers(posts[1].headers).get('X-OpenBook-Identity')).toBe(['refresh', 'truncated'].includes(mode) ? updated : original);
});

it('lets a change outlive the page while the browser allows it, and never a read', async () => {
  const lasting: (boolean | undefined)[] = [];
  let answer!: () => void;
  const answered = new Promise<void>(resolve => { answer = resolve; });
  const client = new HttpDataClient('', undefined, {fetchImpl: async (_url, init) => {
    lasting.push(init?.keepalive);
    await answered;
    return Response.json({});
  }});
  const title = (name: string) => client.renamePage('p', name);
  const first = [title('a'), title('é'.repeat(25_000)), title('b'.repeat(20_000)), client.listPages()];
  expect(lasting).toEqual([true, true, undefined, undefined]); // 64 KB at a time, in bytes.
  answer();
  await Promise.all(first);
  await title('b'.repeat(20_000));
  expect(lasting[lasting.length - 1]).toBe(true);
  lasting.length = 0;
  await Promise.all(Array.from({length: 12}, () => title('c')));
  expect(lasting.filter(Boolean)).toHaveLength(9); // Too many at once, and the browser refuses them.
});

describe('HttpDataClient.getMyPageAccess', () => {
  const answers = (replies: Record<string, () => Response>) => {
    const asked: string[] = [];
    const client = new HttpDataClient('', undefined, {
      fetchImpl: async (input) => {
        asked.push(String(input));
        return (replies[String(input)] ?? (() => new Response('', {status: 500})))();
      },
    });
    return {client, asked};
  };
  const json = (value: unknown, status = 200) => () => new Response(JSON.stringify(value), {status, headers: {'Content-Type': 'application/json'}});

  it('comes with the page, without another request', async () => {
    const {client, asked} = answers({'/api/pages/p': json({id: 'p', access: {edit: true}}), '/api/pages/p/access': json({edit: false})});
    const page = client.getPage('p');
    expect(await client.getMyPageAccess('p')).toEqual({edit: true}); // on its way
    await page;
    expect(await client.getMyPageAccess('p')).toEqual({edit: true}); // just here
    expect(asked).toEqual(['/api/pages/p']);
    expect(await client.getMyPageAccess('p', {again: true})).toEqual({edit: false});
  });

  it('comes with a database too, about its page', async () => {
    const {client, asked} = answers({'/api/databases/d': json({id: 'd', pageId: 'p', access: {edit: true}}), '/api/pages/q/database': json({id: 'e', pageId: 'q', access: {edit: false}})});
    void client.getDatabase('d');
    expect(await client.getMyPageAccess('p')).toEqual({edit: true});
    void client.getPageDatabase('q');
    expect(await client.getMyPageAccess('q')).toEqual({edit: false});
    expect(asked).toEqual(['/api/databases/d', '/api/pages/q/database']);
  });

  it('is nothing for a page that isn’t there, also when it was asked for a database', async () => {
    const {client, asked} = answers({'/api/pages/p': json({}, 404), '/api/pages/p/database': json({}, 404)});
    void client.getPage('p');
    void client.getPageDatabase('p');
    expect(await client.getMyPageAccess('p')).toBeNull();
    expect(asked).toHaveLength(2);
  });

  it('isn’t taken from what the page said to another sign-in, or after a while', async () => {
    vi.useFakeTimers();
    let jws = 'one';
    const asked: string[] = [];
    const client = new HttpDataClient('', undefined, {getIdentity: () => ({jws}), fetchImpl: async (input) => {
      asked.push(String(input));
      return json(String(input).endsWith('/access') ? {edit: false} : {id: 'p', access: {edit: true}})();
    }});
    await client.getPage('p');
    jws = 'two';
    expect(await client.getMyPageAccess('p')).toEqual({edit: false});
    await client.getPage('p');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await client.getMyPageAccess('p')).toEqual({edit: false});
    vi.useRealTimers();
  });

  it.each(['getPage', 'getDatabase', 'getPageDatabase'] as const)('says nothing about somebody who signed in while %s was on its way', async (read) => {
    let jws = 'ann';
    const asked: Array<[string, string]> = [];
    let arrive!: () => void;
    const coming = new Promise<void>((resolve) => { arrive = resolve; });
    const client = new HttpDataClient('', undefined, {getIdentity: () => ({jws}), fetchImpl: async (input) => {
      asked.push([String(input), jws]);
      if (String(input).endsWith('/access')) return json({edit: false})();
      await coming;
      return json({id: 'p', pageId: 'p', access: {edit: true}})();
    }});
    const found = client[read]('p');
    jws = 'bo';
    const mine = client.getMyPageAccess('p');
    arrive();
    await found;
    expect(await mine).toEqual({edit: false});
    expect(await client.getMyPageAccess('p')).toEqual({edit: false});
    expect(asked.slice(1)).toEqual([['/api/pages/p/access', 'bo'], ['/api/pages/p/access', 'bo']]);
  });

  it('takes one request on an older server, whose pages don’t say it', async () => {
    const {client, asked} = answers({'/api/pages/p': json({id: 'p'}), '/api/pages/p/acl': json([])});
    void client.getPage('p');
    expect(await client.getMyPageAccess('p')).toEqual({edit: true});
    expect(asked).toEqual(['/api/pages/p', '/api/pages/p/acl']);
  });

  it('is what the server says', async () => {
    const {client, asked} = answers({'/api/pages/p/access': json({edit: false})});
    expect(await client.getMyPageAccess('p')).toEqual({edit: false});
    expect(asked).toEqual(['/api/pages/p/access']);
  });

  it.each([
    ['who may change the page', json([]), {edit: true}],
    ['who may only read it', json({error: 'you do not have write access to this page'}, 403), {edit: false}],
    ['who can’t open it', json({error: 'page not found'}, 404), null],
  ])('asks an older server another way, for somebody %s', async (_who, acl, expected) => {
    // One answers 404. Another sends its web app for every address it doesn't know.
    for (const unknown of [json({error: 'not found'}, 404), () => new Response('<!doctype html>', {status: 200})]) {
      const {client} = answers({'/api/pages/p/access': unknown, '/api/pages/p/acl': acl});
      expect(await client.getMyPageAccess('p')).toEqual(expected);
    }
  });

  it('doesn’t take trouble for an answer', async () => {
    for (const status of [401, 500, 503]) {
      const {client} = answers({'/api/pages/p/access': json({error: 'x'}, status)});
      await expect(client.getMyPageAccess('p')).rejects.toThrow(String(status));
    }
  });
});
