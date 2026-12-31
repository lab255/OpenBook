/**
 * Which library is the one on this computer. Extensions run only there.
 *
 * Whoever builds a client says so, from what the app itself knows: it reached its own
 * managed server or its own store, and no address was given. Nothing a server answers
 * counts, and a client nobody has vouched for is some other library's.
 */
const own = new WeakSet<object>();

/** Says that this client reaches the library on this computer, and returns it. */
export function markLocalLibrary<T extends object>(client: T): T {
  own.add(client);
  return client;
}

/** Whether this client reaches the library on this computer. */
export const isLocalLibrary = (client: object): boolean => own.has(client);

/** Whether a page at this host name was served by this computer itself. */
export const isThisComputer = (hostname: string): boolean => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname);
