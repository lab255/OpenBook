/** Who is using the app, seen through sign-in hiccups. A token that is cleared and comes
 *  back is the same person, away for a moment; only AccountProvider knows a real sign-out. */
import {decodeIdentity, getIdentityCredential, onIdentityChange} from '@book.dev/sdk';

/** The identity the data client presents right now, as `issuer#subject`. */
export const present = (): string | null => {
  const claims = decodeIdentity(getIdentityCredential().jws ?? '')?.claims;
  return claims ? `${claims.iss}#${claims.sub}` : null;
};

let known: string | null = null;
let tracking = false;
/** Off once the account service says it issues no identities: signing in won't bring one. */
let expected = true;
const listeners = new Set<(changed: boolean) => void>();
const notify = (changed: boolean) => [...listeners].forEach((listener) => listener(changed));

/** AccountProvider starts this with the app. Not on import: exported documents share that
 *  file, and have no use for this one. */
export function trackPerson(): void {
  if (tracking) return;
  tracking = true;
  known = present();
  onIdentityChange(() => {
    const now = present();
    if (now) expected = true;
    const changed = known !== null && now !== null && now !== known;
    known = now ?? known;
    notify(changed);
  });
}

/** Signed in a moment ago, and expected back. Someone who never signed in is not away. */
export function isAway(): boolean {
  trackPerson();
  return known !== null && expected && present() === null;
}

/** Nobody has signed in since the app opened, or since the last sign-out. */
export function isSignedOut(): boolean {
  trackPerson();
  return known === null;
}

/** Who used the app last. Still known while they are away, and null after a sign-out. */
export function lastPerson(): string | null {
  trackPerson();
  return known;
}

/** Sign-ins that are on their way, and whether the app is only just opening with one. */
let arrivals = 0;
let opening = false;
const arrivalListeners = new Set<() => void>();
const arrived = () => [...arrivalListeners].forEach((listener) => listener());

/** The app opens with an account. Whatever is asked before that one is ready is asked too
 *  early, so AccountProvider says this before anything below it asks. */
export function opensSignedIn(): void {
  opening = true;
}

/** A sign-in is being made ready. Call what this returns once it is, or won't be. */
export function signInStarts(): () => void {
  arrivals++;
  opening = false;
  arrived();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    arrivals--;
    arrived();
  };
}

/** Somebody is signing in, and the server doesn't know them yet. */
export const isSigningIn = (): boolean => (opening || arrivals > 0) && present() === null;

/** Hears when a sign-in is on its way, and when it is ready or won't be. */
export function onArrival(listener: () => void): () => void {
  arrivalListeners.add(listener);
  return () => { arrivalListeners.delete(listener); };
}

/** The account service issues no identities. The person is the same, but carries on as a guest. */
export function identityUnavailable(): void {
  trackPerson();
  expected = false;
  notify(false);
}

/** A deliberate sign-out or account switch. */
export function personLeft(): void {
  if (known === null) return;
  known = present();
  notify(true);
}

/** `changed` means what was typed belongs to someone else now. Otherwise the same person
 *  went away, came back or got a new token. */
export function watchPerson(listener: (changed: boolean) => void): () => void {
  trackPerson();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Allow live requests to send cancellation before the account drops its
// credential. Other observers still see the new identity via watchPerson.
const leaving = new Set<() => void>();
export function beforeSignOut(stop: () => void): () => void {
  leaving.add(stop);
  return () => { leaving.delete(stop); };
}
export function signingOut(): void {
  for (const stop of leaving) stop();
}
