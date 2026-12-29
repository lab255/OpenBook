/**
 * Every change on its way to a server, so that a host can wait for the last one before it
 * leaves. Relay, presence and AI questions are not changes: losing one loses no work.
 */
export interface PendingWrite {
  method: string;
  path: string;
  /** Settles when the server has answered; `true` only if it accepted the change. */
  done: Promise<boolean>;
}

const writes = new Set<PendingWrite>();
const followers = new Set<(write: PendingWrite) => void>();
const notAChange = /\/(?:updates|sync|awareness)$|^\/api\/(?:agent|mcp|library|workspace)\/|^\/api\/ai\/(?:search|generate|tasks|complete|index|models)/;

/** Whether a request changes something, so that work is lost if it fails. */
export const isChange = (method: string, path: string): boolean => method !== 'GET' && !notAChange.test(path);

export const pendingWrites = (): PendingWrite[] => [...writes];

/** Hears of every write, from those on their way now until it stops: even one that fails at once. */
export function followWrites(follow: (write: PendingWrite) => void): () => void {
  writes.forEach(follow);
  followers.add(follow);
  return () => { followers.delete(follow); };
}

// The browser finishes such a request even if the page is left at that moment, but allows
// only 64 KB of them at a time, headers included, and refuses them when there are too many.
const LASTING_LIMIT = 60_000;
const LASTING_REQUESTS = 9;
let lasting = 0;
let lastingRequests = 0;

export function sendTracked(method: string, path: string, init: RequestInit, send: (init: RequestInit) => Promise<Response>): Promise<Response> {
  if (!isChange(method, path)) return send(init);
  const {body} = init;
  const size = body == null ? 0 : typeof body === 'string' && body.length <= LASTING_LIMIT ? new TextEncoder().encode(body).length : Infinity;
  const lasts = lasting + size <= LASTING_LIMIT && lastingRequests < LASTING_REQUESTS;
  if (lasts) { lasting += size; lastingRequests++; }
  const response = send(lasts ? {...init, keepalive: true} : init);
  const write: PendingWrite = {method, path, done: response.then((res) => res.ok, () => false)};
  writes.add(write);
  followers.forEach((follow) => follow(write));
  void write.done.then(() => { writes.delete(write); if (lasts) { lasting -= size; lastingRequests--; } });
  return response;
}
