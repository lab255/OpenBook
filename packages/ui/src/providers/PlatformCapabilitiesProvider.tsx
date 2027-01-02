import React, {createContext, PropsWithChildren, useContext} from 'react';
import type {BookFolderFile, FetchLike, KeyStore, ServerControls} from '@book.dev/sdk';

/** Where to open a page: a new tab or a separate new window. */
export type NewViewTarget = 'tab' | 'window';

/**
 * How the host handles new tabs/windows. The desktop sets `inWindow` so a "new
 * tab" becomes an in-window tab (a custom tab bar in the titlebar) and supplies
 * `openWindow` for a separate OS window. The web shell leaves this undefined, so
 * the UI falls back to `window.open` — a real browser tab or a popup window.
 */
export interface TabsPlatform {
  /** Tabs live inside the window (custom titlebar tab bar) rather than as OS tabs. */
  inWindow?: boolean;
  /** Open `pageId` in a separate OS window. */
  openWindow: (pageId: string) => void;
}

/**
 * The window-management buttons a frameless window must draw itself. The
 * desktop supplies these on Windows/Linux (where the window has no native title
 * bar); macOS keeps its native traffic lights, so it leaves this undefined and
 * the UI draws no custom controls.
 */
export interface WindowControls {
  minimize: () => void;
  toggleMaximize: () => void;
  close: () => void;
  /**
   * Observe the maximized state (to show maximize vs restore). Calls back with
   * the current value immediately and on every change; returns an unsubscribe.
   */
  watchMaximized?: (cb: (maximized: boolean) => void) => () => void;
}

/**
 * Per-account device-token storage, namespaced by a local account id (OB-194).
 * The client can hold several account.book.pub accounts at once (work + personal),
 * so each account's bearer token gets its own slot — no shared key, no
 * cross-account leakage. The desktop backs this with the OS keychain (one entry
 * per account id, like {@link ForwardingPlatform.keyStore}); the web shell — and
 * unsigned desktop *dev* builds, whose per-relink cdhash loses keychain access —
 * leave it undefined and the UI falls back to a namespaced-`localStorage` store.
 */
export interface AccountSecretStore {
  /** Read account `id`'s device token, or `null` when none is stored. */
  get(id: string): Promise<string | null>;
  /** Store (overwrite) account `id`'s device token. */
  set(id: string, token: string): Promise<void>;
  /** Forget account `id`'s device token. */
  delete(id: string): Promise<void>;
}

/**
 * How the host completes account.book.pub's deep-link sign-in. The desktop sets
 * a custom-scheme `redirectUri` (`openbook://auth-callback`), opens the browser
 * itself, and delivers the minted token back through the OS deep-link
 * (`onCallback`). The web shell leaves this undefined: it falls back to an
 * `${origin}/account/callback` popup that hands the token back same-origin.
 */
export interface AccountPlatform {
  /** The OAuth callback URI the account service redirects back to. Omit on web
   *  (the provider defaults to `${origin}/account/callback`). */
  redirectUri?: string;
  /** Open the sign-in URL in the system browser. Omit on web (defaults to a popup). */
  openSignIn?: (url: string) => void;
  /** Subscribe to deep-link callbacks carrying the minted token; returns an
   *  unsubscribe. Desktop only — web receives the token via its callback page. */
  onCallback?: (cb: (params: {token: string; state: string}) => void) => () => void;
  /** Secure, per-account device-token storage (OB-194). Omit on web / desktop dev;
   *  the UI then falls back to a namespaced-`localStorage` store. */
  secretStore?: AccountSecretStore;
}

/**
 * How the host reads/writes an on-disk book folder (the human-readable
 * `<book>/<page>.html` layout, lossless `openbook.library.json` sidecar). The
 * desktop supplies a native dialog + filesystem implementation; the web shell
 * leaves this undefined and the UI falls back to the File System Access API
 * (with a zip download/upload fallback for browsers that lack it).
 */
export interface BookFolderPlatform {
  /** Write an exported book folder to a host-chosen location. Resolves a summary
   *  (`location` to show the user, `count` of pages written), or `null` if the
   *  user cancelled. */
  export(files: BookFolderFile[]): Promise<{location: string; count: number} | null>;
  /** Read a host-chosen book folder back into files, or `null` if cancelled. */
  import?(): Promise<BookFolderFile[] | null>;
}

/**
 * How the host persists the forwarding site identity. Forwarding to *.book.pub
 * needs the Ed25519 device private key kept in the OS keychain, which only the
 * native shell can reach — so the desktop supplies a keychain-backed
 * {@link KeyStore} and the web shell leaves this undefined (forwarding is a
 * desktop-only affordance; the web app *is* the cloud).
 */
export interface ForwardingPlatform {
  keyStore: KeyStore;
  /**
   * The `fetch` the forwarding tunnel uses to serve inbound requests against the
   * local data server. On the desktop this is the IPC transport, so forwarded
   * traffic reaches the portless local server without opening a TCP port. Omit to
   * fall back to a normal `fetch` against a real `localOrigin`.
   */
  localFetch?: FetchLike;
  /** The same store for one account, whichever is in use. Without it, the address is only
   *  served while its own account is in use. */
  keyStoreFor?: (accountId: string) => KeyStore;
}

/**
 * How the host delivers `openbook://page/<id>` deep links into the running app.
 * Only the desktop (Tauri) shell registers the `openbook://` scheme, so it
 * supplies this; the web shell leaves it undefined (a web deep link is just a
 * normal `?page=<id>` URL the browser already routes). The UI subscribes and
 * navigates the primary pane to the page. Its presence is also the capability
 * flag the "Copy internal link" action keys off — an `openbook://` link is dead
 * anywhere the scheme isn't registered.
 */
export interface DeepLinkPlatform {
  /** Subscribe to inbound page deep links (a cold-start link plus every link
   *  while running); the callback receives the target page id. Returns an
   *  unsubscribe. */
  onNavigate(cb: (pageId: string) => void): () => void;
}

/** Security-relevant detail on an available update, when the check surfaced any. */
export interface UpdateSecurityInfo {
  /** True when the available update fixes a security issue affecting this build. */
  updateAvailable: boolean;
  /** The first version that ships the fix, when known (e.g. "1.72.0"). */
  fixedIn?: string;
}

/** An active server-authored warning for the running build. */
export interface UpdateAdvisory {
  /** Stable acknowledgement key. A different id must be shown again. */
  id: string;
  severity: 'vulnerable' | 'major-bug';
  /** Trusted only as plain text; consumers must never interpret markup. */
  message: string;
  /** Informational only. `affectedRange` is the server's matching authority. */
  minSafeVersion?: string;
  /** The authoritative node-semver range matched by the account service. */
  affectedRange: string;
}

/**
 * The normalized outcome of an update check. `checkForUpdate` never rejects —
 * transport / server failures resolve as `{status: 'error'}` so the UI can show
 * a calm inline error rather than crash. The version fields mirror the check
 * endpoint's `{latestVersion, latestMajor, latestForCurrentMajor, security}`
 * shape so the desktop integration can pass them straight through.
 */
export interface UpdateCheckResult {
  status: 'update-available' | 'up-to-date' | 'error';
  /** The newest version available for this build to move to (respects the
   *  current major line unless a major jump is offered). */
  latestVersion?: string;
  /** The newest version on any major line (e.g. a `2.x` when the user is on `1.x`). */
  latestMajor?: string;
  /** The newest version on the *current* major line — the safe, same-major update. */
  latestForCurrentMajor?: string;
  /** Security-relevant update detail, when the check surfaced any. */
  security?: UpdateSecurityInfo;
  /** Active warning for the running build, when the server returned one. */
  advisory?: UpdateAdvisory;
  /** Human-readable failure detail when `status === 'error'`. */
  error?: string;
}

/**
 * How the host checks for, downloads and applies app updates. Only the desktop
 * (Tauri) shell can self-update, so it supplies this; the web shell leaves it
 * undefined (the browser app is always the latest served build — nothing to
 * update) and the UI hides the whole updates section — the capability flag is
 * the *presence* of `platform.updates`, not any per-method probing. The desktop
 * implementation (`packages/app/src/data/updates.ts`) wraps
 * `@tauri-apps/plugin-updater` and its own restart. It intentionally
 * carries no cadence / security-only preference: those are user settings
 * persisted by the UI (see `lib/updatePreferences`), read by a scheduler, and
 * used to decide *when* and *what* to act on — the platform layer only performs
 * a single check / install step on demand.
 */
export interface UpdatesPlatform {
  /** False when another window owns the shared background check cadence. */
  backgroundChecks?: boolean;
  /** The running app's version string (e.g. "1.69.1"). */
  getAppVersion(): Promise<string>;
  /** Ask the update server whether a newer build exists. Never rejects — see
   *  {@link UpdateCheckResult}. */
  checkForUpdate(): Promise<UpdateCheckResult>;
  /**
   * Stay on the current major unless the user explicitly selects a major.
   * For upgrades, call beforeInstall after signature verification and before launching the
   * installer (Windows exits the app at that point), with the downloaded version if known.
   * Download and stage the newest matching build through the host's signed
   * update channel (the Tauri updater: pinned manifest endpoint + pinned
   * pubkey — NOT the `checkForUpdate` endpoint, which is informational).
   * Resolves `true` once an update is staged and a {@link relaunch} will apply
   * it; resolves `false` as a no-op when the manifest says this build is
   * already current (its 204 path) — nothing was staged, so callers MUST NOT
   * relaunch (it would just restart onto the same version) or claim an update
   * is ready. Rejects on download / signature-verification failure — callers
   * (the scheduler, the Settings action) surface that as their own error state.
   *
   * For an update within this major, call `accept` with the exact version from the signed
   * channel before downloading it. If it says no, install nothing and resolve `false`. A
   * host that never calls it can't promise that its button installs the version shown.
   */
  downloadAndInstall(
    upgrade?: {major: number; beforeInstall: (version?: string) => Promise<void>},
    accept?: (version: string) => boolean,
  ): Promise<boolean>;
  /**
   * The version the signed update channel would give this machine now if it asked for
   * that major, without downloading it. `null` when there is none. Rejects when the
   * channel can't be reached.
   *
   * Optional, like the version passed to beforeInstall. Without both, a download that
   * waits for a restart is compared by what {@link checkForUpdate} lists, which can't tell
   * when only this machine's build was withdrawn or replaced.
   */
  offeredVersion?(major: number): Promise<string | null>;
  /** A staged update is installed only by {@link relaunch}, and lost if the app closes
   *  without it, because installing ends the app. So its notice stays until answered. */
  installsOnRelaunch?: boolean;
  /** The host saves everything before a restart and asks if it can't, so don't ask here too. */
  savesBeforeRestart?: boolean;
  /** Relaunch the app, applying any update staged by {@link downloadAndInstall}. Resolves
   *  only if the person chose to keep the app open. */
  relaunch(): Promise<void>;
}

/** A library from the web that has a window, or had one when the app closed. */
export interface WindowLibrary {
  address: string;
  name: string;
  account: string | null;
  open: boolean;
  /** It had a window when the app closed, and has none yet. */
  again: boolean;
  cantReach: boolean;
}

interface WindowQuestion {title: string; body: string; leave: string}

/** What the host needs to open a library in a window. It asks for the link itself. */
export interface LibraryOpening {
  address: string;
  name: string;
  /** Whose sign-in opens it, or null to open it as any visitor. */
  account: string | null;
  /** Behind the main window, when it opens again after a start. */
  behind: boolean;
  /** How the app looks now. The library's page starts the same way. */
  look: {dark: boolean; sidebar: [number, number, number]; mode: string | null; appearance: string | null};
  words: {
    opening: string; cantReach: string; tryAgain: string; cantOpen: string; signInAgain: string; signIn: string; cancel: string;
    /** `{file}` stands for its name. */
    fileReady: string; save: string; notSaved: string; fileNotSaved: string; ok: string;
    close: WindowQuestion; reload: WindowQuestion; quit: WindowQuestion; signOut: WindowQuestion;
  };
}

/** Libraries from the web in windows of this app. Without it they open in the browser. */
export interface LibraryWindowsPlatform {
  /** Opens one, or brings its window to the front. */
  open(opening: LibraryOpening): Promise<void>;
  list(): Promise<WindowLibrary[]>;
  /** Closes the windows of every other account, and deletes what their pages kept here.
   *  Resolves to false if somebody keeps one open to save something in it. */
  only(account: string | null): Promise<boolean>;
  onChange(told: (all: WindowLibrary[]) => void): () => void;
  /** The library at this address needs the person to sign in to the app. */
  onSignIn(told: (address: string) => void): () => void;
}

export interface SidecarState {
  state: 'dead' | 'respawning' | 'running';
  attempts: number;
  lastExitCode: number | null;
  lastStderrTail: string[];
  /** The port another program holds, when that is why the service couldn't start. */
  portTaken?: number | null;
  socketReady: boolean;
}

/** Desktop-only local-service health and repair capability. */
export interface SidecarPlatform {
  state: SidecarState | null;
  degraded: boolean;
  restart(): Promise<unknown>;
}

/**
 * Capabilities the host platform provides to the UI. The Tauri desktop app
 * supplies `serverControls` (inspect/publish the local server), `bookFolder`
 * (native folder export/import), `forwarding` (keychain for *.book.pub),
 * `tabs` (in-window tabs), `windowControls` (frameless min/max/close on
 * Windows/Linux), `account` (deep-link sign-in), and `updates` (self-update
 * check); the web shell leaves these undefined and the UI falls back to browser
 * behaviour (and hides desktop-only surfaces like the updates section).
 */
export interface PlatformCapabilities {
  serverControls?: ServerControls;
  bookFolder?: BookFolderPlatform;
  forwarding?: ForwardingPlatform;
  tabs?: TabsPlatform;
  windowControls?: WindowControls;
  account?: AccountPlatform;
  /** Inbound `openbook://page/<id>` deep-link delivery. Desktop only; its
   *  presence is the capability flag "Copy internal link" keys off. */
  deepLink?: DeepLinkPlatform;
  /** Self-update checking. Desktop only; its presence is the "updates
   *  supported" capability flag the UI keys the updates section off. */
  updates?: UpdatesPlatform;
  libraryWindows?: LibraryWindowsPlatform;
  /** Keep the computer from going to sleep by itself while it is plugged in, asked for again
   *  every minute, or let it sleep again. macOS app only; its presence shows the option. */
  keepAwake?: (on: boolean) => Promise<void>;
  /**
   * Makes the library of this computer belong to whom `identity` is made out to. A new owner,
   * also the first one, needs a person's yes: the app asks for it in a dialog of the system,
   * in `language`. So only what a person pressed may call this, and nothing that starts by
   * itself. Rejects with an {@link OwnFault}. Set where the app runs that library's server,
   * which then takes a new owner in no other way.
   */
  ownLibrary?: (identity: string, language: string) => Promise<'done' | 'already' | 'no'>;
  /** Managed desktop sidecar state. Unset in web/remote-library shells. */
  sidecar?: SidecarPlatform;
  /**
   * Declared by hosts whose library lives only in this browser profile — the
   * standalone web app's embedded PGlite store (P0-4 sharing audit). Nothing
   * outside this browser can reach that library and the build has no publish
   * affordance, so the sharing surfaces (Share dialog, the Sharing tab and its
   * People roster) stay functional but say honestly that these settings can't
   * reach anyone until a library is published from the desktop app. Leave
   * unset on desktop, on forwarded `<prefix>.book.cloud` sites and on
   * remote-server connections — those all reach a real shared instance.
   */
  browserLocalLibrary?: boolean;
  /**
   * The host of a forwarded `<prefix>.book.cloud` site, when the app is being
   * served *through* the tunnel (the edge tagged the app-shell request with the
   * site prefix). Such a viewer talks to the owner's instance same-origin, so
   * there is no server-URL override to name the connection after — the library
   * switcher would otherwise fall back to the generic local default ("My
   * Library"). The switcher shows this host instead, so a viewer sees which
   * site they're on. Unset on the canonical app, on desktop, and on
   * override-configured remote connections (those already name themselves after
   * the configured host).
   */
  forwardedHost?: string;
  /**
   * Declared by the sidecar-served LAN web UI (STAB-7): the desktop's local
   * server is serving the full web app at its own origin, so every viewer is a
   * network guest reading the host's shared library over plain-LAN HTTP — not
   * the owner on their own device. Account sign-in is unsupported here (a
   * plain-HTTP IP origin is an insecure context that breaks the identity-JWS
   * flow), so the UI hides the sign-in/sign-up chrome (the publish upsell and
   * the account footer) and swaps the host-centric "This device" library label
   * for a context-neutral one (STAB-9). Unset on the desktop app, the canonical
   * web app, forwarded `<prefix>.book.cloud` sites, and remote-server
   * connections — those are the owner's own context or reach a real, signed
   * instance where sign-in works.
   */
  servedSameOrigin?: boolean;
}

const PlatformCapabilitiesContext = createContext<PlatformCapabilities>({});

export const usePlatformCapabilities = (): PlatformCapabilities => useContext(PlatformCapabilitiesContext);

export const PlatformCapabilitiesProvider: React.FC<PropsWithChildren<{value?: PlatformCapabilities}>> = ({
  value = {},
  children,
}) => <PlatformCapabilitiesContext.Provider value={value}>{children}</PlatformCapabilitiesContext.Provider>;
