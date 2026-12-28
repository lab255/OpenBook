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
const notAChange = /\/(?:updates|sync|awareness)$|^\/api\/(?:agent|mcp|library|workspace)\/|^\/api\/ai\/(?:search|generate|tasks|complete|index|models)/;

export const pendingWrites = (): PendingWrite[] => [...writes];

export function trackWrite(method: string, path: string, response: Promise<Response>): Promise<Response> {
  if (method === 'GET' || notAChange.test(path)) return response;
  const write: PendingWrite = {method, path, done: response.then((res) => res.ok, () => false)};
  writes.add(write);
  void write.done.then(() => writes.delete(write));
  return response;
}
