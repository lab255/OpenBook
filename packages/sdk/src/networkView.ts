/**
 * A library on the local network can only be viewed there: the server refuses a sign-in, a
 * token and every change with {@link NETWORK_VIEW_CODE}. A client that hears so once drops
 * its sign-in and goes on as a guest, and whoever shows the library is told, so that it
 * never turns view only without a word.
 */

export const NETWORK_VIEW_CODE = 'network-view-only';

const viewOnly = new WeakSet<object>();
const listeners = new Set<() => void>();
const refusals = new Set<(client: object) => void>();

/** Whether this client's library can only be viewed, because it was reached over the network. */
export const isNetworkViewOnly = (client: object): boolean => viewOnly.has(client);

/** Hears when a client turns out to be view only. */
export function onNetworkView(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Hears of every change refused for this reason. Nothing of it was saved. */
export function onNetworkViewRefusal(listener: (client: object) => void): () => void {
  refusals.add(listener);
  return () => { refusals.delete(listener); };
}

export function markNetworkViewOnly(client: object): void {
  if (viewOnly.has(client)) return;
  viewOnly.add(client);
  listeners.forEach((listener) => listener());
}

const saysViewOnly = async (res: Response): Promise<boolean> =>
  res.status === 403 && ((await res.clone().json().catch(() => null)) as {code?: string} | null)?.code === NETWORK_VIEW_CODE;

/**
 * Looks at an answer before the caller does. `asGuest` sends a refused read again without the
 * sign-in, or is absent if there was none; `reconnect` does the same for the live stream.
 */
export async function heedNetworkView(
  client: object, res: Response, change: boolean, reconnect: () => void, asGuest?: () => Promise<Response>,
): Promise<Response> {
  if (!(await saysViewOnly(res))) return res;
  markNetworkViewOnly(client);
  reconnect();
  if (asGuest) return asGuest();
  if (change) refusals.forEach((refused) => refused(client));
  return res;
}
