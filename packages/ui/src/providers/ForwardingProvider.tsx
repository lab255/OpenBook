import React, {createContext, PropsWithChildren, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {
  ForwardingApiError,
  ForwardingClient,
  SiteReattachError,
  decodeIdentity,
  onIdentityChange,
  setForwardingAudience,
  type SiteVisibility,
  type TunnelStatus,
} from '@book.dev/sdk';
import {useAccount, type ConnectedAccount} from './AccountProvider';
import {useHud} from './HudProvider';
import {usePlatformCapabilities} from './PlatformCapabilitiesProvider';
import {
  ensureClaimedForForwarding,
  reconcileForwardingAudience,
  type AudienceBindDeps,
  type AudienceNoticeCode,
  type ForwardingClaimOutcome,
} from './forwardingAudience';
import {
  asksToSignIn,
  librarySwitch,
  markStopped,
  readSignedOut,
  readStopped,
  SIGNED_OUT_KEY,
  STOPPED_KEY,
  writeSignedOut,
  type LibrarySwitch,
  type SignInRule,
} from './webSwitch';
import {findSharer, libraryHere, ownerHere, printOf, readSharer, sharerName, sharerSubject, updateSharer, writeSharer} from './forwardingAccount';
import {useData} from '@/data/DataProvider';
import {push as pushError} from '@/lib/errorLog';
import {setShareLinkOrigin} from '@/lib/pageActions';
import {otherLibraryAddress} from '@/lib/otherLibrary';
import {askToOwn, type OwnRefusal} from '@/lib/ownLibrary';
import {showToast} from '@/components/ui/toast';
import {t} from '@/i18n';

/**
 * Owns the *.book.pub forwarding tunnel for the whole app, so it keeps running
 * when the settings panel that toggled it closes, and resumes on launch. Only
 * active on the desktop (the platform supplies a keychain `KeyStore` + the IPC
 * `localFetch`); elsewhere it's inert (`supported: false`).
 *
 * Enabling runs `ForwardingClient.start()` — provision/reattach the site, then
 * open the reverse tunnel that serves the local data server over IPC (no port).
 * The on/off intent persists in localStorage so a relaunch re-dials automatically
 * once the account reconnects.
 */
const ENABLED_KEY = 'openbook.forwarding.enabled';
const PENDING_UNBIND_KEY_PREFIX = 'openbook.forwarding.pendingUnbind:';

/**
 * How long a signed-out flip's auto-resume intent stays armed (P1-6). Bounds the
 * popup-abandon case where the account status can stick at `connecting` with no
 * callback ever arriving — after this the intent is dropped, so a much-later
 * unrelated sign-in can never silently complete the (irreversible) claim.
 */
const SIGN_IN_RESUME_TTL_MS = 3 * 60 * 1000;
const START_RETRY_INITIAL_MS = 2_000;
const START_RETRY_MAX_MS = 5 * 60 * 1000;

/** Only failures that can plausibly heal without user action enter the launch retry loop. */
const isRetryableStartError = (error: unknown): boolean =>
  (error instanceof SiteReattachError && error.retryable) ||
  (error instanceof ForwardingApiError && (error.status >= 500 || error.status === 429)) ||
  error instanceof TypeError ||
  (error instanceof DOMException && (error.name === 'NetworkError' || error.name === 'TimeoutError'));

export type ForwardingErrorClass = 'ipc' | 'auth' | 'network' | 'unknown';

/** Reduce transport/account failures to UI-safe guidance at the provider boundary. */
export const classifyForwardingError = (error: unknown): ForwardingErrorClass => {
  if (error instanceof SiteReattachError) {
    return error.code === 'unreachable' ? 'network'
      : error.code === 'wrong-account' ? 'auth'
        : 'unknown';
  }
  if (error instanceof ForwardingApiError) {
    return error.status === 401 || error.status === 403 ? 'auth'
      : error.status >= 500 || error.status === 429 ? 'network'
        : 'unknown';
  }

  const fields = error && typeof error === 'object' ? (error as {status?: unknown; code?: unknown; detail?: unknown}) : {};
  const status = fields.status;
  const message = [error instanceof Error ? error.message : String(error), fields.detail, fields.code]
    .filter((value): value is string => typeof value === 'string')
    .join(' ');

  // Desktop localFetch failures are errors from the IPC bridge, not relay outages.
  if (/ipc connect failed|\bipc\b.*(?:connect|transport|channel|invoke)|(?:local service|sidecar).*(?:unavailable|not running|connect|refused)/i.test(message)) return 'ipc';
  if (status === 401 || status === 403 || /\b(?:401|403|unauthori[sz]ed|forbidden|account|keychain|credential|sign[ -]?in|auth(?:entication|ori[sz]ation)?)\b/i.test(message)) return 'auth';
  if (
    (typeof status === 'number' && status >= 500) ||
    error instanceof TypeError ||
    (error instanceof DOMException && (error.name === 'NetworkError' || error.name === 'TimeoutError')) ||
    /\b(?:dns|enotfound|eai_again|timed? out|timeout|relay|websocket|network|fetch failed|connection (?:closed|reset|refused))\b/i.test(message)
  ) return 'network';
  return 'unknown';
};

const describeForwardingError = (error: unknown): {code?: string; message: string; detail?: string} => {
  const fields = error && typeof error === 'object' ? (error as {code?: unknown; status?: unknown; detail?: unknown}) : {};
  const rawCode = error instanceof ForwardingApiError ? error.status : (fields.code ?? fields.status);
  const code = typeof rawCode === 'string' || typeof rawCode === 'number' ? String(rawCode) : undefined;
  const rawMessage = error instanceof Error ? error.message : String(error);
  const message = code && !rawMessage.includes(code) ? `${rawMessage} (${code})` : rawMessage;
  const detail = typeof fields.detail === 'string' ? fields.detail : undefined;
  return {code, message, detail};
};

const recordForwardingError = (error: unknown): ReturnType<typeof describeForwardingError> => {
  const info = describeForwardingError(error);
  pushError({subsystem: 'forwarding', ...info});
  return info;
};

interface Gate {
  now?: SiteVisibility;
  behind?: 'open' | 'unread';
}

/**
 * Who the web address lets in: what the account's service in front of it says, and the
 * library's own rule behind that. It counts as closed to people who aren't signed in only
 * once the library turns them away itself, since the service can go on by an older answer for
 * a while. A library that doesn't yet, although the service does, is told to. It is never
 * told to let people in here. `now` is undefined if it can't be known. `behind` means that
 * only the library is known to be closed.
 */
async function gateNow(client: ForwardingClient, web: LibrarySwitch | null): Promise<Gate> {
  const [there, rule] = await Promise.all([
    client.getSiteVisibility().catch(() => undefined),
    web?.readSignIn().catch(() => undefined),
  ]);
  const closed = there !== undefined && asksToSignIn(there);
  if (rule?.on) return closed ? {now: there} : {now: 'restricted', behind: there ? 'open' : 'unread'};
  if (closed) return await web?.askSignIn().catch(() => false) ? {now: there} : {};
  return rule ? {now: there} : {};
}

/**
 * Lets people through who aren't signed in: the account's service first, and the library once
 * that is known to do it. `seen` is what the library had before. If somebody closed the
 * address in the meantime, in another window say, that is the newer choice: the library stays
 * closed, and the service gets back what it had, or is closed if that isn't known.
 */
async function openGate(client: ForwardingClient, web: LibrarySwitch, seen: SignInRule, to: SiteVisibility, stillHere: () => boolean): Promise<void> {
  const was = await client.getSiteVisibility().catch(() => undefined);
  await client.setSiteVisibility(to).catch(() => undefined);
  const there = await client.getSiteVisibility().catch(() => undefined);
  if (there && asksToSignIn(there)) return;
  const newer = there && stillHere()
    ? await web.endSignIn(seen).then((is) => is === 'newer', () => false)
    : await web.readSignIn().then((now) => now.on && now.turn !== seen.turn, () => false);
  if (newer) await closeGate(client, was && asksToSignIn(was) ? was : 'restricted', true);
}

/**
 * Has the account's service ask people to sign in. One that says it does already is left as it
 * is, since `members` lets fewer people through than `restricted`. So is one that doesn't
 * answer: the library is closed by then, and it can be tried again.
 */
async function closeGate(client: ForwardingClient, to: SiteVisibility, onlyOpen = to === 'restricted'): Promise<void> {
  const there = await client.getSiteVisibility().catch(() => undefined);
  if (there === undefined || there === to || (onlyOpen && asksToSignIn(there))) return;
  await client.setSiteVisibility(to).catch(() => undefined);
}

/** Combined provisioning/tunnel status. `idle` = never started this session. */
export type ForwardingStatus = TunnelStatus | 'idle';

type ClaimRefusal = Extract<ForwardingClaimOutcome, {status: 'refused'}>['code'] | OwnRefusal;
type MayMove = (account: string) => Promise<boolean>;
type StillSo = () => Promise<boolean>;

interface ForwardingContextValue {
  /** The host can forward (desktop with keychain + IPC fetch). */
  supported: boolean;
  /** The user's on/off intent (persisted). */
  enabled: boolean;
  /** Live tunnel status. */
  status: ForwardingStatus;
  /** The assigned `<prefix>.book.pub` host, once known. */
  host: string | null;
  /**
   * The host at which the library is *currently reachable* by others — the
   * assigned host, but only while publishing is enabled and the tunnel is
   * actually online; `null` otherwise. The single publish predicate behind
   * both the share-link origin registry and the Share dialog's link hint.
   */
  publishedHost: string | null;
  /** The server of the open library, when that isn't the library of this address. */
  otherLibrary?: string | null;
  /**
   * The published site's real audience scope, read from the account (`SiteView.visibility`)
   * once the tunnel is online — `null` until loaded or when not published. A fresh
   * site is `restricted` by default, and the edge serves ONLY `public` anonymously, so
   * a page set "public" on a non-`public` address is still bounced for anyone not
   * signed in. Surfacing the REAL scope lets the UI say so honestly instead of implying
   * "anyone with the link" works when it doesn't.
   */
  siteVisibility: SiteVisibility | null;
  /**
   * The address is online, but its audience couldn't be read, so nobody can say who gets
   * in. Optional, so the default below, which exported pages carry, keeps its bytes.
   */
  siteVisibilityUnread?: boolean;
  /**
   * The library asks everyone to sign in, but the account's service in front of it hasn't
   * confirmed that it does too. Nobody gets in without signing in, and yet they may not be
   * shown the way to sign in. `unread` if the service didn't answer: then nobody can say what
   * opening the address would do. Optional for the same reason.
   */
  siteVisibilityBehind?: 'open' | 'unread' | null;
  /** A {@link setSiteVisibility} PATCH is in flight. */
  siteVisibilityBusy: boolean;
  /**
   * Set the published site's audience scope via the existing account route
   * (`PATCH /api/sites/:id`, owner-only + whitelist-validated server-side). The desktop
   * only ever runs this on the owner's own device under their device bearer token, so it
   * can't widen anyone else's exposure. The answer is what the account says afterwards,
   * whatever became of the request, or `undefined` if that can't be read.
   */
  setSiteVisibility: (v: SiteVisibility) => Promise<SiteVisibility | undefined>;
  /** Read the audience scope again. `undefined` if it can't be, or without an address; it is
   *  then {@link siteVisibilityUnread}. With `toOpen`, also while the service doesn't answer and
   *  only the library is known to be closed. Optional for the same reason as that. */
  readSiteVisibility?: (toOpen?: boolean) => Promise<SiteVisibility | undefined>;
  busy: boolean;
  error: string | null;
  errorClass: ForwardingErrorClass | null;
  /** A launch retry is armed, or the live tunnel client owns automatic redial. */
  retryPending: boolean;
  /**
   * A localizable audience-bind/unbind notice (OB-202), shown when the tunnel is up
   * but the audience hardening is incomplete (`partialUnscoped`/`ensureRescope`), a
   * bind step threw (`bindFailed`), or a disable couldn't confirm the relax
   * (`unbindHeld`). The view maps `code` to a `forwarding.*` string; `detail` is the
   * raw error for the `{error}` codes. `null` when there's nothing to show.
   */
  audienceNotice: {code: AudienceNoticeCode; detail?: string} | null;
  /**
   * Why a publish was refused before the tunnel opened, for localized + severity-aware
   * display: `unverified` is a precondition (the signed-in owner just needs a verified
   * identity — render it muted, like {@link signInHint}); `issuance-disabled` is that
   * precondition made terminal (the account server can't mint identities — 501 — so
   * don't offer the refresh affordance); `claim-failed` is a genuine failure (render
   * it as an error). `unconfirmed`: see {@link needsTurn}. An {@link OwnRefusal} is why the
   * library didn't get its new owner when the app asked, so that the address stayed off.
   * `null` when there's nothing to show.
   */
  claimRefusal: ClaimRefusal | null;
  /** Forgets why the address stayed off, once that was read. Optional for the same reason as
   *  {@link siteVisibilityUnread}. */
  forgetRefusal?: () => void;
  /**
   * A signed-out flip started the sign-in handoff and the enable will auto-resume
   * the moment the account connects (this session only — the intent is NOT
   * persisted, so an abandoned sign-in can never publish on a later launch). The
   * view renders an explicit "finish signing in" notice instead of letting the
   * toggle silently snap back.
   */
  signInPending: boolean;
  /** Signing out of account `id` would take this library off the web. */
  leavesWeb?: (id: string) => boolean;
  /**
   * The address is on but stays off the web until its account can serve it. `signIn`: that
   * account isn't signed in here; `account` is null when only the library knows it.
   * `switch`: the library has no owner yet, and only the account in use (`id`) can become
   * it. `noAddress`: the account is signed in only for its identity.
   * Optional for the same reason as {@link siteVisibilityUnread}.
   */
  waitsFor?: {reason: 'signIn' | 'switch' | 'noAddress'; account: string | null; id: string | null} | null;
  /** The library still belongs to another account than its web address, which is this one.
   *  `pending`: it is handed over once this account is in use with a confirmed identity,
   *  because a person agreed to that. Only said while the address is online. */
  ownedByOther?: {account: string; id: string; pending: boolean} | null;
  /** Nobody knows for whom the address was turned on, and confirming the account in use
   *  can't tell, or nobody has said yet whom the library belongs to. It takes turning it off
   *  and on again. `owner`: whose the library is, or
   *  null when it has none or doesn't say. */
  needsTurn?: {owner: string | null} | null;
  /** Turn forwarding on: claim the address (sign-in first if needed) + dial out.
   *  `mayMove` asks the person before the library leaves another owner for the account
   *  named. A no turns nothing on. Without it the library stays with its owner. Where the
   *  app asks itself, `mayMove` isn't used: nobody is asked twice. `stillSo` says
   *  whether what somebody agreed to still holds, right before it is turned on. */
  enable: (mayMove?: MayMove, stillSo?: StillSo) => Promise<void>;
  /** Turn forwarding off: drop the tunnel but keep the site key (stable address). */
  disable: () => void;
  /**
   * Explicitly forget the stored site identity: drop any live tunnel and clear
   * the keystore slot, so the next enable provisions a FRESH address. The only
   * sanctioned identity-overwrite path (NAME-1) — reattach failures (outage,
   * wrong account, locked keychain) surface via `error` and keep the address;
   * intended to sit behind a future user-confirmed "reset address" affordance.
   */
  resetSiteIdentity: () => Promise<void>;
}

const DEFAULT: ForwardingContextValue = {
  supported: false,
  enabled: false,
  status: 'idle',
  host: null,
  publishedHost: null,
  siteVisibility: null,
  siteVisibilityBusy: false,
  setSiteVisibility: async () => undefined,
  busy: false,
  error: null,
  errorClass: null,
  retryPending: false,
  audienceNotice: null,
  claimRefusal: null,
  signInPending: false,
  enable: async () => undefined,
  disable: () => undefined,
  resetSiteIdentity: async () => undefined,
};

const ForwardingContext = createContext<ForwardingContextValue>(DEFAULT);

const readEnabled = (): boolean =>
  typeof localStorage !== 'undefined' && localStorage.getItem(ENABLED_KEY) === '1';
const writeEnabled = (on: boolean): void => {
  if (typeof localStorage !== 'undefined') localStorage.setItem(ENABLED_KEY, on ? '1' : '0');
};
/** On for every window of the app, and its account wasn't signed out. */
const sharedOn = (): boolean => readEnabled() && !readSignedOut();
const pendingUnbindKey = (accountUrl: string): string =>
  `${PENDING_UNBIND_KEY_PREFIX}${encodeURIComponent(accountUrl)}`;
const hasPendingUnbind = (accountUrl: string): boolean =>
  typeof localStorage !== 'undefined' && localStorage.getItem(pendingUnbindKey(accountUrl)) !== null;
const writePendingUnbind = (accountUrl: string): void => {
  if (typeof localStorage !== 'undefined') localStorage.setItem(pendingUnbindKey(accountUrl), '1');
};
const clearPendingUnbind = (accountUrl: string): void => {
  if (typeof localStorage !== 'undefined') localStorage.removeItem(pendingUnbindKey(accountUrl));
};
const clearAllPendingUnbinds = (): void => {
  if (typeof localStorage === 'undefined') return;
  for (let i = localStorage.length - 1; i >= 0; i -= 1) {
    const key = localStorage.key(i);
    if (key?.startsWith(PENDING_UNBIND_KEY_PREFIX)) localStorage.removeItem(key);
  }
};

export const ForwardingProvider: React.FC<PropsWithChildren> = ({children}) => {
  const {forwarding, ownLibrary} = usePlatformCapabilities();
  const {setHud} = useHud();
  const {
    connected, token, accountUrl, activeAccountId, status: accountStatus, signIn, signInPending: accountSignInPending,
    identityHere, identityIssuance, accounts, keyOf, onLeave,
  } = useAccount();
  const data = useData();
  const supported = !!forwarding;
  const otherLibrary = supported ? otherLibraryAddress(data) : null;

  const clientRef = useRef<ForwardingClient | null>(null);
  const clientKeyRef = useRef<{account: string | null; token: string} | null>(null);
  // Synchronous re-entrancy latch: `clientRef` isn't set until AFTER the claim
  // `await` inside `startTunnel`, so two entry points firing in the same tick (an
  // explicit flip + the resume effect, or a StrictMode double-invoke) could both
  // pass the `!clientRef.current` gate and each perform the IRREVERSIBLE claim.
  // This closes the window before the first await; cleared in `startTunnel`'s finally.
  const startingRef = useRef(false);
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  const activeAccountIdRef = useRef(activeAccountId);
  activeAccountIdRef.current = activeAccountId;
  /** The key a start failed with for good. Another key of that account may work. */
  const failedKeyRef = useRef<string | null>(null);
  /** The key of the account when it was recorded. While it is the same, so is the account. */
  const recordedKeyRef = useRef<string | null>(null);
  /** The account whose signing out took the address off the web, until it has signed in anew. */
  const [signedOut, setSignedOut] = useState(readSignedOut);
  const signedOutRef = useRef(signedOut);
  /** That account is really gone by now. It is still listed until its key is deleted. */
  const awayRef = useRef(true);
  /** The key it had here. */
  const leftKeyRef = useRef<string | null>(null);
  const {ask: askIdentity, kept: keptIdentity, remint: remintHere, made: madeHere} = identityHere;
  const web = useMemo(() => (forwarding ? librarySwitch(keptIdentity, forwarding.localFetch) : null), [forwarding, keptIdentity]);
  /** Counts the times the address was turned on or off here, so a late answer or a
   *  repeated try for an earlier one doesn't count. */
  const turnRef = useRef(0);
  const [turn, setTurn] = useState(0);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const [enabled, setEnabled] = useState<boolean>(() => readEnabled());
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const startRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startRetryDelayRef = useRef(START_RETRY_INITIAL_MS);
  const terminalStartErrorRef = useRef(false);
  const startTunnelRef = useRef<() => Promise<void>>(async () => undefined);
  const [status, setStatus] = useState<ForwardingStatus>('idle');
  const [host, setHost] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorClass, setErrorClass] = useState<ForwardingErrorClass | null>(null);
  const [audienceNotice, setAudienceNotice] = useState<{code: AudienceNoticeCode; detail?: string} | null>(null);
  const [claimRefusal, setClaimRefusal] = useState<ClaimRefusal | null>(null);
  const [siteVisibility, setSiteVis] = useState<SiteVisibility | null>(null);
  const [siteVisibilityUnread, setSiteVisUnread] = useState(false);
  const [siteVisibilityBehind, setSiteVisBehind] = useState<'open' | 'unread' | null>(null);
  const [siteVisibilityBusy, setSiteVisBusy] = useState(false);
  const [signInPending, setSignInPending] = useState(false);
  /** The library's owner, when no account is recorded and that one isn't signed in here. */
  const [ownerAway, setOwnerAway] = useState<string | null>(null);
  /** The recorded account, when it is listed here but its key is gone. */
  const [keyGone, setKeyGone] = useState<string | null>(null);
  /** The library went on the web without belonging to the account of the address. */
  const [otherOwner, setOtherOwner] = useState<'pending' | 'stays' | null>(null);
  /** The record names nobody. `sameKey`: its entry still has the key it was recorded with. */
  const [nameless, setNameless] = useState<{sameKey: boolean; owner: string | null} | null>(null);
  // The auto-resume (P1-6) can complete with Settings closed / off-screen, so flag
  // the resume so we can announce it with a toast once the address is live.
  const resumedRef = useRef(false);
  const outageFailureCountRef = useRef(0);
  const outageToastShownRef = useRef(false);
  const audienceReconcileRef = useRef<Promise<void>>(Promise.resolve());

  // The latest issuance verdict, read at claim time through a ref so the memoized
  // `audienceDeps` below stays stable across issuance state changes.
  const identityIssuanceRef = useRef(identityIssuance);
  identityIssuanceRef.current = identityIssuance;

  /** The address keys of account `id`, or of the one in use when nobody is recorded. */
  const storeOf = useCallback(
    (id: string | undefined) => (id && forwarding?.keyStoreFor?.(id)) || forwarding?.keyStore,
    [forwarding],
  );

  // Show the reserved address even before the tunnel connects.
  useEffect(() => {
    if (!forwarding) return;
    const sharer = findSharer(accountsRef.current);
    if (sharer === null) return; // its account isn't here, and another one's address is not this one
    storeOf(sharer?.id)
      ?.load()
      .then((id) => id && setHost(id.host))
      .catch(() => undefined);
  }, [forwarding, storeOf]);

  const here = useMemo(() => libraryHere(askIdentity, forwarding?.localFetch), [forwarding, askIdentity]);
  // The side effects the audience-bind drives — the data-server policy writes
  // (`PUT /api/instance`), the owner-token re-mint, and the local scoping seam.
  // Bundled here so the orchestration (in `./forwardingAudience`) stays pure and
  // unit-tested without React.
  const audienceDeps = useMemo<AudienceBindDeps>(
    () => ({
      ...here, // never the open library, which can be one from another server
      remintIdentity: remintHere, // the open library's is another one, and stays as it is
      setLocalAudience: setForwardingAudience,
      identityIssuance: () => identityIssuanceRef.current,
      appAsks: !!ownLibrary,
    }),
    [here, remintHere, ownLibrary],
  );

  // Bind the instance's identity audience to the canonical forwarded host (OB-202).
  // Once exposed, the edge mints aud-scoped viewer tokens for this host, so the
  // origin must accept that audience (and reject another site's — `requireAudience`,
  // fail-closed). The local owner reaches the SAME server over loopback with their
  // OWN token, so the bind is a seamless three-phase switch that proceeds to
  // `requireAudience` ONLY once the owner's token is confirmed host-scoped, and
  // rolls back rather than strand the owner — see `ensureForwardingAudience`.
  // `ensure` also short-circuits on relaunch when the server already persisted the
  // binding (it re-scopes this session's token instead of relaxing + re-asserting).
  const reconcileAudience = useCallback(
    (assigned: string | null) => {
      // A failed re-mint must not poison the serialization chain forever; a later
      // recovery signal still gets its turn.
      audienceReconcileRef.current = audienceReconcileRef.current.catch(() => undefined).then(async () => {
        const outcome = await reconcileForwardingAudience(
          assigned,
          {
            hasPendingUnbind: () => hasPendingUnbind(accountUrl),
            clearPendingUnbind: () => clearPendingUnbind(accountUrl),
            isEnabled: () => enabledRef.current,
          },
          audienceDeps,
        );
        if (outcome.status === 'held' || outcome.status === 'partial' || outcome.status === 'failed') {
          setAudienceNotice({code: outcome.code, detail: outcome.reason});
        } else {
          setAudienceNotice(null);
        }
      });
      return audienceReconcileRef.current;
    },
    [accountUrl, audienceDeps],
  );

  const cancelStartRetry = useCallback(() => {
    if (startRetryTimerRef.current) clearTimeout(startRetryTimerRef.current);
    startRetryTimerRef.current = null;
  }, []);

  useEffect(() => {
    if (token) return;
    cancelStartRetry();
    terminalStartErrorRef.current = false;
    setClaimRefusal(null);
  }, [token, cancelStartRetry]);

  const scheduleStartRetry = useCallback(() => {
    if (!enabledRef.current || startRetryTimerRef.current) return;
    const delay = startRetryDelayRef.current;
    startRetryDelayRef.current = Math.min(delay * 2, START_RETRY_MAX_MS);
    startRetryTimerRef.current = setTimeout(() => {
      startRetryTimerRef.current = null;
      if (enabledRef.current) void startTunnelRef.current();
    }, delay);
  }, []);

  const handleTunnelStatus = useCallback((next: TunnelStatus) => {
    if (next === 'online') {
      outageFailureCountRef.current = 0;
      outageToastShownRef.current = false;
      terminalStartErrorRef.current = false;
      setError(null);
      setErrorClass(null);
    }
    setStatus(next);
  }, []);

  const handleDialError = useCallback((dialError: unknown) => {
    const info = recordForwardingError(dialError);
    outageFailureCountRef.current += 1;
    if (outageFailureCountRef.current >= 2) {
      setError(info.message);
      setErrorClass(classifyForwardingError(dialError));
    }
  }, []);

  /** Closes this window's connection, at once and for good. */
  const closeHere = useCallback(() => {
    turnRef.current += 1;
    cancelStartRetry();
    clientRef.current?.stop();
    clientRef.current = null;
    setStatus('offline');
    terminalStartErrorRef.current = false;
    outageFailureCountRef.current = 0;
    outageToastShownRef.current = false;
    setAudienceNotice(null);
    setClaimRefusal(null);
    setSignInPending(false); // an explicit "off" also cancels a pending auto-resume
    resumedRef.current = false; // …and suppresses its (now-stale) "forwarding is on" toast
  }, [cancelStartRetry]);

  /** Another window turned the address off, or signed its account out. */
  const followOthers = useCallback(() => {
    closeHere();
    enabledRef.current = readEnabled();
    setEnabled(enabledRef.current);
    signedOutRef.current = readSignedOut();
    setSignedOut(signedOutRef.current);
    awayRef.current = false; // this window can still have the key
    leftKeyRef.current = null;
    setTurn(turnRef.current); // if it is on again there, this window starts anew
  }, [closeHere]);

  /** The library's own switch covers the connections of the other windows. Tried again
   *  until it holds or the address is on again. */
  const keepOff = useCallback(() => {
    const turn = turnRef.current;
    const hold = (delay: number): void => {
      if (turnRef.current !== turn || sharedOn()) return;
      web?.turnOff().catch((switchError: unknown) => {
        recordForwardingError(switchError);
        const refused = Number((switchError as {status?: unknown} | null)?.status);
        if (!(refused >= 400 && refused < 500)) setTimeout(() => hold(Math.min(delay * 2, START_RETRY_MAX_MS)), delay);
      });
    };
    hold(START_RETRY_INITIAL_MS);
  }, [web]);

  /** Claims the library for the account of the address. The subject recorded with it is
   *  filled in once it is known: from that account's entry, but only while the entry has
   *  the very key it was recorded with. With another key it can be another person.
   *  Null when things changed meanwhile. */
  const claimFor = useCallback(async (sharer: ConnectedAccount, key: string): Promise<ForwardingClaimOutcome | null> => {
    const entry = () => accountsRef.current.find((account) => account.id === sharer.id)?.subject ?? null;
    const current = () => enabledRef.current && !signedOutRef.current && findSharer(accountsRef.current)?.id === sharer.id;
    let subject = sharerSubject();
    let print: string | undefined;
    let sameKey = true;
    if (!subject) {
      print = readSharer()?.print;
      const own = await printOf(key);
      sameKey = recordedKeyRef.current === key || (own !== null && own === print);
      if (sameKey) {
        print = own ?? undefined;
        if (!keyOf || await keyOf(sharer.id) === key) subject = entry();
      }
    }
    if (!current()) return null;
    updateSharer({id: sharer.id, name: sharer.email ?? sharer.name, subject, print: subject ? undefined : print});
    if (ownLibrary) updateSharer({takes: undefined}); // agreed to before the app asked itself
    const agreed = readSharer()?.takes;
    const claim = await ensureClaimedForForwarding(audienceDeps, {subject, now: entry(), takes: agreed});
    // What the person agreed to is done, even if the account has left by now.
    const got = claim.status === 'repaired' || claim.status === 'claimed';
    const record = readSharer();
    if (got && record?.id === sharer.id && record.takes === agreed) updateSharer({takes: undefined});
    if (!current()) return null;
    const owner = claim.status === 'refused' ? claim.owner : claim.status === 'already' ? claim.otherOwner ?? null : null;
    // It was about another owner than there is now, or there is none to take it from.
    const {takes} = readSharer() ?? {};
    if (takes && owner !== undefined && owner !== takes) updateSharer({takes: undefined});
    if (claim.status !== 'refused') setOtherOwner(!owner ? null : readSharer()?.takes ? 'pending' : 'stays');
    setNameless(subject || claim.status !== 'refused' ? null : {sameKey, owner: owner ?? null});
    return claim;
  }, [keyOf, audienceDeps, here, ownLibrary]);

  const startTunnel = useCallback(async () => {
    if (!forwarding || clientRef.current || startingRef.current) return;
    if (!sharedOn()) return followOthers(); // turned off in another window, or signed out there
    if (signedOutRef.current) return;
    cancelStartRetry();
    startingRef.current = true; // latch BEFORE the first await (see startingRef)
    setBusy(true);
    if (outageFailureCountRef.current === 0) {
      setError(null);
      setErrorClass(null);
    }
    setAudienceNotice(null);
    const turn = turnRef.current;
    const stopped = readStopped();
    let key: string | null = null;
    let client: ForwardingClient | null = null;
    let justRecorded = false;
    let asking = true; // the library on this device, which may answer a moment later
    try {
      let sharer = findSharer(accountsRef.current);
      if (sharer === undefined) {
        // Turned on before this was recorded. The library's owner is the account that last
        // put it on the web; it may not be the one in use by now. Only a library without an
        // owner takes that one.
        const owner = await ownerHere(here);
        const known = accountsRef.current;
        sharer = findSharer(known); // turned on in another window meanwhile
        if (sharer === undefined) {
          sharer = known.find((account) => (owner ? account.subject === owner : account.id === activeAccountIdRef.current)) ?? null;
          setOwnerAway(owner && !sharer ? owner : null);
          justRecorded = enabledRef.current && !!sharer;
          if (justRecorded) writeSharer(sharer);
        }
      }
      if (!enabledRef.current || !sharer) return;
      const inUse = sharer.id === activeAccountId;
      if (!inUse && !forwarding.keyStoreFor) return; // served again once it is in use
      key = inUse ? token : (await keyOf?.(sharer.id)) ?? null;
      setKeyGone(key || inUse ? null : sharer.id);
      if (!key) return;
      if (justRecorded) recordedKeyRef.current = key;
      // Publish implies claim (OB-209): an outbound tunnel exposes the loopback
      // instance, bypassing the boot exposure backstop — so an UNCLAIMED instance
      // would be served anonymous + world-writable (rule-0 → guestAccess:'write').
      // Atomically claim ownership to this account's verified subject BEFORE dialing
      // out; refuse (and roll the intent back) if there's no verified identity to
      // claim with, so we never leave it unclaimed-and-exposed. The refusal is a
      // localized, severity-aware notice (`claimRefusal`), not a raw `error` string.
      const claim = await claimFor(sharer, key);
      if (turnRef.current !== turn) return;
      if (!claim) {
        scheduleStartRetry();
        return;
      }
      if (claim.status === 'refused') {
        setStatus('offline');
        setClaimRefusal(claim.code);
        // A boot-time identity/claim race must not erase the user's durable
        // publish intent. Keep retrying refusals that can heal; only a server
        // that explicitly disables identity issuance is terminal for this account.
        if (claim.code !== 'issuance-disabled') scheduleStartRetry();
        return;
      }
      setClaimRefusal(null);
      await web?.turnOn();
      asking = false;
      if (turnRef.current !== turn) return;
      if (readStopped() !== stopped) {
        // Turned off in another window meanwhile, and the library's switch on just now.
        followOthers();
        if (!sharedOn()) keepOff();
        return;
      }
      // The person may have signed this account out by now, or signed in to it again.
      const keyNow = keyOf ? await keyOf(sharer.id) : key;
      if (turnRef.current !== turn) return;
      if (keyNow !== key || findSharer(accountsRef.current)?.id !== sharer.id) {
        scheduleStartRetry();
        return;
      }
      client = new ForwardingClient({
        accountUrl: inUse ? accountUrl : sharer.accountUrl,
        authToken: key,
        keyStore: storeOf(sharer.id) ?? forwarding.keyStore,
        localOrigin: '',
        // Another window may have turned the address off, also for good: this
        // connection then ends with it, even if the address is on again by now.
        localFetchImpl: async (input, init) => {
          if (readStopped() === stopped) return (forwarding.localFetch ?? fetch)(input, init);
          if (clientRef.current === client) followOthers();
          return new Response(null, {status: 503});
        },
        onStatus: handleTunnelStatus,
        onDialError: handleDialError,
        onHost: (canonicalHost) => {
          setHost(canonicalHost);
          void reconcileAudience(canonicalHost).catch((bindError: unknown) => {
            setAudienceNotice({code: 'bindFailed', detail: bindError instanceof Error ? bindError.message : String(bindError)});
          });
        },
      });
      clientRef.current = client;
      clientKeyRef.current = {account: sharer.id, token: key};
      const {host: assigned} = await client.start();
      if (clientRef.current !== client) return; // stopped meanwhile
      setHost(assigned);
      startRetryDelayRef.current = START_RETRY_INITIAL_MS;
      terminalStartErrorRef.current = false;
    } catch (e) {
      client?.stop();
      if (turnRef.current !== turn) return; // turned off meanwhile: nothing to report or retry
      if (client && clientRef.current !== client) return; // stopped meanwhile
      clientRef.current = null;
      setClaimRefusal(null);
      const info = recordForwardingError(e);
      if (waitingRef.current && waitingRef.current !== 'switch') return; // the account is gone, and the screen says so
      outageFailureCountRef.current += 1;
      setError(info.message);
      setErrorClass(classifyForwardingError(e));
      const retryable = asking || isRetryableStartError(e);
      terminalStartErrorRef.current = !retryable;
      failedKeyRef.current = key;
      setStatus(retryable && outageFailureCountRef.current >= 2 ? 'stalled' : 'offline');
      if (retryable) scheduleStartRetry();
    } finally {
      setBusy(false);
      startingRef.current = false;
      if (turnRef.current !== turn) {
        // Turned off and on again while this was under way: start afresh.
        if (enabledRef.current) void startTunnelRef.current();
      } else if (client && !clientRef.current && !terminalStartErrorRef.current) scheduleStartRetry();
    }
  }, [
    forwarding,
    token,
    keyOf,
    storeOf,
    claimFor,
    here,
    activeAccountId,
    accountUrl,
    reconcileAudience,
    audienceDeps,
    cancelStartRetry,
    scheduleStartRetry,
    handleTunnelStatus,
    handleDialError,
    web,
    followOthers,
    keepOff,
  ]);
  startTunnelRef.current = startTunnel;

  // Its account is gone from this device: nothing goes out under it any more.
  useEffect(() => {
    const used = clientKeyRef.current;
    if (!clientRef.current || !used?.account || accounts.some((account) => account.id === used.account)) return;
    clientRef.current.stop();
    clientRef.current = null;
    setStatus('offline');
  }, [accounts]);

  // The same account signed in again: the old key can't reconnect the tunnel, so let
  // the effect below open it with the new one. Another account leaves it alone.
  useEffect(() => {
    const used = clientKeyRef.current;
    if (!clientRef.current || !token || startingRef.current || used?.account !== activeAccountId || used.token === token) return;
    clientRef.current.stop();
    clientRef.current = null;
    terminalStartErrorRef.current = false;
  }, [token, activeAccountId]);

  // A new key for the account of the address: what failed for good with the old one may
  // work now. The key of another account changes nothing.
  useEffect(() => {
    if (!token || token === failedKeyRef.current || findSharer(accounts)?.id !== activeAccountId) return;
    if (failedKeyRef.current !== null) terminalStartErrorRef.current = false;
  }, [token, accounts, activeAccountId]);

  // The address can be served: its account is the one in use, or signed in beside it.
  const sharer = enabled ? findSharer(accounts) : undefined;
  const ownerMissing = sharer === undefined && ownerAway !== null && !accounts.some((account) => account.subject === ownerAway);
  const servable = sharer && sharer.id !== activeAccountId
    ? !!forwarding?.keyStoreFor && !sharer.needsSignIn && !sharer.identityOnly
    : sharer !== null && !ownerMissing && connected && (!!token || sharer === undefined);
  const waiting: NonNullable<ForwardingContextValue['waitsFor']>['reason'] | null = !enabled || status === 'online' ? null
    : !signedOut && sharer?.identityOnly ? 'noAddress'
      : signedOut || sharer === null || sharer?.needsSignIn || (sharer && keyGone === sharer.id) || ownerMissing ? 'signIn'
        : sharer && sharer.id !== activeAccountId && claimRefusal === 'unverified' && sharerSubject() ? 'switch' : null;
  const waitingRef = useRef(waiting);
  waitingRef.current = waiting;
  const waitsForName = !waiting ? null : sharer ? sharer.email ?? sharer.name : sharerName();
  const waitsForId = waiting && sharer ? sharer.id : null;
  const waitsFor = useMemo(
    () => (waiting ? {reason: waiting, account: waitsForName, id: waitsForId} : null),
    [waiting, waitsForName, waitsForId],
  );
  // From here on the account is what it takes, not another try.
  useEffect(() => {
    if (!waiting) return;
    outageFailureCountRef.current = 0;
    setError(null);
    setErrorClass(null);
    setStatus('offline');
  }, [waiting]);
  // The account a library without an owner waited for is in use now, or it is now known
  // who that account is.
  const activeSubject = accounts.find((account) => account.id === activeAccountId)?.subject;
  useEffect(() => {
    if (!activeAccountId || findSharer(accountsRef.current)?.id !== activeAccountId) return;
    cancelStartRetry();
    startRetryDelayRef.current = START_RETRY_INITIAL_MS;
    setClaimRefusal(null);
  }, [activeAccountId, activeSubject, cancelStartRetry]);

  // On the web, but the library is still another account's: look again with each identity.
  // If a person turned the address on for this account, it is handed over then.
  const [identities, setIdentities] = useState(0);
  useEffect(() => onIdentityChange(() => setIdentities((count) => count + 1)), []);
  useEffect(() => {
    const client = clientRef.current;
    const used = clientKeyRef.current;
    const own = findSharer(accountsRef.current);
    if (!otherOwner || !client || !used || !own || own.id !== used.account) return;
    void claimFor(own, used.token).then((claim) => {
      // Its new owner may now set what the other account's identity could not.
      if (claim?.status === 'repaired' && host && clientRef.current === client) return reconcileAudience(host);
      return undefined;
    }).catch(recordForwardingError); // asked again with the next identity
  }, [otherOwner, identities, madeHere, status, host, activeSubject, activeAccountId, claimFor, reconcileAudience]);
  const splitId = enabled && status === 'online' && otherOwner && sharer ? sharer.id : null;
  const splitName = splitId && sharer ? sharer.email ?? sharer.name : null;
  const ownedByOther = useMemo(
    () => (splitId && splitName ? {account: splitName, id: splitId, pending: otherOwner === 'pending'} : null),
    [splitId, splitName, otherOwner],
  );
  const needsTurn = useMemo(
    () => (enabled && claimRefusal === 'unconfirmed' ? {owner: null}
      : enabled && claimRefusal === 'unverified' && nameless && (!nameless.sameKey || sharer?.id !== activeAccountId) ? {owner: nameless.owner} : null),
    [enabled, claimRefusal, nameless, sharer?.id, activeAccountId],
  );

  // Resume on launch / once the account connects, when forwarding is enabled. This
  // is the SINGLE dial point for the intent-driven paths (relaunch, and the P1-6
  // signed-out auto-resume below): both just set `enabled`, and this effect opens
  // exactly one ForwardingClient into `clientRef` — so `disable()` can always stop
  // it (an orphaned client started off-book would stay published after an off flip).
  useEffect(() => {
    if (
      supported &&
      enabled &&
      !signedOut &&
      servable &&
      !clientRef.current &&
      !startingRef.current &&
      !startRetryTimerRef.current &&
      !terminalStartErrorRef.current &&
      !claimRefusal
    ) {
      void startTunnel();
    }
  }, [supported, enabled, turn, signedOut, servable, claimRefusal, startTunnel]);

  // A connected data client is the cheap recovery signal for a disabled publish:
  // retry once on launch/reconnection, without a polling loop. Reconciliation also
  // precedes the bind path above, so a stale required audience is never resurrected.
  useEffect(() => {
    if (!supported || !connected || !token || !hasPendingUnbind(accountUrl)) return;
    void reconcileAudience(enabled && host ? host : null).catch((unbindError: unknown) => {
      setAudienceNotice({
        code: 'unbindHeld',
        detail: unbindError instanceof Error ? unbindError.message : String(unbindError),
      });
    });
  }, [supported, connected, token, accountUrl, data, enabled, host, reconcileAudience]);

  // Drop the tunnel if the platform goes away (shouldn't happen mid-session).
  useEffect(
    () => () => {
      cancelStartRetry();
      clientRef.current?.stop();
    },
    [cancelStartRetry],
  );

  // Where the library is currently reachable by others, or `null` (see the
  // context doc). Computed once so the registry effect below and every context
  // consumer (e.g. the Share dialog's link hint) share one publish predicate.
  const publishedHost = enabled && status === 'online' && host ? host : null;
  const retryPending = startRetryTimerRef.current !== null || (
    clientRef.current !== null && (status === 'reconnecting' || status === 'stalled')
  );

  // Publish-aware copy links (P0-1): while the tunnel is live, "Copy link"
  // everywhere must emit the forwarded https host — `window.location` here is
  // `tauri://localhost`, dead for any recipient. Registered module-level (see
  // pageActions) so plain-module callers resolve it too; cleared the moment the
  // tunnel isn't actually serving, so we never hand out a link that 502s.
  useEffect(() => {
    if (otherLibrary) setShareLinkOrigin(otherLibrary, true);
    else setShareLinkOrigin(publishedHost);
    return () => setShareLinkOrigin(null);
  }, [publishedHost, otherLibrary]);

  // Reflect the REAL published-site visibility from the account while online. A
  // fresh site defaults to `restricted`, and the edge serves ONLY `public`
  // anonymously — so a page set "public" on a restricted address is still bounced
  // for anyone not signed in. Reading the true scope here lets the Share dialog /
  // Sharing tab say so honestly (and offer the one-flip fix) instead of implying
  // "anyone with the link" works. Cleared the moment we're not published.
  const visReads = useRef(0);
  const lastVisRead = useRef<Promise<Gate> | null>(null);
  const readSiteVisibility = useCallback(async (toOpen = false): Promise<SiteVisibility | undefined> => {
    const client = clientRef.current;
    const read = ++visReads.current;
    const reading = (async (): Promise<Gate> => {
      const gate = client ? await gateNow(client, web) : {};
      const {now, behind = null} = gate;
      // Only the last answer counts, and only for the address it is about. Whoever asked
      // earlier gets that one too.
      if (client !== clientRef.current) return {};
      if (read !== visReads.current) return lastVisRead.current ?? {};
      if (now) setSiteVis(now);
      setSiteVisUnread(!!client && !now); // the last value may no longer hold
      setSiteVisBehind(behind);
      return gate;
    })();
    lastVisRead.current = reading;
    const {now, behind} = await reading;
    return toOpen && behind === 'unread' ? undefined : now;
  }, [web]);
  useEffect(() => {
    visReads.current += 1;
    lastVisRead.current = null;
    setSiteVis(null);
    setSiteVisUnread(false);
    setSiteVisBehind(null);
    if (publishedHost) void readSiteVisibility();
  }, [publishedHost, readSiteVisibility]);

  // Flip the published site's audience scope through the EXISTING owner-only account
  // route. This never changes an access DEFAULT and only ever runs on the owner's own
  // device (their device bearer token), so it can't widen anyone else's exposure — the
  // account still whitelist-validates + enforces ownership server-side.
  const setSiteVisibility = useCallback(async (v: SiteVisibility) => {
    setSiteVisBusy(true);
    try {
      // The answer can get lost after the change was made, so it is what is read then that counts.
      const client = clientRef.current;
      if (asksToSignIn(v)) {
        // The library first: from then on it answers nobody who isn't signed in, whatever the
        // account's service still lets through, and also if that can't be reached.
        await web?.askSignIn().catch(() => undefined);
        if (client) await closeGate(client, v);
      } else {
        const seen = await web?.readSignIn().catch(() => undefined);
        // Without the library, nothing opens anyway.
        if (client && web && seen) await openGate(client, web, seen, v, () => client === clientRef.current);
      }
      return await readSiteVisibility();
    } finally {
      setSiteVisBusy(false);
    }
  }, [readSiteVisibility, web]);

  /** Turned on by a person: the address is that of the account in use. One that is on
   *  already keeps its account, and is only tried again. */
  const shareAsActive = useCallback((takes?: string, subject?: string) => {
    if (enabledRef.current) {
      cancelStartRetry();
      void startTunnelRef.current();
      return;
    }
    const account = accountsRef.current.find((one) => one.id === activeAccountIdRef.current);
    writeSharer(account ? {...account, subject: account.subject ?? subject ?? null} : null, takes);
    recordedKeyRef.current = tokenRef.current;
    setOwnerAway(null);
    turnRef.current += 1;
    setTurn(turnRef.current); // off and on in one go still opens a new connection
    writeSignedOut(null);
    signedOutRef.current = null;
    setSignedOut(null);
    enabledRef.current = true;
    setEnabled(true);
    writeEnabled(true);
  }, [cancelStartRetry]);

  /** Asks first if that would take the library from another owner. One that can't say who
   *  owns it, or an account that isn't known yet, moves nothing. */
  const turningOnRef = useRef(false);
  const turnOn = useCallback(async (mayMove?: MayMove, stillSo?: StillSo): Promise<boolean> => {
    if (turningOnRef.current) return false;
    turningOnRef.current = true;
    try {
      let takes: string | undefined;
      let subject: string | undefined;
      const id = activeAccountIdRef.current;
      const account = accountsRef.current.find((one) => one.id === id);
      if (!enabledRef.current && ownLibrary) {
        setClaimRefusal(null);
        const owner = await ownerHere(here).catch(() => undefined);
        if (!owner || owner !== account?.subject) {
          if (otherLibrary) return false; // the question is about the library on this computer
          if (stillSo && !(await stillSo() && activeAccountIdRef.current === id)) return false;
          // Right after a sign-in there may be none yet.
          const identity = await askIdentity().then(async (kept) => kept ?? (await remintHere(), await askIdentity())).catch(() => null);
          const refusal = identity ? await askToOwn(ownLibrary, identity)
            : identityIssuanceRef.current === 'unconfigured' ? 'issuance-disabled' : 'unverified';
          if (refusal) {
            setClaimRefusal(refusal);
            return false;
          }
          if (activeAccountIdRef.current !== id) { // it was asked about that one
            setClaimRefusal('account-changed');
            return false;
          }
          const claims = decodeIdentity(identity!)?.claims;
          if (claims) subject = `${claims.iss}#${claims.sub}`;
          // With its first owner it opens to others than before, as was said above.
          if (owner === null) stillSo = undefined;
        }
      } else if (!enabledRef.current && mayMove && account?.subject) {
        const owner = await ownerHere(here).catch(() => null);
        if (owner && owner !== account.subject) {
          if (!await mayMove(account.email ?? account.name)) return false;
          takes = owner;
        }
        if (activeAccountIdRef.current !== id) return false; // it was asked about that one
      }
      if (!enabledRef.current && stillSo && !(await stillSo() && activeAccountIdRef.current === id)) return false;
      clearAllPendingUnbinds();
      terminalStartErrorRef.current = false;
      shareAsActive(takes, subject);
      return true;
    } finally {
      turningOnRef.current = false;
    }
  }, [here, shareAsActive, ownLibrary, otherLibrary, askIdentity, remintHere]);
  const forgetRefusal = useCallback(() => { if (!enabledRef.current) setClaimRefusal(null); }, []);
  const askedRef = useRef<[MayMove?, StillSo?]>([]);

  const enable = useCallback(async (mayMove?: MayMove, stillSo?: StillSo) => {
    const own = enabledRef.current ? findSharer(accountsRef.current) : null;
    if (own && !own.needsSignIn) {
      // On, and its account is signed in: a sign-in wouldn't help, whatever is wrong.
      terminalStartErrorRef.current = false;
      shareAsActive();
      return;
    }
    if (!connected || !token) {
      // Can't claim an address without an account — start the sign-in handoff and
      // arm a resume intent for THIS attempt so the flip isn't a silent no-op: the
      // auto-resume effect below completes the enable once THIS sign-in connects.
      // The intent is deliberately not persisted (unlike ENABLED_KEY) and is bounded
      // (cleared on a cancelled/failed attempt, and after a TTL) so a later, unrelated
      // sign-in in the same session can't silently perform the irreversible claim.
      askedRef.current = [mayMove, stillSo];
      setSignInPending(true);
      signIn();
      return;
    }
    setSignInPending(false);
    await turnOn(mayMove, stillSo);
  }, [connected, token, signIn, shareAsActive, turnOn]);

  // Auto-resume the interrupted first flip (P1-6): the user flipped "Forward this
  // device" while signed out and we sent them off to sign in — complete the enable
  // for them once THIS sign-in attempt connects, instead of making them find the
  // toggle and flip it a second time. Crucially this does NOT dial directly: it only
  // sets `enabled`, and the single resume-on-launch effect above opens the one
  // ForwardingClient (so `disable()` can always stop it — a client started here
  // would be orphaned and stay published after an off flip). The claim warning is
  // shown before the flip even when signed out (see Settings → Access), so
  // the irreversible claim this may perform was consented to by that flip.
  useEffect(() => {
    if (!signInPending || !connected || !token) return;
    setSignInPending(false);
    resumedRef.current = true; // announce it once the address is live (may be off-screen)
    void turnOn(...askedRef.current).then((on) => { if (!on) resumedRef.current = false; });
  }, [signInPending, connected, token, turnOn]);

  // The account whose signing out took the library off the web is back, so the address is
  // too, still under that account. Another account never brings it back.
  useEffect(() => {
    if (!signedOut) return;
    const sharer = findSharer(accounts);
    const back = sharer === undefined ? accounts.find((account) => account.id === signedOut) : sharer;
    if (!back || back.needsSignIn) {
      awayRef.current = true;
      return;
    }
    // Signed out and in again before this window saw it gone: then its key is another one.
    const anew = back.id === activeAccountId && !!token && leftKeyRef.current !== null && token !== leftKeyRef.current;
    if (!awayRef.current && !anew) return;
    writeSignedOut(null);
    signedOutRef.current = null;
    setSignedOut(null);
    resumedRef.current = true;
  }, [signedOut, accounts, activeAccountId, token]);

  // Bound the resume intent so it can only complete THE attempt that armed it — never
  // a later, unrelated sign-in (add/switch account, a settings sync) whose connect
  // would otherwise trip the auto-resume into an unconsented, irreversible claim.
  // Clear it the instant the attempt ends without connecting (explicit cancel →
  // `disconnected`, failure → `error`), and time it out as a backstop for the
  // popup-abandon case where the account status can stick at `connecting` forever.
  useEffect(() => {
    if (!signInPending) return;
    // The status alone doesn't say it: an account that can't be reached stays at
    // `error` while its new sign-in is waiting.
    if (!accountSignInPending && (accountStatus === 'error' || accountStatus === 'disconnected')) {
      setSignInPending(false);
      return;
    }
    const timer = setTimeout(() => setSignInPending(false), SIGN_IN_RESUME_TTL_MS);
    return () => clearTimeout(timer);
  }, [signInPending, accountSignInPending, accountStatus]);

  // Announce an auto-resume once the address is actually live — it can complete with
  // Settings closed / off-screen, so a passing toast is the only feedback the user gets.
  useEffect(() => {
    if (!resumedRef.current) return;
    if (status === 'online' && host) {
      resumedRef.current = false;
      showToast({message: t('forwarding.resumedToast', {host})});
    }
  }, [status, host]);

  // Announce a real outage once per incident. A retryable one must fail at least
  // twice before it is considered stalled; terminal launch errors are actionable
  // immediately. Recovery re-arms the toast in `handleTunnelStatus`.
  useEffect(() => {
    if (!enabled || outageToastShownRef.current || (status !== 'offline' && status !== 'stalled')) return;
    if (!terminalStartErrorRef.current && outageFailureCountRef.current < 2) return;
    outageToastShownRef.current = true;
    if (status === 'stalled') {
      showToast({
        message: t('forwarding.stalledToast'),
        actionLabel: t('forwarding.stalledAction'),
        onAction: () =>
          setHud((draft) => {
            draft.settings.open = true;
            draft.settings.tab = 'access';
            draft.settings.section = null;
            return draft;
          }),
        durationMs: 15_000,
      });
      return;
    }
    showToast({
      message: error ? t('forwarding.offlineToastDetail', {error}) : t('forwarding.offlineToast'),
    });
  }, [enabled, status, error, setHud]);

  /** Takes the library off the web, whatever window has the connection. `leaver`: because
   *  that account is being signed out. Otherwise a person turned the address off. */
  const turnOff = useCallback((leaver: string | null) => {
    leftKeyRef.current = leaver === null ? null
      : clientKeyRef.current?.account === leaver ? clientKeyRef.current.token
        : leaver === activeAccountId ? token : null;
    closeHere(); // before anything that could fail
    if (leaver === null) {
      enabledRef.current = false;
      setEnabled(false);
      writeEnabled(false);
      writeSharer(null); // whoever turns it on next chooses again
      recordedKeyRef.current = null;
      setOwnerAway(null);
      setKeyGone(null);
      setOtherOwner(null);
      setNameless(null);
    }
    awayRef.current = false;
    signedOutRef.current = leaver;
    setSignedOut(leaver);
    writeSignedOut(leaver);
    markStopped();
    keepOff();
    if (leaver !== null) return; // it comes back as it was
    // Unwind the audience binding SAFELY: relax `requireAudience` FIRST (while our
    // token is still scoped, so the PUT verifies) and only THEN drop the scoping +
    // re-mint unscoped. If the relax is NOT confirmed, the scoping is left intact
    // rather than unscoping the owner behind a still-required audience (a permanent
    // loopback lockout) — see `unbindForwardingAudience`.
    // Record the intent before the IPC request: a process exit or dead sidecar can
    // no longer lose the detach. Confirmed reconciliation clears it.
    writePendingUnbind(accountUrl);
    void reconcileAudience(null).catch((unbindError: unknown) => {
      setAudienceNotice({
        code: 'unbindHeld',
        detail: unbindError instanceof Error ? unbindError.message : String(unbindError),
      });
    });
  }, [accountUrl, activeAccountId, token, closeHere, keepOff, reconcileAudience]);
  const disable = useCallback(() => turnOff(null), [turnOff]);

  /** The address belongs to the account recorded for it, whichever account is in use and
   *  whichever window has the connection. Before one is recorded, it can only be on under
   *  the one in use. */
  const leavesWeb = useCallback((id: string) => {
    if (!supported || !sharedOn()) return false;
    const sharer = findSharer(accountsRef.current);
    return sharer === undefined ? ownerAway === null && id === activeAccountIdRef.current : sharer?.id === id;
  }, [supported, ownerAway]);

  // Signing out, or removing the account, takes its library off the web at once.
  useEffect(
    () => onLeave?.((id, removed) => {
      const itsOwn = findSharer(accountsRef.current)?.id === id;
      if (leavesWeb(id)) turnOff(id);
      if (removed && itsOwn) updateSharer({name: null});
    }),
    [onLeave, leavesWeb, turnOff],
  );

  // What another window did. Once the account has signed in again there, this one can go on.
  useEffect(() => {
    if (!supported) return;
    const heard = (event: StorageEvent): void => {
      if (event.key === STOPPED_KEY) followOthers();
      else if (event.key === SIGNED_OUT_KEY && !readSignedOut()) {
        signedOutRef.current = null;
        setSignedOut(null);
      }
    };
    window.addEventListener('storage', heard);
    return () => window.removeEventListener('storage', heard);
  }, [supported, followOthers]);

  // The explicit "abandon this address" path (NAME-1): stop the tunnel, forget
  // the stored identity, and let the resume effect (when still enabled) — or the
  // next enable — provision a fresh address. Every OTHER path keeps the identity:
  // reattach failures surface through `error`/`status` above and never clear it.
  const resetSiteIdentity = useCallback(async () => {
    clientRef.current?.stop();
    clientRef.current = null;
    setStatus('offline');
    setError(null);
    setErrorClass(null);
    setHost(null);
    const sharer = findSharer(accountsRef.current);
    if (sharer !== null) await storeOf(sharer?.id)?.clear();
  }, [storeOf]);

  const value = useMemo<ForwardingContextValue>(
    () => ({
      supported, enabled, status, host, publishedHost, otherLibrary,
      siteVisibility, siteVisibilityUnread, siteVisibilityBehind, siteVisibilityBusy, setSiteVisibility, readSiteVisibility,
      busy, error, errorClass, retryPending, audienceNotice, claimRefusal, forgetRefusal, signInPending, waitsFor, ownedByOther, needsTurn, leavesWeb, enable, disable, resetSiteIdentity,
    }),
    [
      supported, enabled, status, host, publishedHost, otherLibrary,
      siteVisibility, siteVisibilityUnread, siteVisibilityBehind, siteVisibilityBusy, setSiteVisibility, readSiteVisibility,
      busy, error, errorClass, retryPending, audienceNotice, claimRefusal, forgetRefusal, signInPending, waitsFor, ownedByOther, needsTurn, leavesWeb, enable, disable, resetSiteIdentity,
    ],
  );

  return <ForwardingContext.Provider value={value}>{children}</ForwardingContext.Provider>;
};

export const useForwarding = (): ForwardingContextValue => useContext(ForwardingContext);
