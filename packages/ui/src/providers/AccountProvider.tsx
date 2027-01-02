import React, {createContext, PropsWithChildren, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {
  API,
  AccountClient,
  AccountError,
  decodeIdentity,
  getForwardingAudience,
  getIdentityCredential,
  getIdentityServer,
  getServerUrlOverride,
  isChosenServer,
  isSameServer,
  onLibraryOpen,
  resolveAccountUrl,
  setIdentityToken,
  type AccountSettings,
  type OwnSite,
} from '@book.dev/sdk';
import {audienceOf, keepsThisLibrary, servesThisPage, takesIdentity} from './identityTarget';
import {usePlatformCapabilities, type AccountSecretStore} from './PlatformCapabilitiesProvider';
import {usePreferences, mergePreferences, type Preferences, type DeepPartial} from './PreferencesProvider';
import {isLibrary, readList, storedAddresses, useLibrary, writeLibraries, type Library} from './LibraryProvider';
import {
  NOTHING_HERE, answered, editOnDevice, forServer, fromEarlier, hasUnsent, hear, isOlder, mayDiffer, onDevice, oneAtATime, readDevice,
  foundIn, inRow, joined, librariesIn, ofUnknown, recordIn, sinceEarlier, startAccount, storedRecord, unsentIn, withOwnSites, writeDevice,
  type EarlierNotes, type LibraryRecord, type SentList,
} from './accountLibraries';
import {useOptionalData} from '@/data/DataProvider';
import {t} from '@/i18n';
import {answerWithin} from '@/lib/answerWithin';
import {clearCommentDrafts} from '@/lib/commentDrafts';
import {forgetReturnPlace, rememberReturnPlace, SIGN_IN_WINDOW, type SignInResultMessage} from '@/lib/signInReturn';
import {answerSignIn, forgetPersonsAnswers, keepAnswersFor, onOtherAnswers, signInAnswer, trustSavedLibraries} from '@/lib/signInServers';
import {accountIsHere, identityUnavailable, opensSignedIn, personLeft, signingOut, signInStarts, trackPerson} from '@/lib/person';

/**
 * Signs the app in to account.book.pub via the deep-link flow and keeps the
 * user's settings synced there (the account service stores settings only; the
 * data server stays single-tenant and untouched).
 *
 * Sign-in: open `/api/connect` in the browser (desktop in the system browser,
 * web in a popup); the account service runs OAuth, mints a one-shot device
 * token, and redirects back — to the desktop's `openbook://auth-callback` deep
 * link, or the web shell's `/account/callback` page, which both hand the token
 * here. The token is then a bearer for `/api/settings`.
 *
 * Sync: pull on connect / app open (remote wins), then push the
 * `{preferences, libraries}` blob on local change (debounced, last-writer-wins).
 * The library list is written under BOTH `libraries` (new wire key, LIB-6) and
 * the legacy `workspaces` key, and read back as `libraries ?? workspaces`, so a
 * client and an account server on either side of the rename interoperate with no
 * data loss (the account service mirrors the two keys as well).
 *
 * Multi-account (OB-194): the client holds a **list** of connected accounts and
 * an **active** one. Sign-in *adds* an account rather than replacing the current
 * one; the active account is the identity presented to the data server and the
 * one whose settings sync. Each account's device token is stored separately and
 * namespaced (OS keychain on desktop, namespaced `localStorage` on web/dev) —
 * no cross-account leakage. The single-account fields below keep reflecting the
 * ACTIVE account, so a lone account behaves exactly as it did before.
 */

export type AccountStatus = 'disconnected' | 'connecting' | 'syncing' | 'connected' | 'error';

/**
 * Whether the active account's service can mint identity JWSes at all.
 * `unconfigured` is TERMINAL for the session (the service answered 501 —
 * issuance is disabled there, and no "refresh" will change that), which the UI
 * uses to explain a refused publish instead of offering a retry loop. Transient
 * mint failures never touch this — it only moves on a definitive answer.
 */
export type IdentityIssuance = 'unknown' | 'ok' | 'unconfigured';

/** One connected account in the multi-account list. Carries only non-secret
 *  metadata — the device token lives in the per-account secret store. */
export interface ConnectedAccount {
  /** Stable local id for this account slot (namespaces its token + index row). */
  id: string;
  /** Display label — the active-persona email, else the name/account host. */
  name: string;
  /** The active-persona email (lowercased) when the identity JWS asserts one. */
  email: string | null;
  /** The person's own name, when their identity gives one. */
  personName: string | null;
  /** The account service base URL this account signed in to. */
  accountUrl: string;
  /** Connection status. The ACTIVE account tracks the live status; the others are
   *  dormant (reported as `connected` until they are made active). */
  status: AccountStatus;
  /** This slot is an able-backed OpenBook identity, not a sync-account bearer. */
  identityOnly: boolean;
  /** The identity last seen for this account, as `issuer#subject`. */
  subject: string | null;
  /** Its sign-in was refused, or its key is gone. It stays listed, and in use if it
   *  was, until the person signs in again or removes it. */
  needsSignIn: boolean;
}

/** Somebody whose sign-in the open library doesn't get, because they haven't agreed to that. */
export interface Visit {
  /** The address of the library's server. */
  server: string;
  /** Who it is, as `issuer#subject`. */
  who: string;
  /** They said “Not now”, so they aren't asked again until they want to be. */
  declined: boolean;
}

interface AccountContextValue {
  status: AccountStatus;
  connected: boolean;
  /** The device bearer token of the ACTIVE account, for same-app account API
   *  calls (e.g. forwarding's POST /api/sites). Null when disconnected. Treat as
   *  a secret. */
  token: string | null;
  /** The label this device registers under (shown in the account dashboard). */
  deviceName: string;
  /** ISO timestamp of the active account's last successful server sync, or null. */
  lastSyncedAt: string | null;
  /** A human-readable error from the last failed action, or null. */
  error: string | null;
  /** The active account's service base URL (for an "open dashboard" link). */
  accountUrl: string;
  /** Whether this same-origin server exposes able delegated sign-in. The provider
   * owns and caches the capability probe so settings copy never probes again. */
  ableMode: boolean;
  /** Start the deep-link sign-in flow (additive — see {@link addAccount}). */
  signIn: () => void;
  /** Complete sign-in from a manually pasted code — the dev/fallback path for when
   *  the `openbook://` deep link can't fire (the user dismisses the "open app?"
   *  prompt and pastes the code instead). Accepts a bare token or the whole
   *  `openbook://auth-callback#token=…` URL. */
  submitCode: (raw: string) => void;
  /** Stop waiting for a sign-in. An account already in use is not affected. */
  cancel: () => void;
  /** A sign-in was started here and has not come back yet. */
  signInPending: boolean;
  /** Forget the token of account `id`, or of the ACTIVE one. Able-backed slots also
   * remove their server-held refresh credential. If it was in use and other accounts
   * remain, switches to one. Name the account where a person was asked about it:
   * another one can come into use before they answer. */
  signOut: (id?: string) => void;
  /** The person is only a visitor in the open library, and can change that. */
  visit: Visit | null;
  /** Whether to use the sign-in there. Counts only for the visit that they were asked about. */
  answerVisit: (visit: Visit, yes: boolean) => void;
  /** Ask them again. */
  askVisit: () => void;
  /** Pull-then-push a reconciliation now (for the active account). */
  syncNow: () => void;

  // ── Multi-account (OB-194) ─────────────────────────────────────────────────
  /** Every connected account, in connection order. */
  accounts: ConnectedAccount[];
  /** The id of the active account, or null when none is connected. */
  activeAccountId: string | null;
  /** Make `id` the active account: presents its identity, syncs its settings. */
  setActiveAccount: (id: string) => void;
  /** Start the sign-in flow to ADD an account (alias of {@link signIn}; the flow
   *  is additive — a new sign-in never evicts the accounts already connected). */
  addAccount: () => void;
  /** Forget account `id` locally (token + metadata). Switches active away from it. */
  removeAccount: (id: string) => void;
  /** Hear of an account being signed out or removed here, before anything of it is
   *  forgotten. When it is `removed`, nothing should name it later. */
  onLeave?: (listener: (id: string, removed: boolean) => void) => () => void;
  /** The key of a signed-in account, in use or not. The web address needs its own
   *  account's key while another is in use. Null when there is none here. */
  keyOf?: (id: string) => Promise<string | null>;
  /** Re-mint the active identity JWS now (e.g. after forwarding on/off changes the
   *  required audience, OB-202). Resolves to the audience the issuer scoped the new
   *  token to, or null when unscoped / nothing minted / disconnected. */
  remintIdentity: () => Promise<string | null>;
  identityHere: IdentityHere;
  /** Whether the active account's service issues identities at all — see
   *  {@link IdentityIssuance}. `unconfigured` means a refresh can never succeed. */
  identityIssuance: IdentityIssuance;
  /** A previously-verified identity has LAPSED and could not be refreshed (the JWS
   *  expired with a failing re-mint, or the device token was revoked). Drives a
   *  visible "reconnect / sign in again" affordance so a reader is never silently
   *  dropped to anonymous behind a blank page. Cleared on a successful re-mint or a
   *  deliberate sign-out. Distinct from `identityIssuance === 'unconfigured'`, the
   *  expected named-guest mode, which never sets this. */
  identityExpired: boolean;

  // ── Signed-in library discovery (LM-4) ──────────────────────────────────────
  /** The active account's synced library list — the libraries the user has
   *  configured across their devices, as last pulled from / pushed to the account
   *  service, without those removed here since. Empty when signed out. MVP: read
   *  straight off the synced settings blob (no dedicated account directory API).
   *  The switcher uses it to show a "From your account" group. */
  syncedLibraries: Library[];
  /** The last sign-in that came back to this window, for {@link SignedInNotice}. */
  signedIn: {name: string | null} | null;
}

const AccountContext = createContext<AccountContextValue | null>(null);

/** The active account's identity for the library on this computer. The window can show a
 *  library from another server, and each library gets its own identity. */
export interface IdentityHere {
  /** The identity, made now if there is none. Null when none can be made. */
  ask: () => Promise<string | null>;
  /** The one there is, without asking anybody. */
  kept: () => string | null;
  /** Makes a new one, and resolves to whom it is really made out, if to anybody. */
  remint: () => Promise<string | null>;
  /** Counts the ones made while another library is open. */
  made: number;
}

/** Base backoff before retrying a FAILED identity refresh, so a transient outage
 *  can't kill the refresh loop and let the JWS silently expire (cross-server blank
 *  pages). Jittered per attempt — see {@link identityRetryDelay}. */
const IDENTITY_RETRY_MS = 20_000;

/** The retry backoff with ±30% random jitter per attempt, so a correlated mass
 *  token-expiry (many clients whose tokens lapse together) doesn't retry the
 *  account mint endpoint in lockstep and stampede it. */
function identityRetryDelay(): number {
  const jitter = (Math.random() * 2 - 1) * 0.3; // ∈ [-0.3, +0.3]
  return Math.round(IDENTITY_RETRY_MS * (1 + jitter));
}

const DEVICE_ID_KEY = 'openbook.deviceId';
/** The account list (non-secret metadata only). */
const INDEX_KEY = 'openbook.accounts';
/** Which id an account had here before it was signed out, by subject. Its web address is
 *  stored under that id, so signing in again has to find the same one. */
const FORMER_KEY = 'openbook.accounts.former';
/** Accounts that were removed and whose key may still be stored, and whether it is an able
 *  one. Written before the key is deleted, so that a removal which was cut short still
 *  counts: such an account is gone when a window starts, and its key is deleted then.
 *  If the app ever gets another identity, this record has to move there with the keys. */
const UNDELETED_KEY = 'openbook.accounts.undeleted';
/** How long the end of an able session may take. Signing in to it again waits for that. */
const END_SESSION_LIMIT_MS = 10_000;
/** The active account id. */
const ACTIVE_KEY = 'openbook.accounts.active';
/** Pre-OB-194 single-account record (`{token, connectedAt, lastServerUpdatedAt}`),
 *  migrated into the namespaced store on first load. */
const LEGACY_KEY = 'openbook.account';
/** Per-account device-token slot for the localStorage fallback store. */
const TOKEN_KEY_PREFIX = 'openbook.account.token.';

/** Cross-window handoff (web): the callback page hands the minted token to the
 *  running app over this BroadcastChannel (popup case) or localStorage key
 *  (same-tab fallback). Exported so the web `/account/callback` page reuses the
 *  exact contract. */
export const ACCOUNT_CHANNEL = 'openbook.account';
export const ACCOUNT_HANDOFF_KEY = 'openbook.account.handoff';

/** The message a callback page sends; `state` echoes the sign-in's CSRF nonce. */
interface AccountTokenMessage {
  type: 'openbook-account-token';
  token: string;
  state: string;
}

/**
 * Deliver a token from a web callback page to the running app. A popup posts on
 * the BroadcastChannel (the opener can't be relied on cross-origin); a same-tab
 * fallback writes the localStorage key the app reads on its next load.
 */
export function handoffAccountToken(token: string, state: string, mode: 'broadcast' | 'storage'): void {
  const msg: AccountTokenMessage = {type: 'openbook-account-token', token, state};
  if (mode === 'broadcast') {
    try {
      const bc = new BroadcastChannel(ACCOUNT_CHANNEL);
      bc.postMessage(msg);
      bc.close();
    } catch {
      /* fall through to storage below */
    }
  }
  try {
    if (mode === 'storage') localStorage.setItem(ACCOUNT_HANDOFF_KEY, JSON.stringify(msg));
  } catch {
    /* ignore (private mode / quota) */
  }
}

/** Web only: the return page is a separate window that waits for this answer. */
function answerSignInWindow(message: SignInResultMessage): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const bc = new BroadcastChannel(ACCOUNT_CHANNEL);
  bc.postMessage(message);
  bc.close();
}

/** One persisted account row (metadata only — token lives in the secret store). */
interface StoredIndexRow extends LibraryRecord, EarlierNotes {
  id: string;
  name: string;
  email: string | null;
  /** See {@link ConnectedAccount.personName}. Missing on entries of older versions. */
  personName?: string | null;
  /** `iss#sub` from the identity JWS, when asserted — dedupes re-sign-in of the
   *  same account into the same slot. Null when the issuer issues no identity. */
  subject: string | null;
  accountUrl: string;
  connectedAt: number;
  lastServerUpdatedAt: string | null;
  /** A server-bridged identity assertion, not an account-service device token.
   * It authenticates data requests but deliberately does no settings sync or
   * forwarding-account API work. */
  identityOnly?: boolean;
  /** See {@link ConnectedAccount.needsSignIn}. Kept so a restart still shows it. */
  needsSignIn?: boolean;
  /** The settings on this device are still those of the account before, as this one's
   *  couldn't be read yet. */
  awaitsSettings?: boolean;
  /** While it leaves: the person removed it, rather than signing it out. */
  removed?: boolean;
}

/** Identity facts decoded from a freshly minted JWS (for labelling/dedup). */
interface Persona {
  subject: string;
  email: string | null;
  name: string | null;
  /** The audience the issuer actually scoped the minted token to (OB-202), or null. */
  aud: string | null;
}

/** Whom an account-service identity names, or null when it can't be read. */
function personaOf(identity: string): Persona | null {
  const decoded = decodeIdentity(identity);
  if (!decoded) return null;
  return {
    subject: `${decoded.claims.iss}#${decoded.claims.sub}`,
    email: decoded.claims.email ? decoded.claims.email.toLowerCase() : null,
    name: decoded.claims.name ?? null,
    // The aud the issuer ACTUALLY bound the token to (it only honours `aud`
    // when it runs an allowlist) — the forwarding bind requires the audience
    // only on a genuinely host-scoped token (OB-202).
    aud: decoded.claims.aud ?? null,
  };
}

function bridgedIdentity(token: string): {persona: Persona; issuer: string; expiresAt: number} | null {
  const decoded = decodeIdentity(token);
  if (
    !decoded ||
    decoded.header.alg !== 'EdDSA' ||
    typeof decoded.claims.exp !== 'number' ||
    decoded.claims.exp * 1000 <= Date.now()
  ) return null;
  return {
    issuer: decoded.claims.iss,
    persona: {
      subject: `${decoded.claims.iss}#${decoded.claims.sub}`,
      email: decoded.claims.email?.trim().toLowerCase() || null,
      name: decoded.claims.name ?? null,
      aud: decoded.claims.aud ?? null,
    },
    expiresAt: decoded.claims.exp * 1000,
  };
}

class AbleRefreshError extends Error {
  constructor(readonly status: number) {
    super('able identity refresh failed');
  }
}

/**
 * Pull a device token out of a manually pasted value, so the user can paste
 * whatever they managed to copy: a bare token, the full
 * `openbook://auth-callback#token=…&state=…` URL the browser tried to open, a
 * web `…/account/callback#token=…` URL, or just a `#token=…` fragment. Returns
 * the token, or null when nothing usable is found.
 */
export function extractToken(raw: string): string | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  // Anything carrying `token=…` (URL, query, or fragment) — take that value.
  const m = s.match(/[#?&]token=([^&\s#]+)/) ?? s.match(/^token=([^&\s#]+)/);
  if (m) {
    try {
      return decodeURIComponent(m[1]);
    } catch {
      return m[1];
    }
  }
  // Otherwise treat it as a bare token, unless it's clearly a URL or has spaces.
  if (/\s/.test(s) || s.includes('://')) return null;
  return s;
}

const rand = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().replace(/-/g, '')
    : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);

/** A stable per-install id, so re-connecting replaces this device's token. */
function deviceId(): string {
  if (typeof localStorage === 'undefined') return 'web';
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = rand().slice(0, 12);
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

/** A fresh local id for a new account slot. */
const newAccountId = (): string => rand().slice(0, 12);

function readFormerIds(): Record<string, string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(FORMER_KEY) ?? '{}');
    return stored && typeof stored === 'object' ? stored as Record<string, string> : {};
  } catch {
    return {};
  }
}

function rememberId(row: StoredIndexRow | undefined): void {
  if (!row?.subject) return;
  try {
    localStorage.setItem(FORMER_KEY, JSON.stringify({...readFormerIds(), [row.subject]: row.id}));
  } catch {
    /* it then gets a new id */
  }
}

/** The id for an account that is not in the list: the one it had before, if any. */
function idFor(persona: Persona | null, rows: StoredIndexRow[]): string {
  const former = persona && Object.entries(readFormerIds()).find(([subject]) => subject === persona.subject)?.[1];
  return typeof former === 'string' && former && !rows.some((row) => row.id === former) ? former : newAccountId();
}

function readUndeleted(): Record<string, boolean> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(UNDELETED_KEY) ?? '{}');
    return stored && typeof stored === 'object' ? stored as Record<string, boolean> : {};
  } catch {
    return {};
  }
}

/** Notes that the key of account `id` is still stored, or with null that it isn't. */
function noteUndeleted(id: string, able: boolean | null): void {
  const {[id]: noted, ...rest} = readUndeleted();
  if (able === null && noted === undefined) return;
  const next = able === null ? rest : {...rest, [id]: able};
  try {
    if (Object.keys(next).length) localStorage.setItem(UNDELETED_KEY, JSON.stringify(next));
    else localStorage.removeItem(UNDELETED_KEY);
  } catch {
    /* it is then not tried again */
  }
}

/** The name an identity gives a person, unless it is only their address again. */
function givenName(persona: Persona | null): string | null {
  const name = persona?.name?.trim();
  return name && name.toLowerCase() !== persona?.email ? name : null;
}

/** The name an account had before {@link StoredIndexRow.personName} was stored apart.
 *  `name` held it only where there was no address; otherwise it was a label. */
function earlierName(row: StoredIndexRow): string | null {
  return row.personName === undefined && !row.email && row.subject && row.name !== 'Account'
    && row.name !== accountHostLabel(row.accountUrl) ? row.name : null;
}

/** Which account OpenBook uses once `id` is signed out. */
export function accountAfter<T extends {id: string; needsSignIn?: boolean}>(accounts: T[], id: string): T | undefined {
  const remaining = accounts.filter((account) => account.id !== id);
  return remaining.find((account) => !account.needsSignIn) ?? remaining[0];
}

/** A readable fallback label for an account (its service host, e.g. `account.book.pub`). */
function accountHostLabel(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url.replace(/^https?:\/\//, '');
  }
}

/** The stored account list, or null when it can't be read. */
function readStoredIndex(): StoredIndexRow[] | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const v = JSON.parse(localStorage.getItem(INDEX_KEY) ?? '[]') as unknown;
    if (!Array.isArray(v)) return null;
    return v.filter((r): r is StoredIndexRow => !!r && typeof (r as StoredIndexRow).id === 'string').map((r) => ({
      ...r,
      ...storedRecord(r),
      unsentLibraries: librariesIn(r.unsentLibraries),
      sentLibraryIds: Array.isArray(r.sentLibraryIds) ? r.sentLibraryIds : undefined,
    }));
  } catch {
    return null;
  }
}

const readIndex = (): StoredIndexRow[] => readStoredIndex() ?? [];

/** The accounts when a window starts: without those whose removal was cut short, or is
 *  under way in another window. */
function readIndexAtStart(): StoredIndexRow[] {
  const leaving = readUndeleted();
  return readIndex().filter((row) => leaving[row.id] === undefined);
}

/** Stores the account list, and says whether that worked (private mode / quota). */
function writeIndex(rows: StoredIndexRow[]): boolean {
  try {
    localStorage.setItem(INDEX_KEY, JSON.stringify(rows));
    return true;
  } catch {
    return false;
  }
}

function readActiveId(): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(ACTIVE_KEY) || null;
  } catch {
    return null;
  }
}

/**
 * The persisted active account id, readable synchronously outside React. The
 * desktop shell uses this to namespace per-account secret slots that are
 * constructed before any provider mounts — e.g. the forwarding site-identity
 * keychain slot (`forwarding.site-identity.<accountId>`, NAME-2), so an
 * account switch selects that account's identity instead of clobbering the
 * global slot. Null while signed out.
 */
export const readActiveAccountId = (): string | null => readActiveId();

function writeActiveId(id: string | null): void {
  try {
    if (id) localStorage.setItem(ACTIVE_KEY, id);
    else localStorage.removeItem(ACTIVE_KEY);
  } catch {
    /* ignore */
  }
}

/** The pre-OB-194 single-account record, if one is still stored. */
function readLegacy(): {token: string; connectedAt?: number; lastServerUpdatedAt?: string | null} | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as {token?: unknown; connectedAt?: number; lastServerUpdatedAt?: string | null};
    return v && typeof v.token === 'string' && v.token ? {token: v.token, connectedAt: v.connectedAt, lastServerUpdatedAt: v.lastServerUpdatedAt ?? null} : null;
  } catch {
    return null;
  }
}

/**
 * The fallback secret store (web shell, and unsigned desktop dev builds): each
 * account's device token under its own namespaced `localStorage` key, mirroring
 * the desktop's per-account keychain entries. A signed desktop build supplies a
 * keychain-backed {@link AccountSecretStore} via `platform.account.secretStore`.
 */
function localStorageSecretStore(): AccountSecretStore {
  return {
    async get(id) {
      try {
        return typeof localStorage !== 'undefined' ? localStorage.getItem(TOKEN_KEY_PREFIX + id) : null;
      } catch {
        return null;
      }
    },
    async set(id, token) {
      try {
        localStorage.setItem(TOKEN_KEY_PREFIX + id, token);
      } catch {
        /* ignore */
      }
    },
    async delete(id) {
      try {
        localStorage.removeItem(TOKEN_KEY_PREFIX + id);
      } catch {
        /* ignore */
      }
    },
  };
}

// The pending sign-in's CSRF nonce, persisted so a same-tab redirect (the
// popup-blocked fallback) can still validate it after the app reloads.
// sessionStorage scope means it dies with the tab/app session — an unsolicited
// deep link that arrives with no sign-in in flight is rejected.
const PENDING_KEY = 'openbook.account.pending';
const PENDING_TTL_MS = 10 * 60 * 1000;
/** How long the account service may take to say who somebody is to this computer's library. */
const IDENTITY_LIMIT_MS = 10_000;
/** Longer than another window needs to store the able key it is renewing. */
const ABLE_RENEWAL_WAIT_MS = 3_000;

/** A sign-in we started: its CSRF nonce, and when. */
interface PendingSignIn {
  state: string;
  at: number;
}

function writePendingState(pending: PendingSignIn): void {
  try {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  } catch {
    /* ignore */
  }
}

function readPendingState(): PendingSignIn | null {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as {state?: unknown; at?: unknown};
    if (typeof v.state === 'string' && typeof v.at === 'number') return {state: v.state, at: v.at};
  } catch {
    /* ignore */
  }
  return null;
}

function clearPendingState(): void {
  try {
    sessionStorage.removeItem(PENDING_KEY);
  } catch {
    /* ignore */
  }
}

/** The blob mirrored to account.book.pub.
 *
 *  The library list is DUAL-WRITTEN under two wire keys that are mid-rename with
 *  the account service (LIB-6): `libraries` (new canonical) and `workspaces`
 *  (legacy). Both always hold the same value, so an old server — which stores the
 *  blob verbatim — still exposes `workspaces` to an old client, and an old client
 *  reading a new server's mirrored blob still finds its key. Incoming blobs are
 *  read as `libraries ?? workspaces` (prefer new). */
interface SyncBlob {
  preferences: Preferences;
  libraries: Library[];
  /**
   * Legacy alias of {@link SyncBlob.libraries}; always kept equal for back-compat.
   *
   * @deprecated Wire/persisted residue — removal target **v3.0.0** (see
   * `docs/wire-sunset.md`). Dual-written alongside `libraries` so an old account
   * server/client still finds a key. Stop WRITING it (and reading it in
   * {@link readIncomingLibraries}) only at v3.0.0, once no persisted account blob is
   * `workspaces`-only. Use {@link SyncBlob.libraries}.
   */
  workspaces: Library[];
  /** Says that a version saved this which hears the server's list before it sends its own.
   *  Earlier ones leave it out, and may have sent a list from long before. */
  librariesHeard: true;
}

/** The library list carried by an incoming (possibly old- or new-keyed) blob:
 *  prefer the new `libraries` key, fall back to the legacy `workspaces`. Returns
 *  null when neither key carries an array (so the caller leaves locals as-is). */
function readIncomingLibraries(settings: Record<string, unknown>): Library[] | null {
  if (Array.isArray(settings.libraries)) return settings.libraries as Library[];
  if (Array.isArray(settings.workspaces)) {
    // Migration observability (dev only, NO telemetry): a blob that carries ONLY
    // the legacy `workspaces` key means some producer hasn't adopted `libraries`
    // yet. Surfacing it locally lets us confirm the v3.0.0 cutover is safe. See
    // docs/wire-sunset.md.
    const nodeEnv = (globalThis as {process?: {env?: {NODE_ENV?: string}}}).process?.env?.NODE_ENV;
    if (nodeEnv !== 'production') {
      console.warn(
        '[wire-sunset] account sync blob carried the legacy `workspaces` key with no `libraries` (deprecated, removal v3.0.0)',
      );
    }
    return settings.workspaces as Library[];
  }
  return null;
}

/** The library list under both wire keys (dual-write, LIB-6). */
const libraryKeys = (libraries: Library[]): Omit<SyncBlob, 'preferences'> => ({libraries, workspaces: libraries, librariesHeard: true});

/** After a save that failed, the next one that nobody asked for waits this long, and twice as
 *  long after each further one. Whatever sets it off, a failing service gets few. */
const SAVE_PAUSE_MS = 5_000;
const LONGEST_SAVE_PAUSE_MS = 5 * 60_000;
/** How long the service has to say which web addresses the person's libraries have. The list doesn't wait for it. */
const OWN_SITES_LIMIT_MS = 15_000;

/** Whom a list on this device belongs to, also after that account was signed out. Two windows
 *  can each have signed the same person in, which makes two rows with one list. An account
 *  without a list on a server keeps one of its own. */
const personOf = (row: StoredIndexRow): string => `${row.identityOnly ? 'here:' : ''}${row.subject ?? row.id}`;

/** Whether this window's account is the one in use on this device. Another window can have
 *  gone on to another one, or signed out. */
const isInUseHere = (id: string | null): boolean => readActiveId() === id;

/** The copy of the list in use that earlier versions read. This one works without it. */
function copyForEarlier(list: Library[]): void {
  try {
    writeLibraries(list);
  } catch {
    /* ignore */
  }
}

/** Before anything reads a list: earlier versions stored one for the whole device. It goes to
 *  the account in use. If nobody can tell whose it is, it stays with nobody's. */
function giveListToItsAccount(): void {
  if (typeof localStorage === 'undefined') return;
  const rows = readIndexAtStart();
  const list = readList();
  const active = rows.find((row) => row.id === readActiveId());
  const device = readDevice();
  if (device) {
    // This version ran here before, but an earlier one may have since.
    const seen = onDevice(device).map((lib) => lib.serverUrl);
    const unknown = rows.length === 0 ? list.filter((lib) => !seen.includes(lib.serverUrl)) : [];
    if (unknown.length > 0) writeDevice(ofUnknown(device, unknown));
    const now = readIndex().map((row) => ({...row, ...inRow(sinceEarlier(recordIn(row), row, row.id === active?.id ? list : []))}));
    if (JSON.stringify(now) !== JSON.stringify(readIndex())) writeIndex(now);
    return;
  }
  // Where nobody ever signed in, it is the device's own.
  const isOwn = localStorage.getItem(INDEX_KEY) === null;
  writeDevice(isOwn ? {own: list, former: {}} : ofUnknown(NOTHING_HERE, active ? [] : list));
  if (rows.length > 0) {
    const isActive = (row: StoredIndexRow): boolean => !!active && personOf(row) === personOf(active);
    const unsentLibraries = rows.filter(isActive).flatMap((row) => row.unsentLibraries ?? []);
    writeIndex(readIndex().map((row) => {
      if (isActive(row)) return {...row, ...inRow(fromEarlier(list, {...active, unsentLibraries}, getServerUrlOverride()))};
      return row.unsentLibraries?.length ? {...row, ...inRow({libraries: row.unsentLibraries})} : row;
    }));
  }
}

export const AccountProvider: React.FC<PropsWithChildren<unknown>> = ({children}) => {
  const {account: platform, forwarding, forwardedHost, libraryWindows} = usePlatformCapabilities();
  const {preferences, update: updatePreferences} = usePreferences();
  const {libraries, replaceLibraries, keeper} = useLibrary();

  const [status, setStatus] = useState<AccountStatus>('disconnected');
  const [token, setToken] = useState<string | null>(null);
  const [identityOnly, setIdentityOnly] = useState(false);
  const [signedIn, setSignedIn] = useState<AccountContextValue['signedIn']>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<StoredIndexRow[]>(readIndexAtStart);
  const [activeAccountId, setActiveAccountId] = useState<string | null>(() => {
    const id = readActiveId();
    return id && readUndeleted()[id] === undefined ? id : null;
  });
  const [ableMode, setAbleMode] = useState(false);
  const [signInPending, setSignInPending] = useState(false);
  // The active account's synced library list (LM-4). Tracked separately from the
  // live LibraryProvider list so the switcher can label which libraries are
  // account-backed. Reset on sign-out; refreshed on every reconcile/push of the
  // active account.
  const [heardLibraries, setHeardLibraries] = useState<Library[]>([]);
  // One that was removed here is gone at once, whenever the server hears of it.
  const syncedLibraries = useMemo(
    () => heardLibraries.filter((heard) => libraries.some((lib) => !lib.onlyOpen && lib.serverUrl === heard.serverUrl)),
    [heardLibraries, libraries],
  );

  const client = useMemo(() => new AccountClient(), []);
  const accountUrlDefault = useMemo(() => resolveAccountUrl(), []);
  const name = useMemo(() => `OpenBook ${platform?.redirectUri?.startsWith('openbook:') ? 'Desktop' : 'Web'} · ${deviceId()}`, [platform]);

  // Per-account device-token storage: the OS keychain on a signed desktop build,
  // else a namespaced-localStorage fallback (web / desktop dev). Each account's
  // token sits in its own slot — no shared key, no cross-account leakage.
  const secretStore = useMemo<AccountSecretStore>(() => platform?.secretStore ?? localStorageSecretStore(), [platform]);
  const secretStoreRef = useRef(secretStore);
  secretStoreRef.current = secretStore;

  // The pending sign-in's CSRF state.
  const pendingState = useRef<PendingSignIn | null>(null);
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signInWindow = useRef<Window | null>(null);
  // The preferences this window last read from or sent to its account, so that only a change
  // made here is sent. And the account they are of: until that one's are here, none are sent.
  const syncedPreferences = useRef<string | null>(null);
  const preferencesOf = useRef<string | null | undefined>(undefined);
  /** The web addresses of each account's own libraries, once its service has said so. */
  const ownSites = useRef(new Map<string, OwnSite[]>());
  const askingSites = useRef(new Map<string, Promise<OwnSite[]>>());
  /** The accounts whose last save failed: how many in a row, and how long to pause. */
  const failedSaves = useRef(new Map<string, {times: number; until: number}>());
  // In-memory token cache for this session, so switching accounts is instant and
  // the sync effect can read the active token without an async round-trip.
  const tokensRef = useRef<Map<string, string>>(new Map());
  /** Accounts being signed out, until their keys are deleted: the keys are given to nobody
   *  any more, and signing in to one of them again waits, so that the new key stays. */
  const leavingRef = useRef(new Map<string, Promise<void>>());
  // >0 while an account is being activated (settings reconcile + identity mint in
  // flight). That syncs anyway, so the push of changes holds off meanwhile. A depth
  // counter (not a boolean) stays correct across the activate ⇄ forget recursion. A
  // ref (not state) so toggling it triggers no extra render.
  const activatingDepth = useRef(0);
  useState(() => { // once, before anything below asks the library what this person may do
    if (__OB_SAFE_EXPORT_VIEWER__) return;
    if (readIndex().length > 0 || readLegacy()) opensSignedIn();
    trustSavedLibraries(readIndexAtStart().map((row) => row.subject), storedAddresses());
    giveListToItsAccount();
  });
  // Counts them, so that a change made during one is sent after it.
  const [activations, setActivations] = useState(0);
  const beginActivating = useCallback((): (() => void) => {
    activatingDepth.current += 1;
    const ready = __OB_SAFE_EXPORT_VIEWER__ ? undefined : signInStarts();
    return () => {
      activatingDepth.current = Math.max(0, activatingDepth.current - 1);
      setActivations((count) => count + 1);
      ready?.();
    };
  }, []);
  // The key of a new sign-in whose settings are here already, until its account is
  // stored and in use. Meanwhile an answer to the account before it is late.
  const arriving = useRef<string | null>(null);
  // On the desktop, opening another library ends this provider and starts a new one, which has the say.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  // An account the person chose whose key is still being read from the store.
  const chosen = useRef<string | null>(null);

  // One shared capability probe for both copy selection and the sign-in action.
  // Calling signIn while the mount probe is in flight awaits this same promise,
  // so surfacing able mode in settings never adds duplicate network chatter.
  const ableProbeRef = useRef<Promise<boolean> | null>(null);
  const probeAbleMode = useCallback((): Promise<boolean> => {
    if (ableProbeRef.current) return ableProbeRef.current;
    const probing = (async () => {
      if (platform?.redirectUri || typeof window === 'undefined') return false;
      try {
        const serverOverride = getServerUrlOverride();
        const serverOrigin = serverOverride ? new URL(serverOverride).origin : window.location.origin;
        if (serverOrigin !== window.location.origin) return false;
        const probe = new URL(API.ableOauthAuthorize, `${serverOrigin}/`);
        probe.searchParams.set('probe', '1');
        const response = await fetch(probe, {cache: 'no-store'});
        return response.status === 204;
      } catch {
        return false;
      }
    })().then((delegated) => {
      if (ableProbeRef.current === probing) setAbleMode(delegated); // else another library is open
      return delegated;
    });
    ableProbeRef.current = probing;
    return probing;
  }, [platform]);

  useEffect(() => {
    void probeAbleMode();
  }, [probeAbleMode]);

  // Latest preferences, read inside async callbacks without re-binding.
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;

  // ── The account index (metadata) + active id, mirrored to localStorage. ──────
  const indexRef = useRef<StoredIndexRow[]>(accounts);
  indexRef.current = accounts;
  const activeIdRef = useRef<string | null>(activeAccountId);
  activeIdRef.current = activeAccountId;
  // False once this window couldn't store the list: then only its own copy counts.
  const indexStored = useRef(true);
  /** Changes the list. All windows share the stored one, so a change starts from what is
   *  stored now: an account that was removed in another window stays removed. While it is
   *  in use here, this window goes on with it but doesn't store it again. */
  const changeIndex = useCallback((change: (rows: StoredIndexRow[]) => StoredIndexRow[], added?: string) => {
    const stored = indexStored.current ? readStoredIndex() : null;
    const removed = stored ? indexRef.current.filter((row) => !stored.some((other) => other.id === row.id)) : [];
    const rows = change(stored ? [...stored, ...removed.filter((row) => row.id === activeIdRef.current)] : indexRef.current);
    indexRef.current = rows;
    setAccounts(rows);
    indexStored.current = writeIndex(rows.filter((row) => row.id === added || !removed.some((other) => other.id === row.id)));
  }, []);
  /** Adds or replaces an account. Another entry of the same person gets its list, too. */
  const upsertRow = useCallback(
    (row: StoredIndexRow) => changeIndex((rows) => [
      ...rows.filter((r) => r.id !== row.id).map((r) => (personOf(r) === personOf(row) ? {...r, ...inRow(recordIn(row))} : r)),
      row,
    ], row.id),
    [changeIndex],
  );
  const patchRow = useCallback(
    (id: string, patch: Partial<StoredIndexRow>) => changeIndex((rows) => rows.map((r) => (r.id === id ? {...r, ...patch} : r))),
    [changeIndex],
  );
  const commitActiveId = useCallback((id: string | null) => {
    activeIdRef.current = id;
    setActiveAccountId(id);
    writeActiveId(id);
  }, []);

  /** Whether answers to `tok` are about the account in use. The person can switch, sign
   *  in or sign out while one is out, so ask again after every wait. */
  const inUse = useCallback((tok: string): boolean => {
    if (arriving.current) return arriving.current === tok;
    const id = activeIdRef.current;
    return id !== null && tokensRef.current.get(id) === tok;
  }, []);

  /** What the status goes back to when a sign-in ends without an answer. */
  const restingStatus = useCallback((): AccountStatus => {
    const row = indexRef.current.find((candidate) => candidate.id === activeIdRef.current);
    if (!row) return 'disconnected';
    return row.needsSignIn || !tokensRef.current.has(row.id) ? 'error' : 'connected';
  }, []);

  /** The sign-in is over, one way or another: from here on no answer to it counts. */
  const endPending = useCallback((): void => {
    pendingState.current = null;
    clearPendingState();
    if (pendingTimer.current) clearTimeout(pendingTimer.current);
    pendingTimer.current = null;
    setSignInPending(false);
  }, []);
  useEffect(() => () => void (pendingTimer.current && clearTimeout(pendingTimer.current)), []);

  // ── The library list of each account (see accountLibraries.ts) ───────────────
  /** Account `id`'s row as it is stored now, or another one of the same person. */
  const storedRow = useCallback((id: string): StoredIndexRow | undefined => {
    const stored = indexStored.current ? readStoredIndex() : null;
    const mine = indexRef.current.find((row) => row.id === id);
    return stored?.find((row) => row.id === id) ?? (mine && stored?.find((row) => personOf(row) === personOf(mine)));
  }, []);
  /** Its list. Another window can have signed it out while it goes on here: then the list is
   *  among those that stay on the device, or only known to this window. */
  const recordOf = useCallback((id: string): LibraryRecord => {
    const mine = indexRef.current.find((row) => row.id === id);
    return storedRow(id) ?? (mine && readDevice()?.former[personOf(mine)]) ?? mine ?? {};
  }, [storedRow]);
  /** What it leaves here when it is signed out. Nothing if another window has done that and
   *  kept nothing: all of it had been sent, and this window can know an older list. */
  const leftBy = useCallback((id: string): LibraryRecord => {
    const mine = indexRef.current.find((row) => row.id === id);
    return indexStored.current && mine && !storedRow(id) && !readDevice()?.former[personOf(mine)] ? {} : recordOf(id);
  }, [recordOf, storedRow]);
  const putRecord = useCallback((id: string, next: LibraryRecord): void => {
    const record = recordIn(next);
    const mine = indexRef.current.find((row) => row.id === id);
    const row = storedRow(id);
    const device = readDevice();
    // Signed out in another window: it stays where the account finds it when it comes back.
    if (!row && mine && device) writeDevice({...device, former: {...device.former, [personOf(mine)]: {...(device.former[personOf(mine)] ?? {shown: []}), ...record}}});
    const who = row ?? mine;
    if (!who) return; // signed out here and everywhere else: it's among those kept on the device
    const theirs = (other: StoredIndexRow): boolean => personOf(other) === personOf(who);
    const here = readDevice();
    const known = here && foundIn(here, forServer(record));
    if (known && known !== here) writeDevice(known);
    changeIndex((rows) => rows.map((other) => (theirs(other) ? {...other, ...inRow(record)} : other)));
    const inUseHere = indexRef.current.find((other) => isInUseHere(other.id));
    if (inUseHere && theirs(inUseHere) && record.libraries) copyForEarlier(record.libraries);
  }, [changeIndex, storedRow]);
  /** The list this window shows: its account's, or the device's. */
  const listHere = useCallback((): Library[] | null => {
    const id = activeIdRef.current;
    return id ? recordOf(id).libraries ?? null : onDevice(readDevice() ?? NOTHING_HERE);
  }, [recordOf]);
  if (keeper) {
    keeper.current = {
      read: listHere,
      write: (list) => {
        const id = activeIdRef.current;
        const cantKeep = (): never => {
          if (!__OB_SAFE_EXPORT_VIEWER__) void import('@/components/ui/toast').then(({showToast}) => showToast({message: t('library.notStored')}));
          throw new Error('the library list could not be stored');
        };
        if (!id) {
          const before = readDevice() ?? NOTHING_HERE;
          const device = editOnDevice(before, list);
          if (!writeDevice(device)) {
            writeDevice(before);
            cantKeep();
          }
          if (readActiveId() === null) copyForEarlier(onDevice(device));
          return;
        }
        const before = recordOf(id);
        putRecord(id, {...before, libraries: list});
        // What can't be stored is still sent, but this one has no list on a server.
        if (indexStored.current || !indexRef.current.find((row) => row.id === id)?.identityOnly) return;
        putRecord(id, before);
        cantKeep();
      },
      addresses: () => {
        const device = readDevice();
        return [...(readStoredIndex() ?? indexRef.current), ...Object.values(device?.former ?? {}), {libraries: device ? onDevice(device) : []}]
          .flatMap((record) => record.libraries ?? []).map((lib) => lib.serverUrl);
      },
      person: () => {
        const row = indexRef.current.find((other) => other.id === activeIdRef.current);
        return row ? personOf(row) : null;
      },
      answersAs: () => indexRef.current.find((other) => other.id === activeIdRef.current)?.subject ?? null,
    };
  }

  /** This window goes on as account `id`, or signed out, and shows that list. */
  const goOnAs = useCallback((id: string | null): void => {
    const moves = activeIdRef.current !== id;
    if (moves) preferencesOf.current = null;
    else if (preferencesOf.current === undefined) preferencesOf.current = id && storedRow(id)?.awaitsSettings ? null : id;
    if (moves) syncedPreferences.current = null;
    // Only this window, if another one has gone on to another account or signed this one out.
    if (id ? !indexStored.current || readIndex().some((row) => row.id === id) : isInUseHere(activeIdRef.current)) commitActiveId(id);
    else setActiveAccountId(activeIdRef.current = id);
    if (id && moves) patchRow(id, {awaitsSettings: true});
    const list = listHere();
    if (isInUseHere(id) && list) copyForEarlier(list);
    replaceLibraries(list ?? []);
    const heard = id ? recordOf(id).heardLibraries : undefined;
    setHeardLibraries((heard ?? []).filter(isLibrary));
  }, [commitActiveId, listHere, patchRow, recordOf, replaceLibraries, storedRow]);

  /** The list of an account that was signed out stays on the device, kept for that account.
   *  It is `shown` when nobody is signed in any more. */
  const keepFormer = useCallback((row: StoredIndexRow, record: LibraryRecord, shown: boolean): void => {
    const device = readDevice() ?? NOTHING_HERE;
    const before = device.former[personOf(row)]?.shown ?? [];
    writeDevice({...device, former: {...device.former, [personOf(row)]: {...recordIn(record), shown: (shown && record.libraries) || before}}});
  }, []);
  /** Whether a list has to be kept while others are signed in: what it hasn't sent yet waits
   *  for the account to come back, or all of it if it has no list on a server. */
  const mustKeep = useCallback((row: StoredIndexRow, record: LibraryRecord): boolean =>
    !!record.libraries && (row.identityOnly || mayDiffer(record) || !!readDevice()?.former[personOf(row)]), []);
  /** The list an account starts with here when it signs in: one it has here already, and the
   *  device's own libraries if nobody was signed in where it does (`fromDevice`). */
  const listFor = useCallback((row: StoredIndexRow, fromDevice: boolean): LibraryRecord => {
    const stored = (indexStored.current ? readStoredIndex() : null) ?? indexRef.current;
    const existing = stored.find((other) => other.libraries && (other.id === row.id || personOf(other) === personOf(row)));
    const here = readDevice() ?? NOTHING_HERE;
    const former = existing ? {...here.former, [personOf(row)]: {...recordIn(existing), shown: []}} : here.former;
    // An account without a list on a server starts with the device's own, and only once.
    const {record, device} = startAccount({...here, former}, personOf(row), row.identityOnly ? !former[personOf(row)] : fromDevice);
    writeDevice(row.identityOnly ? {...device, own: here.own} : device);
    return record;
  }, []);

  /** It is known now who account `id` is. What was kept for that person here joins its list. */
  const nameRow = useCallback((id: string, persona: Persona): void => {
    const row = indexRef.current.find((candidate) => candidate.id === id);
    if (!row) return;
    const named = {...row, email: persona.email, personName: givenName(persona), subject: persona.subject, name: persona.email ?? persona.name ?? row.name};
    const record = recordOf(id);
    const {[personOf(named)]: former, ...others} = readDevice()?.former ?? {};
    const kept = row.subject ? undefined : (readStoredIndex() ?? []).find((other) => other.id !== id && personOf(other) === personOf(named)) ?? former;
    patchRow(id, {email: named.email, personName: named.personName, subject: named.subject, name: named.name});
    if (!kept?.libraries) return;
    if (former) writeDevice({...(readDevice() ?? NOTHING_HERE), former: others});
    const next = joined(record, kept);
    putRecord(id, next);
    if (mounted.current && activeIdRef.current === id) replaceLibraries(next.libraries ?? []);
  }, [patchRow, putRecord, recordOf, replaceLibraries]);

  /** The only way settings and libraries go between here and account `id`: ask what the
   *  server has, put on top what was done here, and send that if it is something new. What
   *  can't be sent stays the difference, for the next time. Resolves to undefined when
   *  `current` says that nobody waits for the answer any more. Throws `AccountError(401)` on
   *  a rejected token. `seed` is for a first account: a server without settings gets these. */
  const syncList = useCallback((
    id: string,
    tok: string,
    current: () => boolean,
    {seed = false, heard}: {seed?: boolean; heard?: AccountSettings} = {},
  ): Promise<{updatedAt: string | null; failed?: unknown} | undefined> => oneAtATime(`openbook.account.${personOf(indexRef.current.find((row) => row.id === id) ?? {id} as StoredIndexRow)}`, async () => {
    for (let round = 0; ; round++) {
      const {settings, updatedAt} = (round === 0 && heard) || await client.getSettings(tok); // 401 ⇒ AccountError
      if (!current()) return undefined;
      // Another window heard something newer meanwhile. Only a server that was set back says that twice.
      if (round === 0 && isOlder(updatedAt, recordOf(id))) continue;
      const theirs = settings.preferences && typeof settings.preferences === 'object' ? settings.preferences as DeepPartial<Preferences> : undefined;
      let mine = preferencesRef.current;
      const changedHere = preferencesOf.current === id && syncedPreferences.current !== null && JSON.stringify(mine) !== syncedPreferences.current;
      if (theirs && !changedHere) mine = mergePreferences(mine, theirs);
      if (mounted.current && !changedHere) {
        if (theirs && JSON.stringify(mine) !== JSON.stringify(preferencesRef.current)) updatePreferences(theirs);
        preferencesRef.current = mine; // drawn a moment later
        syncedPreferences.current = JSON.stringify(mine);
        preferencesOf.current = id;
      }
      // Dual-read the library list: prefer the new `libraries` key, fall back to the legacy
      // `workspaces` key (LIB-6).
      const listed = updatedAt === null ? null : readIncomingLibraries(settings)?.filter(isLibrary) ?? null;
      const heardNow = hear(recordOf(id), listed, updatedAt, Date.now(), settings.librariesHeard !== true);
      const record = __OB_SAFE_EXPORT_VIEWER__ ? heardNow : withOwnSites(heardNow, ownSites.current.get(id) ?? []);
      const isEmpty = updatedAt === null || (!theirs && !settings.workspaces && !settings.libraries);
      const isNew = hasUnsent(record) || changedHere || (seed && isEmpty);
      const sending: SentList = {key: rand(), at: Date.now(), libraries: forServer(record)};
      putRecord(id, isNew ? {...record, sendingLibraries: [...(record.sendingLibraries ?? []), sending]} : record);
      patchRow(id, {lastServerUpdatedAt: updatedAt, awaitsSettings: undefined});
      if (mounted.current && activeIdRef.current === id) {
        const shown = replaceLibraries(record.libraries ?? []);
        const who = !__OB_SAFE_EXPORT_VIEWER__ && indexRef.current.find((row) => row.id === id)?.subject;
        if (who && listed) keepAnswersFor(who, shown.map((lib) => lib.serverUrl));
        setHeardLibraries(isNew ? sending.libraries : listed ?? []);
      }
      if (!isNew) return {updatedAt};
      // An account that has no preferences doesn't get those of the one before.
      const sent = changedHere || seed || theirs ? mine : undefined;
      let answer: string;
      try {
        answer = (await client.putSettings(tok, {...(sent ? {preferences: sent} : {}), ...libraryKeys(sending.libraries)})).updatedAt;
      } catch (failed) {
        const times = (failedSaves.current.get(id)?.times ?? 0) + 1;
        failedSaves.current.set(id, {times, until: Date.now() + Math.min(SAVE_PAUSE_MS * 2 ** (times - 1), LONGEST_SAVE_PAUSE_MS)});
        return current() ? {updatedAt, failed} : undefined;
      }
      failedSaves.current.delete(id);
      putRecord(id, answered(recordOf(id), sending, answer));
      patchRow(id, {lastServerUpdatedAt: answer});
      if (changedHere && mounted.current && preferencesOf.current === id) syncedPreferences.current = JSON.stringify(mine);
      if (!current()) return undefined;
      const more = hasUnsent(recordOf(id)) || (mounted.current && preferencesOf.current === id && JSON.stringify(preferencesRef.current) !== syncedPreferences.current);
      if (!more || round >= 3) return {updatedAt: answer}; // else more was done meanwhile
    }
  }), [client, patchRow, putRecord, recordOf, replaceLibraries, updatePreferences]);

  /** {@link syncList}, and once more if the person has libraries with a web address that are new
   *  to the list. That one is there first. Without an answer the next time asks again. */
  const sync = useCallback((id: string, tok: string, current: () => boolean, also?: Parameters<typeof syncList>[3]): ReturnType<typeof syncList> => {
    const run = syncList(id, tok, current, also);
    if (__OB_SAFE_EXPORT_VIEWER__ || !mounted.current || ownSites.current.has(id) || askingSites.current.has(id)) return run;
    const asking = answerWithin(OWN_SITES_LIMIT_MS, (signal) => client.getOwnSites(tok, signal));
    askingSites.current.set(id, asking);
    const isLatest = (): boolean => askingSites.current.get(id) === asking;
    asking.then((sites) => { if (isLatest()) ownSites.current.set(id, sites); }, () => undefined)
      .then(() => run)
      .then(async () => {
        if (!isLatest()) return;
        askingSites.current.delete(id);
        const record = recordOf(id);
        if (current() && withOwnSites(record, ownSites.current.get(id) ?? []) !== record) await syncList(id, tok, current);
      })
      .catch(() => { if (isLatest()) askingSites.current.delete(id); });
    return run;
  }, [client, recordOf, syncList]);

  // Opening another library on the desktop ends this provider, and the next one goes on as
  // the account in use on this device. This one's then has to get its changes now.
  useEffect(() => () => {
    const id = activeIdRef.current;
    const tok = id && tokensRef.current.get(id);
    // An account without a list on a server has its sign-in from another service.
    const hasServer = !indexRef.current.find((row) => row.id === id)?.identityOnly;
    if (!id || !tok || !hasServer || arriving.current || isInUseHere(id) || !mayDiffer(recordOf(id))) return;
    void sync(id, tok, () => true).catch(() => undefined); // it stays the difference
  }, [recordOf, sync]);

  // ── Verified identity for the data server (OB-165/OB-177/OB-194) ─────────────
  // The ACTIVE account mints an audience-scoped identity JWS from
  // account.book.pub and hands it to the data client (via the SDK credential
  // store); we refresh it shortly before it expires and decode it to learn the
  // active persona (email/name) for labelling. Switching accounts re-mints for
  // the new active account; sign-out clears it. If the account doesn't issue
  // identities (501) we stay a named guest.
  const identityTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [identityIssuance, setIdentityIssuance] = useState<IdentityIssuance>('unknown');
  // Whether a previously-VERIFIED identity has lapsed and could not be refreshed
  // (token expired with a failing re-mint, or the device token was revoked). Drives
  // a VISIBLE "reconnect / sign in again" affordance instead of silently dropping a
  // reader to anonymous and rendering blank content. NOT set for the legitimate
  // named-guest mode (a 501 `unconfigured` issuer) — that's expected, not a lapse.
  const [identityExpired, setIdentityExpired] = useState(false);
  // Epoch-ms expiry of the identity JWS currently handed to the data client, so a
  // failed refresh can tell "still valid, keep it" from "dead, stop presenting it".
  const identityExpiryRef = useRef<number | null>(null);
  // This provider still runs. Going to another library ends it, and a new one takes over:
  // from then on nothing it learns is presented to anybody.
  const running = useRef(true);
  useEffect(() => {
    running.current = true;
    return () => { running.current = false; };
  }, []);
  /** See {@link IdentityHere}: only filled while another library is open. */
  const hereRef = useRef<{key: string; asked: string | null; identity: string; until: number} | null>(null);
  const [madeHere, setMadeHere] = useState(0);
  // The key the identity in use was made with.
  const identityOf = useRef<string | null>(null);
  const rejectedRef = useRef<(id: string, tok: string) => Promise<void>>(async () => {});
  const [visit, setVisit] = useState<Visit | null>(null);
  const visitRef = useRef(visit);
  visitRef.current = visit;
  /** Only a visitor from here on, until they agree to use their sign-in on that server. */
  const visits = useCallback((server: string, who: string): void => {
    setIdentityToken(null);
    identityUnavailable(true);
    identityExpiryRef.current = null;
    setIdentityIssuance('ok');
    setIdentityExpired(false);
    // Learned again at every renewal: only the person's own wish makes it a new one.
    setVisit((now) => now?.server === server && now.who === who ? now : {server, who, declined: signInAnswer(who, server) === false});
  }, []);
  const refreshIdentity = useCallback(
    async (tok: string): Promise<Persona | null> => {
      // Made out to the server of the open library, so that no other one takes it
      // (OB-177). For this device's library that is its web address, if it has one
      // (OB-202).
      const server = getIdentityServer();
      try {
        // A page that came from a web address is at that address without choosing a server.
        const given = takesIdentity(server) && !(forwardedHost && !server);
        const name = given ? audienceOf(server) : undefined;
        // A sign-in without a name is good at every library. Only the person can say that they
        // trust whoever runs a server they chose by its address.
        const mayGoUnnamed = (who: string | null | undefined): boolean =>
          __OB_SAFE_EXPORT_VIEWER__ || !server || !isChosenServer() || (!!who && signInAnswer(who, server) === true);
        let res = await client.getIdentityToken(tok, name);
        if (res.status === 'audRejected') {
          const who = __OB_SAFE_EXPORT_VIEWER__ ? null : indexRef.current.find((row) => tokensRef.current.get(row.id) === tok)?.subject;
          if (who && server && !mayGoUnnamed(who)) {
            if (!running.current || !inUse(tok) || getIdentityServer() !== server) return null;
            if (identityTimer.current) clearTimeout(identityTimer.current);
            visits(server, who);
            return null;
          }
          // The issuer refused the AUDIENCE, not the user (no allowlist configured
          // — the account default — or an allowlist miss). An unscoped token keeps
          // the user verified on their own instance, and audience scoping is a
          // separate, softer concern (the forwarding bind reports an unscoped
          // token via its `partial` notice). So retry ONCE without `aud` rather
          // than let a rejected audience demote the owner to guest — the failure
          // mode that cascaded into "no write access" 403s on the user's own
          // claimed instance.
          // Somebody the app doesn't know yet is named by it too, before they are asked.
          res = await client.getIdentityToken(tok);
        }
        if (!running.current || !inUse(tok) || getIdentityServer() !== server) return null;
        if (identityTimer.current) clearTimeout(identityTimer.current);
        if (res.status !== 'ok') {
          // A DEFINITIVE non-ok answer (a network blip throws and takes the catch
          // below, keeping the previous token). `unconfigured` (501) is the
          // legitimate named-guest mode — the account issues no identities, so
          // acting as a guest is expected, NOT a lapse, and must not nag re-auth.
          // Any other definitive refusal is a real loss of a verified identity we
          // can't recover here → surface re-auth.
          setIdentityIssuance(res.status === 'unconfigured' ? 'unconfigured' : 'unknown');
          setIdentityToken(null);
          if (!__OB_SAFE_EXPORT_VIEWER__ && res.status === 'unconfigured') identityUnavailable();
          identityExpiryRef.current = null;
          setIdentityExpired(res.status !== 'unconfigured');
          return null;
        }
        const persona = personaOf(res.identity);
        // The service can also leave the name out without a word.
        const asVisitor = !__OB_SAFE_EXPORT_VIEWER__ && given && !(name && persona?.aud === name) && !mayGoUnnamed(persona?.subject);
        setIdentityIssuance('ok');
        if (asVisitor && server && persona) {
          visits(server, persona.subject);
        } else {
          setIdentityToken(given && !asVisitor ? res.identity : null);
          if ((!given || asVisitor) && !__OB_SAFE_EXPORT_VIEWER__) identityUnavailable();
          setVisit(null);
        }
        identityOf.current = tok;
        setIdentityExpired(false); // a verified identity is live again
        const expiryMs = new Date(res.expiresAt).getTime();
        identityExpiryRef.current = Number.isFinite(expiryMs) ? expiryMs : null;
        // Refresh a minute before expiry (but at least 30s out).
        const ms = Math.max(30_000, expiryMs - Date.now() - 60_000);
        identityTimer.current = setTimeout(() => void refreshRef.current(tok), ms);
        if (!__OB_SAFE_EXPORT_VIEWER__ && persona) {
          // Signed in while nobody could say who this is: the same key says it now.
          const row = indexRef.current.find((candidate) => !candidate.subject && tokensRef.current.get(candidate.id) === tok);
          if (row) nameRow(row.id, persona);
        }
        return persona;
      } catch (err) {
        // A refresh FAILED before a definitive answer. NEVER let the refresh loop
        // die here: a one-shot timer fired to get us in, so without rescheduling the
        // still-attached JWS silently passes its expiry and every later one-shot
        // content fetch 401s — while the already-open `/api/live` SSE (its identity
        // baked into the URL at open) keeps streaming the stale nav list. That is
        // the cross-server "titles show, content blank" divergence.
        // Another account's loop runs now, or that of another library.
        if (!running.current || !inUse(tok) || getIdentityServer() !== server) return null;
        if (identityTimer.current) clearTimeout(identityTimer.current);
        const revoked = err instanceof AccountError && (err.status === 401 || err.status === 403);
        const expiry = identityExpiryRef.current;
        const stillValid = !revoked && expiry != null && expiry - Date.now() > 30_000;
        if (stillValid) {
          // The current JWS is still comfortably within its window: keep presenting
          // it and retry soon — a transient blip must not demote a verified user.
          identityTimer.current = setTimeout(() => void refreshRef.current(tok), identityRetryDelay());
          return null;
        }
        // The JWS is gone / expired / about to expire, or the device token itself was
        // rejected. STOP presenting a dead assertion — a present-but-invalid JWS is a
        // hard 401 on the data server even where a guest could read (so content would
        // stay blank rather than degrade to guest-visible) — and raise a VISIBLE
        // re-auth state instead of a silent blank page.
        setIdentityToken(null);
        identityExpiryRef.current = null;
        setIdentityExpired(true);
        const active = activeIdRef.current;
        if (active && err instanceof AccountError && err.status === 401 && tokensRef.current.get(active) === tok) {
          void rejectedRef.current(active, tok);
        }
        // A revoked device token can't self-heal (it needs a fresh sign-in), so don't
        // spin a retry on it; a transient failure whose token merely expired retries.
        if (!revoked) identityTimer.current = setTimeout(() => void refreshRef.current(tok), identityRetryDelay());
        return null;
      }
    },
    [client, inUse, nameRow, forwardedHost, visits],
  );
  const refreshRef = useRef(refreshIdentity);
  refreshRef.current = refreshIdentity;

  /** They agreed, here or in another window. */
  const endVisit = useCallback((): void => {
    const key = activeIdRef.current && tokensRef.current.get(activeIdRef.current);
    if (!key) return;
    setVisit(null);
    const ready = signInStarts();
    void refreshRef.current(key).finally(ready);
  }, []);
  const answerVisit = useCallback((asked: Visit, yes: boolean): void => {
    if (visitRef.current?.who !== asked.who || visitRef.current.server !== asked.server || !isSameServer(asked.server, getIdentityServer())) return;
    answerSignIn(asked.who, asked.server, yes);
    if (yes) endVisit();
    else setVisit({...asked, declined: true});
  }, [endVisit]);
  const askVisit = useCallback((): void => setVisit((now) => now && {...now, declined: false}), []);
  useEffect(() => {
    if (__OB_SAFE_EXPORT_VIEWER__) return;
    return onOtherAnswers(() => {
      const now = visitRef.current;
      if (now && signInAnswer(now.who, now.server)) endVisit();
    });
  }, [endVisit]);

  useEffect(() => { if (!__OB_SAFE_EXPORT_VIEWER__) trackPerson(); }, []);
  const hadAccount = useRef(false); // an earlier one isn't on the list before it is moved there
  useEffect(() => {
    if (__OB_SAFE_EXPORT_VIEWER__) return;
    if (accounts.length > 0) hadAccount.current = true;
    if (hadAccount.current) accountIsHere(accounts.length > 0);
  }, [accounts.length]);

  const clearIdentity = useCallback((): void => {
    hereRef.current = null;
    if (identityTimer.current) clearTimeout(identityTimer.current);
    identityTimer.current = null;
    if (!__OB_SAFE_EXPORT_VIEWER__) signingOut();
    setIdentityToken(null);
    if (!__OB_SAFE_EXPORT_VIEWER__) personLeft();
    identityExpiryRef.current = null;
    identityOf.current = null;
    setVisit(null);
    // A deliberate sign-out/switch is not a lapse — drop any re-auth prompt.
    setIdentityExpired(false);
    // Issuance is a fact about the ACTIVE account's service; a sign-out/switch
    // makes it unknown again until the next account's first mint answers.
    setIdentityIssuance('unknown');
  }, []);

  /** The service no longer accepts this account's sign-in, or its key is gone. Keep
   *  the account where it is and stop acting for it. Never move to another account:
   *  only the person decides who they are here. */
  const refuse = useCallback((id: string): void => {
    const row = indexRef.current.find((candidate) => candidate.id === id);
    const here = activeIdRef.current === id && !arriving.current;
    patchRow(id, {needsSignIn: true});
    if (!here) return;
    if (identityTimer.current) clearTimeout(identityTimer.current);
    identityTimer.current = null;
    hereRef.current = null;
    setIdentityToken(null);
    setVisit(null);
    identityExpiryRef.current = null;
    setIdentityExpired(true);
    setIdentityIssuance('unknown');
    syncedPreferences.current = null;
    setToken(null);
    setIdentityOnly(row?.identityOnly === true);
    setHeardLibraries([]);
    setStatus('error');
    setError(t('account.error.rejectedReauth'));
  }, [patchRow]);

  /**
   * The service rejected `tok` for account `id`. That says nothing about a newer
   * key: this window may have signed in again since, or another one, which leaves the
   * new key in the store they share. Only the key now in use can refuse the account.
   */
  const rejected = useCallback(async (id: string, tok: string): Promise<void> => {
    const newerHere = (): boolean => (tokensRef.current.get(id) ?? tok) !== tok;
    const read = async (): Promise<string | null> => {
      try {
        return (await secretStoreRef.current.get(id)) ?? null;
      } catch {
        return null; // it can't be read, so the rejected key is all there is
      }
    };
    if (newerHere()) return;
    let stored = await read();
    // An able key works for one renewal. When another window is renewing it right
    // now, the new one is stored a moment later.
    if ((!stored || stored === tok) && indexRef.current.find((row) => row.id === id)?.identityOnly) {
      await new Promise((resolve) => setTimeout(resolve, ABLE_RENEWAL_WAIT_MS));
      stored = await read();
    }
    if (newerHere()) return;
    if (!stored || stored === tok) {
      refuse(id);
      return;
    }
    tokensRef.current.set(id, stored);
    if (activeIdRef.current === id) await activateRef.current(id, stored);
  }, [refuse]);
  rejectedRef.current = rejected;

  const ableRefreshRef = useRef<(id: string, assertion: string) => Promise<boolean>>(async () => false);

  /** Present a callback-bridged assertion directly to the data client. The data
   * server remains the verifier; decoding here is only for expiry/labels and the
   * same pre-expiry refresh cadence used by account-service identities. */
  const presentBridgedIdentity = useCallback((id: string, assertion: string, expiresAt: number): void => {
    if (identityTimer.current) clearTimeout(identityTimer.current);
    // It comes from this page's own server, and only that one gets it.
    setIdentityToken(servesThisPage(getIdentityServer()) ? assertion : null);
    setIdentityIssuance('ok');
    setIdentityExpired(false);
    identityExpiryRef.current = expiresAt;
    const ms = Math.max(30_000, expiresAt - Date.now() - 60_000);
    identityTimer.current = setTimeout(() => void ableRefreshRef.current(id, assertion), ms);
  }, []);

  const refreshAbleIdentity = useCallback(
    async (id: string, assertion: string): Promise<boolean> => {
      try {
        const response = await fetch(API.ableOauthRefresh, {
          method: 'POST',
          headers: {authorization: `Bearer ${assertion}`},
        });
        if (!response.ok) throw new AbleRefreshError(response.status);
        const body = await response.json() as {identity?: unknown; expiresAt?: unknown};
        if (typeof body.identity !== 'string' || typeof body.expiresAt !== 'string') {
          throw new AbleRefreshError(502);
        }
        const renewed = bridgedIdentity(body.identity);
        const row = indexRef.current.find((candidate) => candidate.id === id);
        if (!renewed || !row?.identityOnly || renewed.persona.subject !== row.subject) {
          throw new AbleRefreshError(502);
        }
        await secretStoreRef.current.set(id, body.identity);
        tokensRef.current.set(id, body.identity);
        patchRow(id, {
          email: renewed.persona.email,
          personName: givenName(renewed.persona),
          subject: renewed.persona.subject,
          name: renewed.persona.email ?? renewed.persona.name ?? row.name,
          needsSignIn: false,
        });
        if (running.current && inUse(body.identity)) {
          presentBridgedIdentity(id, body.identity, renewed.expiresAt);
          setIdentityOnly(true);
          setStatus('connected');
          setError(null);
        }
        return true;
      } catch (err) {
        if (!running.current || activeIdRef.current !== id || arriving.current) return false;
        if (identityTimer.current) clearTimeout(identityTimer.current);
        const rejected = err instanceof AbleRefreshError && (err.status === 401 || err.status === 403);
        const decoded = decodeIdentity(assertion);
        const assertedExpiry = typeof decoded?.claims.exp === 'number' ? decoded.claims.exp * 1000 : null;
        const expiry = identityExpiryRef.current ?? assertedExpiry;
        const stillValid = !rejected && expiry != null && expiry - Date.now() > 30_000;
        const refused = indexRef.current.find((candidate) => candidate.id === id)?.needsSignIn;
        if (stillValid && !refused) {
          identityTimer.current = setTimeout(
            () => void ableRefreshRef.current(id, assertion),
            identityRetryDelay(),
          );
          return false;
        }
        if (rejected) {
          await rejectedRef.current(id, assertion);
        } else {
          setIdentityToken(null);
          identityExpiryRef.current = null;
          setIdentityExpired(true);
          setStatus('error');
          setError(t('account.error.unreachableNow'));
          identityTimer.current = setTimeout(
            () => void ableRefreshRef.current(id, assertion),
            identityRetryDelay(),
          );
        }
        return false;
      }
    },
    [patchRow, presentBridgedIdentity, inUse, t],
  );
  ableRefreshRef.current = refreshAbleIdentity;

  // In the web app this provider stays while the library changes; elsewhere it is rebuilt with
  // it. So there nothing learned at the last library may stay, and the new one gets its own.
  const staysOpen = useOptionalData() === null;
  useEffect(() => {
    if (__OB_SAFE_EXPORT_VIEWER__ || !staysOpen) return;
    return onLibraryOpen(() => {
      setVisit(null);
      ableProbeRef.current = null;
      void probeAbleMode();
      const row = indexRef.current.find((candidate) => candidate.id === activeIdRef.current);
      const key = arriving.current ?? (row && !row.needsSignIn && tokensRef.current.get(row.id));
      if (!key) return;
      if (identityTimer.current) clearTimeout(identityTimer.current);
      identityTimer.current = null;
      identityExpiryRef.current = null;
      setIdentityExpired(false);
      setIdentityIssuance('unknown');
      const askAgain = async (): Promise<void> => {
        if (!row?.identityOnly || arriving.current) return void await refreshRef.current(key);
        const bridged = bridgedIdentity(key);
        if (bridged) presentBridgedIdentity(row.id, key, bridged.expiresAt);
        else await ableRefreshRef.current(row.id, key);
      };
      void askAgain().finally(signInStarts());
    });
  }, [staysOpen, probeAbleMode, presentBridgedIdentity]);

  // Never leak the identity-refresh timer past unmount: a queued retry that fired
  // after teardown would call a stale refresh (and, in tests, a torn-down fetch).
  useEffect(() => () => void (identityTimer.current && clearTimeout(identityTimer.current)), []);

  // Mutually-recursive async actions (activate ⇄ forget) bound through refs so
  // each can call the latest of the other without a declaration-order cycle.
  const activateRef = useRef<(id: string, tok: string) => Promise<void>>(async () => {});
  const forgetRef = useRef<(id: string, removed?: boolean) => Promise<void>>(async () => {});
  const leaveListeners = useRef(new Set<(id: string, removed: boolean) => void>());
  const onLeave = useCallback((listener: (id: string, removed: boolean) => void) => {
    leaveListeners.current.add(listener);
    return () => void leaveListeners.current.delete(listener);
  }, []);

  const whileLeaving = useCallback(async (id: string, work: () => Promise<void>): Promise<void> => {
    let end = (): void => undefined;
    const leaving = new Promise<void>((resolve) => { end = resolve; });
    leavingRef.current.set(id, leaving);
    try {
      await work();
    } finally {
      // whatever happened, or its address would stay off
      if (leavingRef.current.get(id) === leaving) leavingRef.current.delete(id);
      end();
    }
  }, []);

  /** Deletes the key of account `id`, which is noted as such. An able one is a session,
   *  which ends with it if the service can be reached. False when the note was gone before
   *  that: another window has seen to the key, or stored a new one that has to stay. */
  const eraseKey = useCallback(async (id: string, able: boolean, cached?: string): Promise<boolean> => {
    const noted = readUndeleted()[id] !== undefined; // unless nothing can be stored here
    const settled = (): boolean => noted && readUndeleted()[id] === undefined;
    // Without its key, as in a locked keychain, the account can still be removed.
    const key = able ? cached ?? (await secretStoreRef.current.get(id).catch(() => null)) : null;
    if (key && !settled()) {
      try {
        await answerWithin(END_SESSION_LIMIT_MS, (signal) => fetch(API.ableOauthRefresh, {
          method: 'DELETE',
          headers: {authorization: `Bearer ${key}`},
          signal,
        }));
      } catch {
        /* best-effort cleanup: local sign-out must still complete while offline */
      }
    }
    if (settled()) return false;
    try {
      await secretStoreRef.current.delete(id);
      noteUndeleted(id, null);
    } catch {
      /* it stays noted, and is tried again at the next start */
    }
    return true;
  }, []);

  /** Stores the new key of account `id`, once an earlier one is deleted. */
  const storeKey = useCallback(async (id: string, key: string): Promise<void> => {
    while (leavingRef.current.has(id)) await leavingRef.current.get(id);
    const noted = readUndeleted()[id];
    noteUndeleted(id, null); // first, or another window could still delete the new one
    try {
      await secretStoreRef.current.set(id, key);
    } catch (error) {
      if (noted !== undefined) noteUndeleted(id, noted);
      throw error;
    }
  }, []);

  /** Forget account `id` locally (token + metadata), because the person asked. If it
   *  was active, fall back to another connected account, else go disconnected. Never
   *  revokes server-side. */
  const forgetAccount = useCallback(
    async (id: string, removed = false): Promise<void> => {
      const leaver = indexRef.current.find((candidate) => candidate.id === id);
      if (removed || leaver?.removed) patchRow(id, {removed}); // for a window that starts meanwhile
      noteUndeleted(id, leaver?.identityOnly === true); // from here on it is gone, even if the app quits
      if (!__OB_SAFE_EXPORT_VIEWER__ && leaver?.subject) forgetPersonsAnswers(leaver.subject);
      for (const listener of leaveListeners.current) listener(id, removed);
      if (forwarding) rememberId(leaver); // elsewhere it has no web address to find again
      // When forgetting the ACTIVE account, drop its live identity JWS (and refresh
      // timer) up front — before activating any fallback — so the removed account's
      // verified identity never lingers for a round-trip, and never survives a
      // fallback whose own activation fails to mint a replacement (OB-194, Sasha).
      const dropIdentity = (): void => {
        if (activeIdRef.current !== id) return;
        if (!arriving.current) {
          clearIdentity();
        } else if (identityOf.current !== arriving.current) {
          // A new sign-in is about to take over but has no identity yet. Only this
          // account's goes; the timer may already be the new one's.
          hereRef.current = null;
          setIdentityToken(null);
          identityExpiryRef.current = null;
        }
      };
      let left: LibraryRecord = {};
      await whileLeaving(id, async () => {
        dropIdentity();
        const cached = tokensRef.current.get(id);
        tokensRef.current.delete(id); // from here on no answer to it counts
        const erased = await eraseKey(id, leaver?.identityOnly === true, cached);
        tokensRef.current.delete(id);
        if (erased) {
          if (!__OB_SAFE_EXPORT_VIEWER__) clearCommentDrafts(id);
          left = leftBy(id);
          changeIndex((rows) => rows.filter((r) => r.id !== id));
        } else {
          left = leftBy(id);
          // Another window may have signed in to it again, so it only leaves this one.
          indexRef.current = indexRef.current.filter((r) => r.id !== id);
          setAccounts(indexRef.current);
        }
      });
      const back = (): boolean => indexRef.current.some((r) => r.id === id); // signed in anew
      if (back()) return;
      // Signed out twice at once, the second time finds nothing, and the first has kept it.
      if (leaver && !removed && mustKeep(leaver, left)) keepFormer(leaver, left, false);
      dropIdentity(); // it may have come into use, or been used, during the waits
      // It isn't the one in use, or another one is about to be: that one stays.
      const stays = (): boolean => activeIdRef.current !== id || !!arriving.current || back();
      if (stays()) return;
      // The first one that can be used. One whose key is gone waits for a new sign-in.
      let rest = indexRef.current;
      for (let next = accountAfter(rest, id); next; next = accountAfter(rest, id)) {
        const candidate = next.id;
        const tok = tokensRef.current.get(candidate) ?? (await secretStoreRef.current.get(candidate).catch(() => undefined));
        if (stays()) return;
        if (tok) {
          dropIdentity(); // “Sync now” may have brought it back while the key was read
          await activateRef.current(candidate, tok);
          return;
        }
        if (tok !== undefined) refuse(candidate); // a locked keychain doesn't say that it's gone
        rest = rest.filter((r) => r.id !== candidate);
      }
      // Nothing left to fall back to.
      dropIdentity();
      setToken(null);
      setIdentityOnly(false);
      setLastSyncedAt(null);
      // Its libraries stay visible on the device, but go to no other account.
      if (leaver && left.libraries) keepFormer(leaver, left, true);
      goOnAs(null);
      setStatus('disconnected');
    },
    [changeIndex, goOnAs, leftBy, mustKeep, keepFormer, patchRow, clearIdentity, refuse, forwarding, whileLeaving, eraseKey],
  );
  forgetRef.current = forgetAccount;

  /** Make `id` the live/active account: reconcile its settings and mint its
   *  identity. Used by switch, reconnect-on-mount, and sync-now. The row must
   *  already exist. What the service answers after the person has moved on to another
   *  account is dropped: it would put this one's identity and libraries under that one. */
  const activate = useCallback(
    async (id: string, tok: string): Promise<void> => {
      if (arriving.current) return; // a new sign-in is about to take over
      const activated = beginActivating();
      setStatus('syncing');
      setError(null);
      goOnAs(id);
      tokensRef.current.set(id, tok);
      try {
        const row = indexRef.current.find((candidate) => candidate.id === id);
        const bridged = row?.identityOnly ? bridgedIdentity(tok) : null;
        if (row?.identityOnly) {
          setToken(null);
          setIdentityOnly(true);
          setLastSyncedAt(null);
          // A refused sign-in is asked about again before it is used.
          if (!bridged || row.needsSignIn) {
            await ableRefreshRef.current(id, tok);
            return;
          }
          presentBridgedIdentity(id, tok, bridged.expiresAt);
          setStatus('connected');
          return;
        }
        setIdentityOnly(false);
        setToken(tok);
        const synced = await sync(id, tok, () => mounted.current && inUse(tok));
        if (!synced) return;
        const {updatedAt} = synced;
        patchRow(id, {needsSignIn: false});
        setLastSyncedAt(updatedAt);
        setStatus('connected');
        setIdentityExpired(false);
        const persona = await refreshRef.current(tok); // mint the active identity JWS
        if (persona) nameRow(id, persona);
      } catch (err) {
        if (err instanceof AccountError && err.status === 401) {
          await rejectedRef.current(id, tok);
        } else if (inUse(tok)) {
          // From here on, a change is one made with this account's own preferences.
          syncedPreferences.current ??= JSON.stringify(preferencesRef.current);
          setStatus('error');
          setError(t('account.error.unreachable'));
        }
      } finally {
        activated();
      }
    },
    [goOnAs, sync, patchRow, nameRow, presentBridgedIdentity, inUse],
  );
  activateRef.current = activate;

  /**
   * Handle a freshly minted token (deep link / paste): ADD it as a new account
   * (or refresh an existing slot when the same identity signs in again), make it
   * active, sync its settings, and mint its identity. Additive — never evicts the
   * accounts already connected.
   */
  const addFromToken = useCallback(
    async (tok: string): Promise<{ok: boolean; name: string | null}> => {
      const activated = beginActivating();
      setStatus('syncing');
      setError(null);
      try {
        const bridged = bridgedIdentity(tok);
        if (bridged) {
          const existing = indexRef.current.find((row) => row.subject === bridged.persona.subject);
          const id = existing?.id ?? newAccountId();
          const row: StoredIndexRow = {
            id,
            name: bridged.persona.email ?? bridged.persona.name ?? existing?.name ?? 'Account',
            email: bridged.persona.email,
            personName: givenName(bridged.persona),
            subject: bridged.persona.subject,
            accountUrl: bridged.issuer,
            connectedAt: Date.now(),
            lastServerUpdatedAt: null,
            identityOnly: true,
          };
          await storeKey(id, tok);
          tokensRef.current.set(id, tok);
          upsertRow({...row, ...inRow(listFor(row, true))});
          goOnAs(id);
          setToken(null);
          setIdentityOnly(true);
          setLastSyncedAt(null);
          presentBridgedIdentity(id, tok, bridged.expiresAt);
          setStatus('connected');
          return {ok: true, name: bridged.persona.name || bridged.persona.email};
        }
        // With accounts here already, first ask who this is. Without an answer the new
        // key could belong to one of them, and storing it would list that account twice.
        let who: Persona | null = null;
        const asked = indexRef.current.some((r) => !r.identityOnly);
        if (asked) {
          const res = await client.getIdentityToken(tok); // 401 ⇒ AccountError
          who = res.status === 'ok' ? personaOf(res.identity) : null;
        }
        // Reuse the entry of an account that signs in again. Prefer the identity
        // subject; when the issuer asserts no identity (501/dev) fall back to the
        // account URL, so re-signing-in the same dev account reuses its slot rather
        // than piling up duplicates. Dev-only caveat: two *different* identity-less
        // accounts on the same host then collapse into one slot.
        const slotOf = (person: Persona | null): StoredIndexRow | undefined =>
          (person
            ? indexRef.current.find((r) => r.subject === person.subject)
            : indexRef.current.find((r) => r.subject === null && r.accountUrl === accountUrlDefault))
          // An account refused before it ever named itself is the one being signed in to,
          // unless libraries wait there: nobody knows whose they are, so they stay with
          // that entry. If the service names nobody any more, it is the one in use.
          ?? indexRef.current.find((r) => r.needsSignIn && !r.identityOnly && r.accountUrl === accountUrlDefault
            && (person ? r.subject === null && unsentIn(recordOf(r.id)).added.length === 0 : r.id === activeIdRef.current));
        const slot = asked ? slotOf(who) : undefined;
        const heard = await client.getSettings(tok); // validates (401 ⇒ AccountError)
        // Until its key is stored, this window goes on with the list of the account before.
        arriving.current = tok;
        const persona = (await refreshRef.current(tok)) ?? who; // mints + sets the live identity
        const existing = asked ? slot : slotOf(persona);
        const id = existing?.id ?? idFor(persona, indexRef.current);
        const row: StoredIndexRow = {
          id,
          name: persona?.email ?? persona?.name ?? existing?.name ?? accountHostLabel(accountUrlDefault),
          email: persona?.email ?? null,
          personName: givenName(persona),
          subject: persona?.subject ?? existing?.subject ?? null,
          accountUrl: accountUrlDefault,
          connectedAt: Date.now(),
          lastServerUpdatedAt: heard.updatedAt,
        };
        await storeKey(id, tok);
        tokensRef.current.set(id, tok);
        // Only an account that starts on this device gets the settings that are here.
        const fromDevice = activeIdRef.current === null && arriving.current === tok;
        const seed = fromDevice && !existing;
        upsertRow({...row, ...inRow(listFor(row, fromDevice))});
        const result = {ok: true, name: persona?.name || persona?.email || null};
        if (arriving.current !== tok) return result; // the person chose another account meanwhile
        arriving.current = null;
        goOnAs(id);
        setIdentityOnly(false);
        setToken(tok);
        const synced = await sync(id, tok, () => mounted.current && inUse(tok), {seed, heard});
        if (!synced) return result;
        setLastSyncedAt(synced.updatedAt);
        setStatus('connected');
        return result;
      } catch (err) {
        // Whoever was signed in before still is, whatever happened to the new one.
        if (err instanceof AccountError && err.status === 401) {
          if (!activeIdRef.current) clearIdentity();
          setStatus(activeIdRef.current ? restingStatus() : 'error');
          setError(t('account.error.rejected'));
        } else {
          if (arriving.current === tok) {
            // Its settings are here but its key can't be stored: go back to who was here.
            arriving.current = null;
            const id = activeIdRef.current;
            const key = id && tokensRef.current.get(id);
            if (id && key) await activateRef.current(id, key);
            // Signed out while the key was being stored: finish leaving it.
            else if (id && !indexRef.current.some((r) => r.id === id)) await forgetRef.current(id);
            else clearIdentity();
          }
          setStatus(restingStatus());
          setError(t('account.error.unreachable'));
        }
        return {ok: false, name: null};
      } finally {
        if (arriving.current === tok) arriving.current = null;
        activated();
      }
    },
    [client, sync, storeKey, upsertRow, listFor, recordOf, goOnAs, inUse, clearIdentity, restingStatus, accountUrlDefault, presentBridgedIdentity],
  );

  /**
   * Handle a token delivered by the deep link / callback page. Fails closed: a
   * token is accepted ONLY when it answers a sign-in we started (a matching,
   * non-empty state). On desktop the `openbook://` scheme is reachable by any web
   * page, so an unsolicited token here would otherwise silently sign the user in
   * to an attacker's account and upload their settings to it.
   */
  const receive = useCallback(
    (tok: string, state: string) => {
      const expected = pendingState.current ?? readPendingState();
      if (!tok || !expected || !state || state !== expected.state) return;
      // The timer can't be relied on alone: a sleeping computer doesn't run it.
      if (Date.now() - expected.at >= PENDING_TTL_MS) return;
      endPending();
      // Tell the sign-in window how it went, so it can name the person and close.
      // The window may be gone before anybody reads it, so the app names them as well.
      void addFromToken(tok).then((result) => {
        answerSignInWindow({type: 'openbook-account-result', state, ...result});
        if (result.ok) setSignedIn({name: result.name});
      });
    },
    [addFromToken, endPending],
  );

  /** The return page says that the sign-in for `state` ended without a token. */
  const ended = useCallback((state: string) => {
    if (!state || state !== pendingState.current?.state) return;
    endPending();
    setStatus((s) => (s === 'connecting' ? restingStatus() : s));
  }, [endPending, restingStatus]);

  // ── Receive the token: desktop deep link, or web popup/callback handoff. ─────
  useEffect(() => {
    if (platform?.onCallback) {
      return platform.onCallback(({token: tok, state}) => receive(tok, state));
    }
    if (typeof window === 'undefined') return;
    const handle = (data: unknown): void => {
      const m = data as {type?: string; token?: string; state?: string} | null;
      if (m?.type === 'openbook-account-token' && typeof m.token === 'string') receive(m.token, m.state ?? '');
      if (m?.type === 'openbook-account-ended' && typeof m.state === 'string') ended(m.state);
    };
    const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(ACCOUNT_CHANNEL) : null;
    bc?.addEventListener('message', (e) => handle(e.data));
    const onStorage = (e: StorageEvent): void => {
      if (e.key === ACCOUNT_HANDOFF_KEY && e.newValue) {
        try {
          handle(JSON.parse(e.newValue));
        } catch {
          /* ignore */
        }
      }
    };
    window.addEventListener('storage', onStorage);
    // A token left by a callback page that loaded before this listener attached.
    try {
      const pending = localStorage.getItem(ACCOUNT_HANDOFF_KEY);
      if (pending) {
        localStorage.removeItem(ACCOUNT_HANDOFF_KEY);
        handle(JSON.parse(pending));
      }
    } catch {
      /* ignore */
    }
    return () => {
      bc?.close();
      window.removeEventListener('storage', onStorage);
    };
  }, [platform, receive, ended]);

  // ── Reconcile on app open: migrate any legacy account, then activate the stored
  //    active account (loading its token from the secret store). Once, on mount. ─
  useEffect(() => {
    const ready = __OB_SAFE_EXPORT_VIEWER__ ? undefined : signInStarts();
    void (async () => {
      let rows = readIndexAtStart();
      if (rows.length < readIndex().length) {
        // Signed out, but the app quit too early, or another window is still at it. This drops
        // the account, so it also keeps its list, as at the end of signing out.
        for (const row of readIndex()) {
          if (rows.some((other) => other.id === row.id)) continue;
          if (rows.length === 0 ? row.libraries : !row.removed && mustKeep(row, row)) keepFormer(row, row, rows.length === 0);
        }
        writeIndex(rows);
      }
      let activeId = readActiveId();
      // One-time migration of the pre-OB-194 single account into the namespaced store.
      if (rows.length === 0) {
        const legacy = readLegacy();
        if (legacy) {
          const id = newAccountId();
          const row: StoredIndexRow = {
            id,
            name: accountHostLabel(resolveAccountUrl()),
            email: null,
            subject: null,
            accountUrl: resolveAccountUrl(),
            connectedAt: legacy.connectedAt ?? Date.now(),
            lastServerUpdatedAt: legacy.lastServerUpdatedAt ?? null,
          };
          let stored = false;
          try {
            await secretStoreRef.current.set(id, legacy.token);
            stored = true;
          } catch {
            /* keychain write failed — leave the legacy record untouched so the next
               launch retries the migration, rather than stranding a dead, tokenless
               slot and discarding the only copy of the token (OB-194 review). */
          }
          if (stored) {
            // The list on this device was that account's.
            rows = [{...row, ...inRow(fromEarlier(readDevice()?.own ?? [], {}, getServerUrlOverride()))}];
            writeDevice(NOTHING_HERE);
            activeId = id;
            writeIndex(rows);
            writeActiveId(activeId);
            try {
              localStorage.removeItem(LEGACY_KEY);
            } catch {
              /* ignore */
            }
          }
        }
      }
      // None chosen yet, or it was removed in another window.
      if (rows.length > 0 && !rows.some((row) => row.id === activeId)) {
        activeId = accountAfter(rows, '')?.id ?? null;
      }
      for (const [id, able] of Object.entries(readUndeleted())) {
        if (rows.some((row) => row.id === id)) continue;
        if (!__OB_SAFE_EXPORT_VIEWER__) clearCommentDrafts(id);
        void whileLeaving(id, async () => void await eraseKey(id, able));
      }
      if (rows.length) {
        indexRef.current = rows;
        setAccounts(rows);
      }
      const target = activeId ? rows.find((r) => r.id === activeId) : undefined;
      if (!target) {
        // The one noted as in use may have been signed out in another window.
        if (!activeIdRef.current) writeActiveId(null);
        else if (!indexRef.current.some((row) => row.id === activeIdRef.current)) goOnAs(null);
        return;
      }
      goOnAs(target.id);
      setLastSyncedAt(target.lastServerUpdatedAt);
      const tok = await secretStoreRef.current.get(target.id);
      if (activeIdRef.current !== target.id) return;
      if (tok) await activateRef.current(target.id, tok);
      else refuse(target.id);
    })().finally(ready);
    // Run once on mount; everything it touches is reached through stable refs.
  }, []);

  // ── Push the ACTIVE account's local changes (debounced, skipped when unchanged).
  useEffect(() => {
    if (!token) return;
    // An activation syncs by itself. What changes during it is sent after it.
    if (activatingDepth.current > 0) return;
    const id = activeIdRef.current;
    const changed = (): boolean => !!id
      && (mayDiffer(recordOf(id)) || (syncedPreferences.current !== null && JSON.stringify(preferences) !== syncedPreferences.current));
    if (!id || !changed()) return;
    const timer = setTimeout(() => {
      // Re-check at fire time: another sync may have sent it, or one is on its way.
      if (activeIdRef.current !== id || !changed() || activatingDepth.current > 0) return;
      setStatus('syncing');
      sync(id, token, () => mounted.current && inUse(token))
        .then((synced) => {
          if (!synced) return;
          if (synced.failed) throw synced.failed;
          setLastSyncedAt(synced.updatedAt);
          setStatus('connected');
          setError(null);
        })
        .catch((err: unknown) => {
          if (!inUse(token)) return;
          const aid = activeIdRef.current;
          if (aid && err instanceof AccountError && err.status === 401) {
            void rejectedRef.current(aid, token);
            return;
          }
          setStatus('error');
          setError(t('account.error.syncFailed'));
        });
    }, Math.max(1200, Math.min((failedSaves.current.get(id)?.until ?? 0) - Date.now(), LONGEST_SAVE_PAUSE_MS)));
    return () => clearTimeout(timer);
  }, [token, preferences, libraries, activations, recordOf, sync, inUse]);

  const signIn = useCallback(() => {
    const state = rand();
    const pending: PendingSignIn = {state, at: Date.now()};
    pendingState.current = pending;
    writePendingState(pending);
    if (pendingTimer.current) clearTimeout(pendingTimer.current);
    pendingTimer.current = setTimeout(() => {
      endPending();
      setStatus((s) => (s === 'connecting' ? restingStatus() : s));
      setError(t('account.error.timedOut'));
    }, PENDING_TTL_MS);
    setSignInPending(true);
    // An account in use keeps its own status while another is being added.
    if (!token && !identityOnly) setStatus('connecting');
    setError(null);
    // A place left by an earlier sign-in in this tab: the new window would inherit it.
    forgetReturnPlace();
    // Reserve the popup synchronously while this call still has user activation;
    // the capability probe below is async and browsers otherwise block it.
    const pendingPopup = !platform?.openSignIn && typeof window !== 'undefined'
      ? window.open('about:blank', SIGN_IN_WINDOW, 'width=520,height=720')
      : null;
    signInWindow.current = pendingPopup;
    void (async () => {
      const redirectUri =
        platform?.redirectUri ?? (typeof window !== 'undefined' ? `${window.location.origin}/account/callback` : '');
      let url = client.connectUrl({redirectUri, state, name});

      // The mount-time capability check is shared with settings copy. Await the
      // cached promise here, so a fast click neither duplicates the probe nor races
      // into the branded account-service flow.
      if (await probeAbleMode()) {
        const delegated = new URL(API.ableOauthAuthorize, window.location.origin);
        delegated.searchParams.set('handoff_state', state);
        url = delegated.toString();
      }

      // Cancelled, or started again, while the probe was out.
      if (pendingState.current !== pending) return;
      if (platform?.openSignIn) {
        platform.openSignIn(url);
      } else if (typeof window !== 'undefined') {
        // Web: a popup keeps the app mounted to receive the handoff; fall back to a
        // full navigation if the popup is blocked.
        if (pendingPopup) pendingPopup.location.replace(url);
        else {
          rememberReturnPlace();
          window.location.href = url;
        }
      }
    })();
  }, [client, name, platform, probeAbleMode, token, identityOnly, endPending, restingStatus]);

  /**
   * Sign in from a manually pasted code. Unlike {@link receive} this skips the
   * CSRF state check — a paste is a deliberate in-app action by the user, not an
   * unsolicited deep link that any web page could trigger — and still validates
   * the token server-side. Clears any pending deep-link sign-in so a stray late
   * callback can't re-fire.
   */
  const submitCode = useCallback(
    (raw: string) => {
      const tok = extractToken(raw);
      if (!tok) {
        setStatus((s) => (token || identityOnly ? s : 'error'));
        setError(t('account.error.invalidCode'));
        return;
      }
      endPending();
      setStatus('connecting');
      setError(null);
      void addFromToken(tok);
    },
    [addFromToken, endPending, token, identityOnly],
  );

  const cancel = useCallback(() => {
    endPending();
    // Our own window, if the browser still lets us reach it.
    try { signInWindow.current?.close(); } catch { /* it may belong to another site by now */ }
    signInWindow.current = null;
    setStatus((s) => (s === 'connecting' ? restingStatus() : s));
    setError(null);
  }, [endPending, restingStatus]);

  const leave = useCallback((named: string | undefined, removed: boolean) => {
    if (named !== undefined && named !== activeIdRef.current) {
      if (indexRef.current.some((row) => row.id === named)) void forgetRef.current(named, removed);
      return;
    }
    endPending();
    setError(null);
    const id = activeIdRef.current;
    if (id) {
      void forgetRef.current(id, removed);
    } else {
      clearIdentity();
      setToken(null);
      setIdentityOnly(false);
      setLastSyncedAt(null);
      setStatus('disconnected');
    }
  }, [clearIdentity, endPending]);
  /** Its libraries in windows of this app close first, and can save. */
  const leaveSaved = useCallback((named: string | undefined, removed: boolean) => {
    const id = named ?? activeIdRef.current ?? undefined;
    if (__OB_SAFE_EXPORT_VIEWER__ || !libraryWindows || !id || id !== activeIdRef.current) return leave(named, removed);
    void libraryWindows.only(null).catch(() => true).then((closed) => { if (closed) leave(id, removed); });
  }, [leave, libraryWindows]);
  /** Sign out account `named`, or the ACTIVE one (forget its token; switch to another if any). */
  const signOut = useCallback((named?: string) => leaveSaved(named, false), [leaveSaved]);
  const removeAccount = useCallback((id: string) => leaveSaved(id, true), [leaveSaved]);

  const syncNow = useCallback(() => {
    const id = activeIdRef.current;
    if (!id) return;
    if (!__OB_SAFE_EXPORT_VIEWER__) {
      ownSites.current.delete(id);
      askingSites.current.delete(id);
    }
    if (token) {
      void activateRef.current(id, token);
      return;
    }
    if (identityOnly) {
      const assertion = tokensRef.current.get(id);
      if (assertion) void ableRefreshRef.current(id, assertion);
    }
  }, [token, identityOnly]);

  const setActiveAccount = useCallback(
    (id: string) => {
      if (id === activeIdRef.current && !chosen.current && !arriving.current) return;
      if (!indexRef.current.some((r) => r.id === id)) return;
      void (async () => {
        arriving.current = null; // the last choice counts
        chosen.current = id;
        clearIdentity(); // drop the prior account's live JWS at once
        const tok = tokensRef.current.get(id) ?? (await secretStoreRef.current.get(id));
        if (chosen.current !== id) return;
        chosen.current = null;
        if (!indexRef.current.some((r) => r.id === id)) return; // removed meanwhile
        if (!tok) {
          goOnAs(id);
          refuse(id);
          return;
        }
        await activateRef.current(id, tok);
      })();
    },
    [clearIdentity, goOnAs, refuse],
  );

  const keyOf = useCallback(async (id: string): Promise<string | null> => {
    const row = indexRef.current.find((candidate) => candidate.id === id);
    if (!row || row.identityOnly || row.needsSignIn || leavingRef.current.has(id)) return null;
    const key = tokensRef.current.get(id) ?? (await secretStoreRef.current.get(id)) ?? null;
    return leavingRef.current.has(id) || !indexRef.current.some((candidate) => candidate.id === id) ? null : key;
  }, []);

  const exposedAccounts = useMemo<ConnectedAccount[]>(
    () =>
      accounts.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        personName: r.personName ?? earlierName(r),
        accountUrl: r.accountUrl,
        status: r.id === activeAccountId ? status : r.needsSignIn ? 'error' : 'connected',
        needsSignIn: r.needsSignIn === true,
        identityOnly: r.identityOnly === true,
        subject: r.subject,
      })),
    [accounts, activeAccountId, status],
  );

  const activeAccountUrl = useMemo(
    () => accounts.find((r) => r.id === activeAccountId)?.accountUrl ?? accountUrlDefault,
    [accounts, activeAccountId, accountUrlDefault],
  );

  // OB-202: re-mint the active identity now so the owner is re-scoped before the
  // data server starts requiring a (forwarding) audience; returns the minted aud.
  const remintIdentity = useCallback(
    async (): Promise<string | null> => (token ? ((await refreshRef.current(token))?.aud ?? null) : null),
    [token],
  );

  const keptHere = useCallback((): string | null => {
    if (keepsThisLibrary(getIdentityServer())) return getIdentityCredential().jws ?? null;
    const made = hereRef.current;
    return made && inUse(made.key) && made.asked === getForwardingAudience() && made.until > Date.now() ? made.identity : null;
  }, [inUse]);
  const makeHere = useCallback(async (): Promise<string | null> => {
    const row = indexRef.current.find((candidate) => candidate.id === activeIdRef.current);
    const key = row && !arriving.current ? tokensRef.current.get(row.id) : undefined;
    if (!row || !key || row.identityOnly || row.needsSignIn) return null;
    const asked = getForwardingAudience();
    try {
      const res = await answerWithin(IDENTITY_LIMIT_MS, async (signal) => {
        const ended = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
        const make = async () => {
          const named = await client.getIdentityToken(key, asked ?? undefined);
          // As for the open library: refused the name, not the person.
          return named.status === 'audRejected' ? client.getIdentityToken(key) : named;
        };
        return Promise.race([make(), ended]);
      });
      if (res.status !== 'ok' || !running.current || !inUse(key)) return null;
      // Until a minute before it ends, but at least for a while: this clock can be wrong.
      const until = Math.max(Date.now() + 30_000, (new Date(res.expiresAt).getTime() || 0) - 60_000);
      hereRef.current = {key, asked, identity: res.identity, until};
      setMadeHere((count) => count + 1);
      return res.identity;
    } catch (err) {
      if (running.current && inUse(key) && err instanceof AccountError && err.status === 401) void rejectedRef.current(row.id, key);
      return null; // asked again with the next request
    }
  }, [client, inUse]);
  const identityHere = useMemo<IdentityHere>(() => ({
    ask: async () => keptHere() ?? (keepsThisLibrary(getIdentityServer()) ? null : makeHere()),
    kept: keptHere,
    remint: async () => {
      if (keepsThisLibrary(getIdentityServer())) return remintIdentity();
      const made = await makeHere();
      return (made && personaOf(made)?.aud) || null;
    },
    made: madeHere,
  }), [keptHere, makeHere, remintIdentity, madeHere]);

  const value = useMemo<AccountContextValue>(
    () => ({
      status,
      connected: (!!token || identityOnly) && (status === 'connected' || status === 'syncing'),
      token,
      deviceName: name,
      lastSyncedAt,
      error,
      accountUrl: activeAccountUrl,
      ableMode,
      signIn,
      submitCode,
      cancel,
      signInPending,
      signOut,
      visit,
      answerVisit,
      askVisit,
      syncNow,
      accounts: exposedAccounts,
      activeAccountId,
      setActiveAccount,
      addAccount: signIn,
      removeAccount,
      onLeave,
      keyOf,
      remintIdentity,
      identityHere,
      identityIssuance,
      identityExpired,
      syncedLibraries,
      signedIn,
    }),
    [
      status,
      token,
      identityOnly,
      name,
      lastSyncedAt,
      error,
      activeAccountUrl,
      ableMode,
      signIn,
      submitCode,
      cancel,
      signInPending,
      signOut,
      visit,
      answerVisit,
      askVisit,
      syncNow,
      exposedAccounts,
      activeAccountId,
      setActiveAccount,
      removeAccount,
      onLeave,
      keyOf,
      remintIdentity,
      identityHere,
      identityIssuance,
      identityExpired,
      syncedLibraries,
      signedIn,
    ],
  );

  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
};

export const useAccount = (): AccountContextValue => {
  const ctx = useContext(AccountContext);
  if (!ctx) throw new Error('useAccount must be used within an <AccountProvider>');
  return ctx;
};

/** The account context, or `null` outside an {@link AccountProvider} — for
 *  display-only chrome that should degrade rather than crash without one. */
export const useOptionalAccount = (): AccountContextValue | null => useContext(AccountContext);
