import type {MiddlewareHandler} from 'hono';
import {API} from '@book.dev/sdk';
import {AGENT_PROOF_PATH, bearerAgentToken} from './agentTokens';
import type {AppEnv} from './appEnv';
import {isLoopbackHostname} from './hostGuard';
import {carriesKey, type Fetch} from './portKey';

/**
 * "This network" in the desktop app: other devices can open what anyone with the link can
 * open, and only look at it. Nobody signs in there and nothing is changed there, so a
 * library that belongs to somebody is no wider on a network than its public pages. People
 * and apps that need more use the web address.
 *
 * The listener that serves the network also gets the requests of this computer, because it
 * covers loopback. Those that carry a key (an agent token, or the desktop app's own) work
 * as they do on the port for local connectors; see portKey.ts.
 *
 * A server that isn't run by the desktop app has no such listener and signs people in as
 * before: this is what the app's switch means, not a rule for every address.
 */

/** What a listener passes with each request when only viewing is possible through it. */
export interface NetworkViewEnv {
  networkView?: boolean;
}

interface SocketEnv {
  incoming?: {socket?: {remoteAddress?: string; localAddress?: string}};
}

export const NETWORK_VIEW_ERROR = {
  error:
    'On the local network this library can only be viewed, and only its public pages. ' +
    'To sign in, edit or connect an app, use the library\'s web address.',
  code: 'network-view-only',
} as const;

/** Wrap an app's `fetch` for a listener that other devices on the network reach. */
export function networkView(fetch: Fetch): Fetch {
  return (request, env) => fetch(request, {...env, networkView: true} satisfies NetworkViewEnv);
}

/**
 * Everything the API answers here. A route that isn't listed is refused, so a new one stays
 * closed until somebody decides otherwise. Each still applies the page's own access.
 */
const VIEWABLE: readonly RegExp[] = [
  API.instance,
  API.pages,
  `${API.pages}/:id`,
  `${API.pages}/:id/backlinks`,
  `${API.pages}/:id/comments`,
  `${API.pages}/:id/suggestions`,
  `${API.pages}/:id/database`,
  `${API.pages}/:id/awareness`,
  `${API.pages}/:id/stream`,
  API.pageGraph,
  `${API.assets}/:id`,
  '/api/databases/:id',
  '/api/databases/:id/rows',
  '/api/databases/:id/stream',
  API.live,
  API.stream,
].map((path) => new RegExp(`^${path.replace(/:id/g, '[^/]+')}$`));

export const isViewable = (method: string, path: string): boolean =>
  (method === 'GET' || method === 'HEAD') &&
  (path === '/health' || !/^\/api(\/|$)/.test(path) || VIEWABLE.some((route) => route.test(path)));

/** Both ends on this computer. Unknown counts as elsewhere. */
function fromThisComputer(env: unknown): boolean {
  const socket = (env as SocketEnv | undefined)?.incoming?.socket;
  const loopback = (address?: string) => !!address && isLoopbackHostname(address.replace(/^::ffff:/i, ''));
  return loopback(socket?.remoteAddress) && loopback(socket?.localAddress);
}

/**
 * Refuse everything but viewing on a network listener, and mark what is left so that it is
 * answered as a guest whatever it presents. `owned` says whether the library has an owner:
 * without one, pages have no access of their own yet, so there is nothing to show.
 */
export function networkViewGuard(localOwnerSecret: string | undefined, owned: () => Promise<boolean>): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!(c.env as NetworkViewEnv | undefined)?.networkView) return next();
    if (fromThisComputer(c.env) && (c.req.path === AGENT_PROOF_PATH || carriesKey(c, localOwnerSecret))) return next();
    // An app gets told, rather than shown less than its token promises.
    if (!isViewable(c.req.method, c.req.path) || bearerAgentToken(c)) return c.json(NETWORK_VIEW_ERROR, 403);
    if (c.req.path.startsWith('/api/') && !(await owned())) return c.json(NETWORK_VIEW_ERROR, 403);
    c.set('viewOnly', true);
    return next();
  };
}
