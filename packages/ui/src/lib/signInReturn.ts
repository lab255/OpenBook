/**
 * What the web sign-in's return page (`/account/callback`) shares with the app:
 * the place to go back to after a same-tab sign-in, and the app's answer to a
 * token that a sign-in window handed over.
 */

/** The window `signIn` opens. Its name tells the return page that the app is still
 *  open elsewhere, also when the browser has cut the link to the opener. */
export const SIGN_IN_WINDOW = 'openbook-signin';

const RETURN_KEY = 'openbook.account.return';

/**
 * A full address inside this app, or its start page. Always returns an absolute
 * URL with this origin, so what the browser opens is what was checked here.
 */
export function safeReturnUrl(place: unknown, origin: string): string {
  const home = `${origin}/`;
  if (typeof place !== 'string' || !place.startsWith('/')) return home;
  try {
    const url = new URL(place, origin);
    if (url.origin !== origin || /^\/(?:api|account)(?:\/|$)/.test(url.pathname)) return home;
    return `${origin}${url.pathname}${url.search}${url.hash}`;
  } catch {
    return home;
  }
}

/** Remember where the person is, just before this tab leaves for the sign-in. */
export function rememberReturnPlace(): void {
  try {
    const {pathname, search, hash} = window.location;
    sessionStorage.setItem(RETURN_KEY, `${pathname}${search}${hash}`);
  } catch {
    /* without storage, the return page opens the start page */
  }
}

function rememberedPlace(): string | null {
  try {
    return sessionStorage.getItem(RETURN_KEY);
  } catch {
    return null;
  }
}

/** Where to go back to. Kept by this app in this tab, never read from the address. */
export function returnUrl(): string {
  return safeReturnUrl(rememberedPlace(), window.location.origin);
}

/**
 * Whether this page is the window `signIn` opened, with the app open elsewhere. A tab
 * that left for the sign-in itself has a remembered place, and that counts first:
 * such a tab can have an opener or a name of its own.
 */
export function isSeparateWindow(): boolean {
  if (rememberedPlace() !== null) return false;
  return window.name === SIGN_IN_WINDOW || (!!window.opener && window.opener !== window);
}

export function forgetReturnPlace(): void {
  try {
    sessionStorage.removeItem(RETURN_KEY);
  } catch {
    /* nothing was stored */
  }
}

/** The app's answer to the sign-in window that sent a token for `state`. */
export interface SignInResultMessage {
  type: 'openbook-account-result';
  state: string;
  ok: boolean;
  /** Whom the app signed in, for the window to show. */
  name: string | null;
}

/** The sign-in window's word that the sign-in for `state` ended without a token. */
export interface SignInEndedMessage {
  type: 'openbook-account-ended';
  state: string;
}

export function isSignInResult(data: unknown, state: string): data is SignInResultMessage {
  const m = data as Partial<SignInResultMessage> | null;
  return !!state && m?.type === 'openbook-account-result' && m.state === state && typeof m.ok === 'boolean';
}
