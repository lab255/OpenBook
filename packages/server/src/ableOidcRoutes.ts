/** HTTP routes for the optional able server-side OIDC relying party. */

import {API} from '@book.dev/sdk';
import type {Context, Hono} from 'hono';
import {AbleStateError} from './ableOidcError';
import type {AppEnv} from './appEnv';
import type {PageStore} from './store';
import {AbleOidcError, AbleOidcService, type AbleOidcOptions} from './ableOidc';
import {FixedWindowLimiter, clientIpKey} from './agentTokens';

const ABLE_REFRESH_RATE_LIMIT = 30;
const ABLE_REFRESH_RATE_WINDOW_MS = 60_000;

export const isAbleOidcPublicRequest = (method: string, path: string): boolean =>
  (method === 'GET' && (path === API.ableOauthAuthorize || path === API.ableOauthCallback)) ||
  ((method === 'POST' || method === 'DELETE') && path === API.ableOauthRefresh);

function bearerAssertion(header: string | undefined): string {
  if (!header?.startsWith('Bearer ')) throw new AbleOidcError(401, 'able session could not be renewed');
  const assertion = header.slice(7);
  if (!assertion || assertion.length > 16_384) {
    throw new AbleOidcError(401, 'able session could not be renewed');
  }
  return assertion;
}

type SignInProblem = 'cancelled' | 'expired' | 'unavailable' | 'failed';

/** A person's browser goes to the web app's return page, which explains the problem
 * in their language; other callers get JSON. The address carries only one of our own
 * words, and the state the app gave this sign-in, so that it can stop waiting. That
 * comes from our own record; nothing the request or the sign-in service said does. */
function signInProblem(c: Context<AppEnv>, error: AbleOidcError, problem: SignInProblem): Response {
  if (!c.req.header('Accept')?.includes('text/html')) return c.json({error: error.message}, error.status);
  c.header('Cache-Control', 'no-store');
  const fragment = new URLSearchParams({error: problem, ...(error.appState ? {state: error.appState} : {})});
  return c.redirect(`/account/callback#${fragment}`, 302);
}

export function mountAbleOidcRoutes(
  app: Hono<AppEnv>,
  store: PageStore,
  options: AbleOidcOptions,
): void {
  const oidc = new AbleOidcService(store, options);
  const refreshLimiter = new FixedWindowLimiter(ABLE_REFRESH_RATE_LIMIT, ABLE_REFRESH_RATE_WINDOW_MS);
  // Many renewals must not keep somebody from signing out: their session would stay here.
  const signOutLimiter = new FixedWindowLimiter(ABLE_REFRESH_RATE_LIMIT, ABLE_REFRESH_RATE_WINDOW_MS);

  app.get(API.ableOauthAuthorize, async (c) => {
    // Same-origin web shells use this side-effect-free capability probe to
    // choose delegated sign-in only when the server actually mounted it.
    if (c.req.query('probe') === '1') return c.body(null, 204);
    try {
      const origin = new URL(c.req.url).origin;
      const target = await oidc.authorizationUrl(origin, c.req.query('handoff_state') ?? '');
      return c.redirect(target, 302);
    } catch (error) {
      const known = error instanceof AbleOidcError ? error : new AbleOidcError(502, 'able sign-in is unavailable');
      return signInProblem(c, known, 'unavailable');
    }
  });

  app.get(API.ableOauthCallback, async (c) => {
    const upstream = c.req.query('error');
    const code = c.req.query('code') ?? '';
    try {
      if (upstream !== undefined || !code) {
        const refused = new AbleOidcError(400, 'able authorization was not completed');
        refused.appState = await oidc.abandon(c.req.query('state') ?? '');
        throw refused;
      }
      const origin = new URL(c.req.url).origin;
      const target = await oidc.callback(origin, c.req.query('state') ?? '', code);
      c.header('Cache-Control', 'no-store'); // the address carries the token
      return c.redirect(target, 302);
    } catch (error) {
      const known = error instanceof AbleOidcError ? error : new AbleOidcError(502, 'able sign-in failed');
      return signInProblem(
        c,
        known,
        upstream === 'access_denied' ? 'cancelled'
          : known instanceof AbleStateError ? 'expired'
            : known.status >= 500 || upstream === 'temporarily_unavailable' ? 'unavailable' : 'failed',
      );
    }
  });

  app.post(API.ableOauthRefresh, async (c) => {
    try {
      // Behind a reverse proxy or non-Node adapter, clientIpKey collapses to a shared bucket; renewal DoS fails closed into re-sign-in.
      if (refreshLimiter.exceeded(clientIpKey(c))) {
        c.header('Retry-After', String(ABLE_REFRESH_RATE_WINDOW_MS / 1000));
        throw new AbleOidcError(429, 'too many able session requests');
      }
      const identity = await oidc.refresh(bearerAssertion(c.req.header('Authorization')));
      return c.json(identity);
    } catch (error) {
      const known = error instanceof AbleOidcError
        ? error
        : new AbleOidcError(502, 'able session could not be renewed');
      return c.json({error: known.message}, known.status);
    }
  });

  app.delete(API.ableOauthRefresh, async (c) => {
    try {
      if (signOutLimiter.exceeded(clientIpKey(c))) {
        c.header('Retry-After', String(ABLE_REFRESH_RATE_WINDOW_MS / 1000));
        throw new AbleOidcError(429, 'too many able session requests');
      }
      await oidc.remove(bearerAssertion(c.req.header('Authorization')));
      return c.body(null, 204);
    } catch (error) {
      const known = error instanceof AbleOidcError
        ? error
        : new AbleOidcError(502, 'able session could not be removed');
      return c.json({error: known.message}, known.status);
    }
  });
}
