import {HttpDataClient, directLibrary, type DataClient, type FetchLike, type LiveSourceLike} from '@book.dev/sdk';
import {streamFrom} from './ipc';

/**
 * A library on another computer that this app is connected to directly. The host holds the key
 * and makes the connection (src-tauri/src/direct). It takes the connection's id and a path of
 * the library's API, and nothing else can be reached through it.
 */
export function createDirectClient(server: string): DataClient {
  const library = directLibrary(server)!;
  const ask: FetchLike = (input, init) =>
    streamFrom({start: 'direct_request', stop: 'direct_request_abort', with: {library}}, input.slice(server.length), init);
  // No access key and no identity: the other computer knows this one by its key alone.
  return new HttpDataClient(server, undefined, {fetchImpl: ask, createLiveSource: (url) => liveSource(ask, url)});
}

const RETRY_MS = 1_000;
const RETRY_AT_MOST_MS = 30_000;

/** What `EventSource` does, over requests of the host. */
export function liveSource(ask: FetchLike, url: string): LiveSourceLike {
  const handlers = new Map<string, Array<(event: {data?: string}) => void>>();
  const fire = (type: string, data?: string): void => handlers.get(type)?.forEach((handler) => handler({data}));
  const closing = new AbortController();
  const {signal} = closing;

  const follow = async (): Promise<void> => {
    let wait = RETRY_MS;
    while (!signal.aborted) {
      try {
        const res = await ask(url, {headers: {Accept: 'text/event-stream'}, signal, cache: 'no-store'});
        if (!res.ok || !res.body) {
          void res.body?.cancel();
          // A "no" is final, such as for a computer that was removed. Trouble isn't.
          if (res.status < 500) return fire('error');
        } else {
          wait = RETRY_MS;
          fire('open');
          await readEvents(res.body, (type, data) => signal.aborted || fire(type, data));
        }
      } catch {
        // It ended, or the other computer can't be reached now.
      }
      if (signal.aborted) return;
      fire('error');
      await new Promise((resolve) => setTimeout(resolve, wait));
      wait = Math.min(wait * 2, RETRY_AT_MOST_MS);
    }
  };
  // Whoever asked for it sets its handlers first.
  queueMicrotask(() => void follow());

  return {
    addEventListener: (type, handler) => void handlers.set(type, [...(handlers.get(type) ?? []), handler]),
    close: () => {
      closing.abort();
      handlers.clear();
    },
  };
}

async function readEvents(body: ReadableStream<Uint8Array>, on: (type: string, data: string) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  let type = '';
  let data: string[] = [];
  for (;;) {
    const {done, value} = await reader.read();
    if (done) return;
    const lines = (rest + decoder.decode(value, {stream: true})).split('\n');
    rest = lines.pop()!;
    for (const whole of lines) {
      const line = whole.replace(/\r$/, '');
      if (line === '') {
        if (data.length) on(type || 'message', data.join('\n'));
        type = '';
        data = [];
      } else if (line.startsWith('event:')) type = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
  }
}
