import type {Context, MiddlewareHandler} from 'hono';
import {FORWARDED_HEADER} from '@book.dev/sdk';
import type {AppEnv} from './appEnv';
import type {PageStore} from './store';

/**
 * The library's own switch for its web address.
 *
 * The connection behind the address lives in the app's windows, and each window can hold
 * one. Closing it in the window where the person signs out says nothing about the others,
 * so the server keeps the decision as well: while `webAddressOff` is set, no request that
 * came through the address is answered, whichever connection carried it. Needs no network.
 */
export const WEB_ADDRESS_OFF = {error: 'this library is not on the web at the moment', code: 'web-address-off'} as const;

/**
 * Whether a request came through the web address, itself or as part of one that did. A tool
 * request answers by asking this app again, without the header: the app's other rules would
 * refuse those inner requests. They carry {@link WITHIN_WEB_REQUEST} instead, which is given
 * to `app.request` in this process and can't be sent over a connection.
 */
export const throughWebAddress = (c: Context<AppEnv>): boolean =>
  !!c.req.header(FORWARDED_HEADER) || !!(c.env as Partial<typeof WITHIN_WEB_REQUEST> | undefined)?.withinWebRequest;

export const WITHIN_WEB_REQUEST = {withinWebRequest: true} as const;

function refuse(c: Context<AppEnv>): Response {
  return c.json(WEB_ADDRESS_OFF, 503, {'cache-control': 'no-store'});
}

export interface WebAddress {
  /** Ahead of every route: the app itself, its files and the API are all refused. */
  guard: MiddlewareHandler<AppEnv>;
  /** Ends every answer still on its way through the address. Call once the switch is stored. */
  endOpen(): void;
}

export function webAddress(store: Pick<PageStore, 'getInstanceConfig'>): WebAddress {
  const open = new Set<AbortController>();
  return {
    endOpen() {
      for (const request of open) request.abort();
    },
    guard: async (c, next) => {
      if (!throughWebAddress(c)) return next();
      // Counted before the switch is read. A request that still reads "on" is then
      // always among those that `endOpen` ends after the switch is stored.
      const request = new AbortController();
      open.add(request);
      const done = (): void => { open.delete(request); };
      let answering = false;
      try {
        if ((await store.getInstanceConfig()).webAddressOff) return refuse(c);
        await next();
        const {body} = c.res;
        if (request.signal.aborted) {
          void body?.cancel().catch(() => undefined);
          c.res = undefined;
          c.res = refuse(c);
          return;
        }
        if (!body) return;
        // A live stream has no end of its own, so it goes through a pipe that can be cut.
        // Cutting it also tells the route that nobody is listening any more.
        const pipe = new TransformStream<Uint8Array, Uint8Array>();
        answering = true;
        void body.pipeTo(pipe.writable, {signal: request.signal}).catch(() => undefined).finally(done);
        c.res = new Response(pipe.readable, c.res);
      } finally {
        if (!answering) done();
      }
    },
  };
}
