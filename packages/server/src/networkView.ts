import type {MiddlewareHandler} from 'hono';
import {API, NETWORK_VIEW_CODE} from '@book.dev/sdk';
import {AGENT_PROOF_PATH, bearerAgentToken} from './agentTokens';
import type {AppEnv} from './appEnv';
import {isLoopbackHostname} from './hostGuard';
import {carriesKey, type Fetch} from './portKey';
import {IDENTITY_HEADER, IDENTITY_QUERY} from './principal';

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
  incoming?: {socket?: {remoteAddress?: string; localAddress?: string; localPort?: number}};
}

export const NETWORK_VIEW_ERROR = {
  error:
    'On this network the library can only be viewed, and only the pages that anyone with the link can open. ' +
    'To sign in, comment, edit or connect an app, use the library\'s web address.',
  code: NETWORK_VIEW_CODE,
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

/**
 * Searching is a POST that changes nothing. It finds only pages that the asker may list, and
 * follows the same rules for guests as the web address does (whether they may, and no paid engine).
 */
export const isViewable = (method: string, path: string): boolean =>
  (method === 'POST' && path === API.aiSearch) ||
  ((method === 'GET' || method === 'HEAD') &&
    (path === '/health' || !/^\/api(\/|$)/.test(path) || VIEWABLE.some((route) => route.test(path))));

const socketOf = (env: unknown) => (env as SocketEnv | undefined)?.incoming?.socket;

/** Both ends on this computer. Unknown counts as elsewhere. */
function fromThisComputer(env: unknown): boolean {
  const socket = socketOf(env);
  const loopback = (address?: string) => !!address && isLoopbackHostname(address.replace(/^::ffff:/i, ''));
  return loopback(socket?.remoteAddress) && loopback(socket?.localAddress);
}

/** An app on this computer that uses its network address only needs the other one. */
function refusal(env: unknown): {error: string; code: string} {
  const {remoteAddress, localAddress, localPort} = socketOf(env) ?? {};
  if (!remoteAddress || remoteAddress !== localAddress || !localPort) return NETWORK_VIEW_ERROR;
  return {
    ...NETWORK_VIEW_ERROR,
    error: `This address is for other devices on the network, which can only view. Apps on this computer connect to http://127.0.0.1:${localPort}.`,
  };
}

/**
 * Refuse everything but viewing on a network listener, and mark what is left so that it is
 * answered as a guest, whatever else it presents. `owned` says whether the library has an owner:
 * without one, pages have no access of their own yet, so there is nothing to show.
 */
export function networkViewGuard(localOwnerSecret: string | undefined, owned: () => Promise<boolean>): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!(c.env as NetworkViewEnv | undefined)?.networkView) return next();
    if (fromThisComputer(c.env) && (c.req.path === AGENT_PROOF_PATH || carriesKey(c, localOwnerSecret))) return next();
    // An app or a person who is signed in gets told, rather than shown less than they had.
    const signedIn = bearerAgentToken(c) || c.req.header(IDENTITY_HEADER) || c.req.query(IDENTITY_QUERY);
    if (!isViewable(c.req.method, c.req.path) || (signedIn && c.req.path.startsWith('/api/'))) return c.json(refusal(c.env), 403);
    if (c.req.path.startsWith('/api/') && !(await owned())) return c.json(NETWORK_VIEW_ERROR, 403);
    c.set('viewOnly', true);
    return next();
  };
}
