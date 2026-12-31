import type {Context, MiddlewareHandler} from 'hono';
import {FORWARDED_HEADER} from '@book.dev/sdk';
import {bearerAgentToken} from './agentTokens';
import type {AppEnv} from './appEnv';
import {resolvePrincipal, type IdentityProvider} from './principal';
import type {PageStore} from './store';

/**
 * The library's own switches for its web address.
 *
 * The connection behind the address lives in the app's windows, and each window can hold
 * one. Closing it in the window where the person signs out says nothing about the others,
 * so the server keeps the decision as well: while `webAddressOff` is set, no request that
 * came through the address is answered, whichever connection carried it. Needs no network.
 *
 * In the same way `webAddressSignIn` is the library's own rule that everyone signs in there:
 * only requests with a verified sign-in are answered, whatever was let through on the way
 * here. Tokens of connected apps are not a sign-in.
 */
export const WEB_ADDRESS_OFF = {error: 'this library is not on the web at the moment', code: 'web-address-off'} as const;
export const WEB_ADDRESS_SIGN_IN = {error: 'everyone signs in at this web address', code: 'web-address-sign-in'} as const;

/**
 * Whether a request came through the web address, itself or as part of one that did. A tool
 * request answers by asking this app again, without the header: the app's other rules would
 * refuse those inner requests. They carry {@link WITHIN_WEB_REQUEST} instead, which is given
 * to `app.request` in this process and can't be sent over a connection.
 */
export const throughWebAddress = (c: Context<AppEnv>): boolean =>
  !!c.req.header(FORWARDED_HEADER) || !!(c.env as Partial<typeof WITHIN_WEB_REQUEST> | undefined)?.withinWebRequest;

export const WITHIN_WEB_REQUEST = {withinWebRequest: true} as const;

const refuse = (c: Context<AppEnv>): Response => c.json(WEB_ADDRESS_OFF, 503, {'cache-control': 'no-store'});
const refuseVisitor = (c: Context<AppEnv>, error: string = WEB_ADDRESS_SIGN_IN.error): Response =>
  c.json({...WEB_ADDRESS_SIGN_IN, error}, 401, {'cache-control': 'no-store'});

/** One request on its way through the address. */
interface OpenRequest {
  cut: AbortController;
  /** Whoever asks has a verified sign-in, as far as that is known by now. */
  signedIn(): boolean;
  /** Its answer is on the way out, and may never end by itself. */
  answering: boolean;
  /** Since it came in, the library asks everyone to sign in. */
  visitorsOut: boolean;
}

export interface WebAddress {
  /** Ahead of every route: the app itself, its files and the API are all refused. */
  guard: MiddlewareHandler<AppEnv>;
  /** Ends every answer still on its way through the address, or only those to people who
   *  aren't signed in and to connected apps. Call once the switch is stored. */
  endOpen(whose: 'all' | 'visitors'): void;
}

export function webAddress(store: Pick<PageStore, 'getInstanceConfig'>, identity: IdentityProvider | undefined): WebAddress {
  const open = new Set<OpenRequest>();
  return {
    endOpen(whose) {
      for (const request of open) {
        if (whose === 'all') request.cut.abort();
        else if (!request.answering) request.visitorsOut = true; // who asks may not be known yet
        else if (!request.signedIn()) request.cut.abort();
      }
    },
    guard: async (c, next) => {
      if (!throughWebAddress(c)) return next();
      let verified = false;
      // Counted before the switches are read. A request that still reads the old ones is
      // then always among those that `endOpen` finds after the new one is stored.
      const request: OpenRequest = {
        cut: new AbortController(),
        signedIn: () => verified || (!c.get('agentToken') && c.get('principal')?.verifiedVia === 'jws'),
        answering: false,
        visitorsOut: false,
      };
      open.add(request);
      const done = (): void => { open.delete(request); };
      try {
        const {webAddressOff, webAddressSignIn} = await store.getInstanceConfig();
        if (webAddressOff) return refuse(c);
        if (webAddressSignIn) {
          if (!identity || bearerAgentToken(c)) return refuseVisitor(c);
          const who = await resolvePrincipal(c, identity);
          if ('reject' in who) return refuseVisitor(c, who.reject.error);
          if (who.principal.verifiedVia !== 'jws') return refuseVisitor(c);
          verified = true;
        }
        await next();
        const {body} = c.res;
        const visitor = request.visitorsOut && !request.signedIn();
        if (request.cut.signal.aborted || visitor) {
          void body?.cancel().catch(() => undefined);
          c.res = undefined;
          c.res = request.cut.signal.aborted ? refuse(c) : refuseVisitor(c);
          return;
        }
        if (!body) return;
        // A live stream has no end of its own, so it goes through a pipe that can be cut.
        // Cutting it also tells the route that nobody is listening any more.
        const pipe = new TransformStream<Uint8Array, Uint8Array>();
        request.answering = true;
        void body.pipeTo(pipe.writable, {signal: request.cut.signal}).catch(() => undefined).finally(done);
        c.res = new Response(pipe.readable, c.res);
      } finally {
        if (!request.answering) done();
      }
    },
  };
}
