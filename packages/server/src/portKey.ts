import {createHmac, timingSafeEqual} from 'node:crypto';
import type {Context, MiddlewareHandler} from 'hono';
import type {AppEnv} from './appEnv';
import {AGENT_PROOF_PATH, bearerAgentToken} from './agentTokens';
import {isLocalOwnerRequest} from './principal';

/**
 * Keys on the desktop's local port.
 *
 * The desktop app opens `127.0.0.1:4319` for agents. Every request on that port needs an
 * agent token, or comes from the app itself. What a token then allows is decided further
 * down the pipeline, as for any other request.
 *
 * The rule belongs to the LISTENER, not to a guess about the connection: the listener marks
 * each request it accepts ({@link requireKey}), so a client that hangs up early can't make a
 * request look as if it came another way. In-process calls and the private socket carry no
 * mark. Neither does a server opened to the network, where guest access is the gate.
 */
export interface PortKeyEnv {
  keyRequired?: boolean;
}

/**
 * Proof that a request came through the desktop app's own bridge. It lets the request onto
 * the port and grants nothing else. The bridge needs it for requests it relays for remote
 * visitors where it has no private socket (Windows): those must not carry
 * `X-OpenBook-Local`, which makes the caller the machine owner. Stamped, and stripped from
 * anything relayed, by `push_headers` in `packages/app/src-tauri/src/ipc.rs`.
 */
export const HOST_BRIDGE_HEADER = 'X-OpenBook-Host';

/** The value of {@link HOST_BRIDGE_HEADER}: made from the app's secret for this one purpose. */
export function hostBridgeProof(secret: string): string {
  return createHmac('sha256', secret).update('openbook-host-bridge').digest('hex');
}

export const PORT_KEY_ERROR = {
  error:
    'This port needs an agent token. In OpenBook, open Settings → Agents & AI admin, create a token, and send it as ' +
    '"Authorization: Bearer <token>". MCP clients connect to /api/mcp on this port; the OpenBook stdio connector ' +
    'reads the token from OPENBOOK_TOKEN.',
  code: 'agent-token-required',
} as const;

export type Fetch = (request: Request, env?: object) => Response | Promise<Response>;

/** Wrap an app's `fetch` for a listener on which every request needs a key. */
export function requireKey(fetch: Fetch): Fetch {
  return (request, env) => fetch(request, {...env, keyRequired: true} satisfies PortKeyEnv);
}

function fromHostBridge(presented: string | undefined, secret: string | undefined): boolean {
  if (!presented || !secret) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(hostBridgeProof(secret));
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Whether a request brings a key: an agent token, or the desktop app's own. It says nothing
 * about the token being good; only `/api/*` goes on to validate one (a bad one is a 401
 * there, never a guest).
 */
export function carriesKey(c: Context<AppEnv>, localOwnerSecret: string | undefined): boolean {
  return (c.req.path.startsWith('/api/') && !!bearerAgentToken(c))
    || isLocalOwnerRequest(c, localOwnerSecret)
    || fromHostBridge(c.req.header(HOST_BRIDGE_HEADER), localOwnerSecret);
}

/** Refuse a request on a key-only listener before anything reads it. */
export function portKeyGuard(localOwnerSecret: string | undefined): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!(c.env as PortKeyEnv | undefined)?.keyRequired) return next();
    const {path} = c.req;
    // Neither says anything about the library: liveness, and a connector's check of the
    // server before it hands over its token.
    if (path === '/health' || path === AGENT_PROOF_PATH) return next();
    if (c.get('device') || c.get('doorCall') !== undefined || carriesKey(c, localOwnerSecret)) return next();
    return c.json(PORT_KEY_ERROR, 401);
  };
}
