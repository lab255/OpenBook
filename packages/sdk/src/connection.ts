/**
 * Connection override stored in the browser. When set, clients connect to this
 * external server instead of the local/default one. Used by the desktop's
 * "connect to a remote server" flow and readable by the web shell.
 */
const SERVER_URL_KEY = 'openbook.serverUrl';

// ── Connection-change notification (no-reload library switch) ─────────────────
// Switching libraries used to `window.location.reload()` so the shell rebuilt
// the data client against the new server. Instead, the URL/token setters below
// fan out to subscribers (the app shell) so it can swap the client + remount the
// data subtree in place — no full-page reload, no bundle re-download.
type ConnectionChangeListener = () => void;
const connectionListeners = new Set<ConnectionChangeListener>();

/**
 * Subscribe to server-connection changes — a new/cleared server URL override, or a new
 * access key for that server. Returns an unsubscribe. Fires only on a real value change (the
 * setters dedupe), so the shell can rebuild the data client without churning it
 * on every no-op set.
 */
export function onServerOverrideChange(listener: ConnectionChangeListener): () => void {
  connectionListeners.add(listener);
  return () => void connectionListeners.delete(listener);
}

const notifyConnectionChange = (): void => notify(connectionListeners);

function notify(listeners: Set<() => void>): void {
  // Copy first: a listener that (un)subscribes in its own handler must not
  // perturb the fan-out, and one throwing must not starve the others.
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      /* a listener's own failure is its own problem */
    }
  }
}

/** The configured external server URL, or `null` if none is set. */
export function getServerUrlOverride(): string | null {
  if (typeof localStorage === 'undefined') return null;
  const value = localStorage.getItem(SERVER_URL_KEY);
  return value && value.trim().length > 0 ? value.trim() : null;
}

/** Set (or clear, with `null`) the external server URL. Notifies
 *  {@link onServerOverrideChange} subscribers on a real change so the shell can
 *  re-point the data client in place (no reload). */
export function setServerUrlOverride(url: string | null): void {
  if (typeof localStorage === 'undefined') return;
  const next = url && url.trim().length > 0 ? url.trim() : null;
  const changed = next !== getServerUrlOverride();
  if (changed) nameStoredToken();
  if (next) {
    localStorage.setItem(SERVER_URL_KEY, next);
  } else {
    localStorage.removeItem(SERVER_URL_KEY);
  }
  if (changed) notifyConnectionChange();
}

/**
 * Whether fetching `url` from a page on `pageProtocol` would be blocked by the
 * browser as **mixed content** — an `https:` page cannot load a plain `http:`
 * subresource, so a hosted app (e.g. https://app.book.pub) can never reach a
 * `http://192.168.x.x:port` LAN server, no matter what CORS headers it sends.
 * `http://localhost` (and `127.0.0.1` / `[::1]`) are "potentially trustworthy"
 * and exempt. `pageProtocol` defaults to the current page's protocol.
 *
 * The fix for a blocked URL is an HTTPS origin — the device's `✦.book.pub`
 * forwarding address, or running the app on the same machine.
 */
export function isMixedContentBlocked(url: string, pageProtocol?: string): boolean {
  const proto = pageProtocol ?? (typeof location !== 'undefined' ? location.protocol : 'http:');
  if (proto !== 'https:') return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false; // not an absolute URL — nothing to block (or a relative path)
  }
  if (u.protocol !== 'http:') return false;
  const h = u.hostname;
  const trustworthy = h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '::1';
  return !trustworthy;
}

/**
 * Access keys for published servers, which want theirs on every request. Each is kept with
 * the origin of the server it belongs to, and no other server is ever sent it.
 */
const SERVER_TOKENS_KEY = 'openbook.serverTokens';
/** Where the one key used to be, without saying whose it was. */
const UNNAMED_TOKEN_KEY = 'openbook.serverToken';

/**
 * A library on another computer that the desktop app is connected to directly. It has no
 * address that anything could fetch: the app knows the connection by its id, and proves itself
 * with a key that no page sees. So it is never given an access key or a sign-in.
 */
const DIRECT = 'openbook-direct:';
export const directAddress = (id: string): string => DIRECT + id;
/** The id of the connection, or `null` if the library on `server` is reached in another way. */
export const directLibrary = (server: string | null | undefined): string | null =>
  (server?.startsWith(DIRECT) && server.slice(DIRECT.length)) || null;

const originOf = (server: string | null | undefined): string | null => {
  try {
    const {protocol, origin} = new URL(server ?? '');
    return protocol === 'https:' || protocol === 'http:' ? origin : null;
  } catch {
    return null;
  }
};

/** Whether both addresses are on the same server: scheme, host and port are the same. */
export const isSameServer = (a: string | null, b: string | null): boolean => originOf(a) !== null && originOf(a) === originOf(b);

function readServerTokens(): Record<string, string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(SERVER_TOKENS_KEY) ?? '{}');
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as Record<string, string> : {};
  } catch {
    return {};
  }
}

function writeServerToken(origin: string, token: string | null): void {
  const tokens = readServerTokens();
  if (token) tokens[origin] = token;
  else delete tokens[origin];
  if (Object.keys(tokens).length) localStorage.setItem(SERVER_TOKENS_KEY, JSON.stringify(tokens));
  else localStorage.removeItem(SERVER_TOKENS_KEY);
}

/** Once, after an update: a key stored without its server goes to the library that is open.
 *  The one on this device needs none, so there it is dropped. This runs before another
 *  library can open. */
function nameStoredToken(): void {
  const token = localStorage.getItem(UNNAMED_TOKEN_KEY)?.trim();
  if (token === undefined) return;
  localStorage.removeItem(UNNAMED_TOKEN_KEY); // first: it must never wait for another library
  const origin = originOf(getServerUrlOverride());
  if (token && origin && !readServerTokens()[origin]) writeServerToken(origin, token);
}

/** The access key for `server`, or `null` if none is stored for it. */
export function getServerToken(server: string | null | undefined): string | null {
  if (typeof localStorage === 'undefined') return null;
  nameStoredToken();
  const origin = originOf(server);
  const token = origin && readServerTokens()[origin];
  return typeof token === 'string' && token ? token : null;
}

/** Set (or clear, with `null`) the access key for `server`. Notifies
 *  {@link onServerOverrideChange} subscribers if the open library is there, so that a new
 *  key alone rebuilds the client in place (no reload). */
export function setServerToken(server: string | null, token: string | null): void {
  if (typeof localStorage === 'undefined') return;
  const origin = originOf(server);
  const next = token?.trim() || null;
  if (!origin || next === getServerToken(server)) return;
  writeServerToken(origin, next);
  if (isSameServer(server, getServerUrlOverride())) notifyConnectionChange();
}

/** @deprecated Use {@link getServerToken}, which says whose key it is. This is the one for the
 *  server that is set as open. */
export const getServerTokenOverride = (): string | null => getServerToken(getServerUrlOverride());

/** @deprecated Use {@link setServerToken}. This sets the key for the server that is set as open:
 *  set another one with {@link setServerUrlOverride} first. */
export const setServerTokenOverride = (token: string | null): void => setServerToken(getServerUrlOverride(), token);

/**
 * The caller's identity, sent on every data-server request (OB-165). Distinct
 * from the access token above: that's the instance reachability secret, this is
 * *who you are*. Two INDEPENDENT parts, owned by different providers, so neither
 * clobbers the other:
 *  - the **JWS** — a live, short-lived verified assertion held in memory
 *    (AccountProvider sets it on sign-in, refreshes it before expiry, clears it
 *    on sign-out);
 *  - the **guest name** — persisted so even anonymous edits carry a label across
 *    reloads (PreferencesProvider mirrors the profile display name).
 * The data client reads both fresh per request via {@link getIdentityCredential}.
 */
import type {IdentityCredential} from './client.js';

let identityJws: string | null = null;
/** The server {@link identityJws} was made for: its URL, or null for the app's own one. */
let identityServer: string | null = null;
/** The server of the library this window has open. Not read from the shared storage once a
 *  client was built: another window may have opened another library since. */
let openServer: string | null | undefined;
/** Somebody chose that server by its address, and it isn't the one this app comes with. */
let openChosen = true;
let guestName: string | null = null;
const GUEST_NAME_KEY = 'openbook.guestName';

/** The server of the library this window has open, or null for the app's own one. */
export function getIdentityServer(): string | null {
  return openServer === undefined ? getServerUrlOverride() : openServer;
}

/** Whether that server was chosen by its address: anybody can run one, so it isn't trusted as
 *  the app's own is. */
export const isChosenServer = (): boolean => getIdentityServer() !== null && openChosen;

/**
 * What a client of `server` presents. Each library gets its own identity: a client never
 * presents the one made for another server, also not while the window goes from one
 * library to the next. Call this when building the client of the library that opens.
 * `chosen` is false for a server that whoever built the app has set. If that is another
 * library than before, {@link onLibraryOpen} subscribers hear of it.
 */
export function identityFor(server: string | null, chosen = true): {getIdentity: () => IdentityCredential; subscribeIdentity: typeof onIdentityChange} {
  const another = server !== getIdentityServer() || chosen !== openChosen;
  openServer = server;
  openChosen = chosen;
  if (another) notify(libraryListeners);
  return {getIdentity: () => credentialFor(server), subscribeIdentity: onIdentityChange};
}

const libraryListeners = new Set<() => void>();

/** Hears when this window goes on to another library, once that one is the one identities are
 *  for. The address it is chosen by ({@link onServerOverrideChange}) changes before that. */
export function onLibraryOpen(listener: () => void): () => void {
  libraryListeners.add(listener);
  return () => void libraryListeners.delete(listener);
}

/** The identity for the library this window has open (verified JWS + guest label). */
export function getIdentityCredential(): IdentityCredential {
  return credentialFor(getIdentityServer());
}

function credentialFor(server: string | null): IdentityCredential {
  const name =
    guestName ?? (typeof localStorage !== 'undefined' ? localStorage.getItem(GUEST_NAME_KEY) : null);
  return {
    jws: (identityServer === server && identityJws) || undefined,
    guestName: name && name.trim() ? name.trim() : undefined,
  };
}

// ── Identity-change notification (cross-server blank-page fix) ────────────────
// The data client bakes the identity into its live-stream (`/api/live`) URL when
// the EventSource opens — an EventSource can't send headers, so the JWS rides the
// query — and that URL is then FROZEN for the life of the connection. One-shot
// content fetches (`getPage`) instead read the identity fresh per request. So
// after a sign-out / account switch / token refresh, the streamed nav list keeps
// asserting the OLD identity while content uses the NEW (or dropped) one: the
// list can outrank the content and show titles for pages whose bodies now 401/404
// (the "titles show, content blank" symptom on a lapsed remote-server identity).
// The client subscribes here so it can rebuild the live stream when the credential
// ACTUALLY changes, keeping both axes on the same identity.
type IdentityChangeListener = () => void;
const identityListeners = new Set<IdentityChangeListener>();

/**
 * Subscribe to identity-credential changes — a new/cleared verified JWS, or a
 * changed guest label. Returns an unsubscribe. Fires only on a real value change
 * (the setters below dedupe), so a caller can rebuild a baked-in connection
 * without churning it on every no-op set.
 */
export function onIdentityChange(listener: IdentityChangeListener): () => void {
  identityListeners.add(listener);
  return () => void identityListeners.delete(listener);
}

const notifyIdentityChange = (): void => notify(identityListeners);

/** Set the verified identity assertion (JWS) for the library this window has open, or
 *  `null` to act as a guest, whichever one it is. */
export function setIdentityToken(jws: string | null): void {
  const next = jws && jws.length > 0 ? jws : null;
  const server = getIdentityServer();
  if (next === identityJws && (next === null || server === identityServer)) return; // no real change — don't churn the live stream
  identityJws = next;
  identityServer = server;
  notifyIdentityChange();
}

/** Set the guest display label, persisted so anonymous edits stay attributed. */
export function setGuestName(name: string | null): void {
  const next = name && name.trim() ? name.trim() : null;
  const changed = next !== guestName;
  guestName = next;
  if (typeof localStorage !== 'undefined') {
    if (guestName) localStorage.setItem(GUEST_NAME_KEY, guestName);
    else localStorage.removeItem(GUEST_NAME_KEY);
  }
  if (changed) notifyIdentityChange();
}

/**
 * The canonical audience the library on this device is exposed under (OB-202). When forwarding
 * is on, the instance binds its identity `audience` to its `<prefix>.book.cloud`
 * host with `requireAudience` (OB-177) — so the edge-minted, aud-scoped viewer JWS
 * verifies, and a token for a *different* site is rejected. The catch: the local
 * owner reaches the SAME server over loopback/IPC, so their own identity token must
 * be minted for this same host (one shared audience — not the deferred
 * multi-audience case), or `requireAudience` would lock the owner out. The
 * forwarding flow records the host here; AccountProvider reads it to scope the
 * owner's token for that library, and for no other one. Persisted so a relaunch scopes
 * correctly *before* the tunnel re-dials.
 */
const FORWARDING_AUDIENCE_KEY = 'openbook.forwarding.audience';

/** The site-forwarding root moved `*.book.pub` → `*.book.cloud`; an audience
 *  recorded before the move can never mint again (the issuer only allowlists the
 *  new root), so it must be healed on read — see {@link getForwardingAudience}. */
const STALE_AUDIENCE_SUFFIX = '.book.pub';
const CANONICAL_AUDIENCE_SUFFIX = '.book.cloud';

/**
 * The canonical forwarded host to scope identity tokens to, or `null` if off.
 *
 * Heals a stale pre-migration value in passing: an audience persisted as
 * `<prefix>.book.pub` (before the `*.book.cloud` root move) is rewritten to
 * `<prefix>.book.cloud` and stored back — mirroring the host heal in
 * `ForwardingClient.start()`, which adopts the account's fresh canonical host on
 * attach. Without this, every identity mint keeps asking for an audience the
 * issuer can no longer grant.
 */
export function getForwardingAudience(): string | null {
  if (typeof localStorage === 'undefined') return null;
  const value = localStorage.getItem(FORWARDING_AUDIENCE_KEY);
  const host = value && value.trim().length > 0 ? value.trim() : null;
  if (!host) return null;
  if (host.endsWith(STALE_AUDIENCE_SUFFIX)) {
    const healed = host.slice(0, -STALE_AUDIENCE_SUFFIX.length) + CANONICAL_AUDIENCE_SUFFIX;
    localStorage.setItem(FORWARDING_AUDIENCE_KEY, healed);
    return healed;
  }
  return host;
}

/** Set (or clear, with `null`) the forwarded host the owner's token is scoped to. */
export function setForwardingAudience(host: string | null): void {
  if (typeof localStorage === 'undefined') return;
  if (host && host.trim().length > 0) {
    localStorage.setItem(FORWARDING_AUDIENCE_KEY, host.trim());
  } else {
    localStorage.removeItem(FORWARDING_AUDIENCE_KEY);
  }
}
