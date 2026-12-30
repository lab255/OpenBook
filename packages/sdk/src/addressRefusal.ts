import {API} from './routes.js';

/**
 * A library can take only sign-ins that are made out to an address it was given. It refuses
 * any other with a 401 and these words, and nothing opens there until its owner lets such
 * sign-ins in again. Whoever shows the library is told, so that they can offer that.
 */
const REFUSED_FOR_ITS_ADDRESS = 'identity rejected: wrong-audience';

/** The words of a port that is open only for agents, as the desktop app opens it. */
const FOR_AGENTS_ONLY = 'agent-token-required';
const forAgents = new WeakSet<object>();

/** Whether this client was sent to a port that only agents can use. */
export const isForAgentsOnly = (client: object): boolean => forAgents.has(client);

/** The identity last refused, and the last requests that were refused and accepted. */
interface Heard {identity: string | null; refused: number; accepted: number}
const heard = new WeakMap<object, Heard>();
const listeners = new Set<() => void>();
const changed = () => [...listeners].forEach((listener) => listener());
let requests = 0;

/** The identity this client's library last refused for its address, or null. */
export const refusedIdentity = (client: object): string | null => heard.get(client)?.identity ?? null;

/** Hears when a library refuses an identity for its address, and when it takes one again. */
export function onAddressRefusal(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Counts a request when it is sent. Its answer is looked at with what this returns, before
 *  the caller does: answers can arrive in another order, and only the one to the later
 *  request says how things are. */
export function heedAddressRefusal(client: object, identity: string | undefined, method: string, path: string): (res: Response) => Promise<Response> {
  const request = ++requests;
  return async (res) => {
    if (res.ok && forAgents.delete(client)) changed();
    const last = heard.get(client) ?? {identity: null, refused: 0, accepted: 0};
    if (res.status === 401) {
      const body = (await res.clone().json().catch(() => null)) as {error?: unknown; code?: unknown} | null;
      if (body?.code === FOR_AGENTS_ONLY && !forAgents.has(client)) {
        forAgents.add(client);
        changed();
      }
      const now = heard.get(client) ?? last;
      if (!identity || body?.error !== REFUSED_FOR_ITS_ADDRESS || request < now.accepted || request < now.refused) return res;
      heard.set(client, {...now, identity, refused: request});
      if (now.identity !== identity) changed();
    } else if (identity && res.ok && request > last.accepted && !(method === 'PUT' && path === API.instance)) {
      // Not that PUT: the owner may send it with an identity that is refused otherwise.
      const ends = last.identity !== null && request > last.refused;
      heard.set(client, {...last, identity: ends ? null : last.identity, accepted: request});
      if (ends) changed();
    }
    return res;
  };
}
