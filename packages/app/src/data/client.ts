import {invoke} from '@tauri-apps/api/core';
import {
  HttpDataClient,
  directLibrary,
  LOCAL_OWNER_HEADER,
  getServerUrlOverride,
  getServerToken,
  identityFor,
  markLocalLibrary,
  type DataClient,
  type FetchLike,
  type ServerInfo,
} from '@book.dev/sdk';
import {createDirectClient} from './direct';
import {tauriFetch, createTauriLiveSource} from './ipc';

/** Left out of released builds with the rest of the direct connection (src-tauri/src/direct). */
const DIRECT_DOOR = import.meta.env.VITE_OPENBOOK_DIRECT_DOOR === '1';

/**
 * Build the data client for this desktop session.
 *
 *  - A library on another computer that this app is connected to directly → the host, which
 *    has the key for it. It is sent no sign-in and no access key.
 *  - An explicit remote override (Server settings) → that server over HTTP.
 *  - Release build → the durable local `@book.dev/server`, reached over the
 *    host IPC bridge (it listens on a Unix socket — no TCP port). Publishing
 *    only adds a LAN bind; the local UI keeps using this same IPC client.
 *  - Dev (unmanaged) → the external `pnpm dev` server on loopback TCP.
 */
export const DEV_SERVER_URL = 'http://127.0.0.1:4319';

/** This device's own library, which only a development build reaches at an address. */
class OwnLibraryClient extends HttpDataClient {
  override readonly connectionBaseUrl = '';
}

export const createDesktopClient = async (): Promise<DataClient> => {
  const override = getServerUrlOverride();
  // Before anything is awaited: from here on the window's identity is this library's.
  const identity = identityFor(override);
  if (directLibrary(override)) return DIRECT_DOOR ? createDirectClient(override!) : new HttpDataClient(override!);
  if (override) {
    // Remote/different data-server: rebuild the live nav stream when the account
    // identity refreshes or lapses, so the streamed list can't keep asserting a
    // stale identity while one-shot content fetches use the current one
    // (cross-server "titles show, content blank").
    return new HttpDataClient(override, getServerToken(override) ?? undefined, {
      ...identity,
    });
  }

  let info: ServerInfo | null = null;
  try {
    info = await invoke<ServerInfo>('server_info');
  } catch {
    // Not on the desktop host — fall back to the dev server below.
  }

  if (info?.managed) {
    // Portless local server over host IPC (requests + live feed are tunnelled).
    // The host's IPC bridge stamps the local-owner secret on these requests, so
    // the webview never holds it in release.
    return markLocalLibrary(new HttpDataClient('', undefined, {
      fetchImpl: tauriFetch,
      createLiveSource: createTauriLiveSource,
      ...identity,
    }));
  }

  // Only a development build knows that its own library is at that address.
  if (!import.meta.env.DEV) return new HttpDataClient(DEV_SERVER_URL, undefined, identityFor(DEV_SERVER_URL));

  // Dev (unmanaged): no host bridge to stamp the local-owner secret, so attach it
  // here when the dev setup shares one (export OPENBOOK_LOCAL_OWNER_SECRET to the
  // `pnpm dev` server and the same value as VITE_OPENBOOK_LOCAL_OWNER_SECRET to
  // this app). Absent, dev behaves as before (guest until signed in).
  const devSecret = import.meta.env.VITE_OPENBOOK_LOCAL_OWNER_SECRET as string | undefined;
  const devFetch: FetchLike | undefined = devSecret
    ? (input, init = {}) => {
      const headers = new Headers(init.headers as HeadersInit | undefined);
      headers.set(LOCAL_OWNER_HEADER, devSecret);
      return fetch(input, {...init, headers});
    }
    : undefined;
  return markLocalLibrary(new OwnLibraryClient(DEV_SERVER_URL, undefined, {
    ...identity,
    fetchImpl: devFetch,
  }));
};
