/** Who is using the app, seen through sign-in hiccups. A token that is cleared and comes
 *  back is the same person, away for a moment; only AccountProvider knows a real sign-out. */
import {useSyncExternalStore} from 'react';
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
/** Their sign-in isn't used in the open library, because they haven't agreed to that. */
let visiting = false;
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
    if (now) {
      expected = true;
      visiting = false;
    }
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

/** Reacts to who `lastPerson` is. */
export const useLastPerson = (): string | null => useSyncExternalStore(watchPerson, lastPerson, () => null);

/** How long a sign-in counts as on its way. One that takes longer still arrives, but nothing
 *  waits for it any more. */
const ARRIVES_WITHIN_MS = 10_000;

/** Sign-ins that are on their way, and whether the app is only just opening with one. */
let arrivals = 0;
let opening = false;
/** Whether there is an account on this device to sign in with. */
let hasAccount = false;
const arrivalListeners = new Set<() => void>();
const arrived = () => [...arrivalListeners].forEach((listener) => listener());

/** The app opens with an account. Whatever is asked before that one is ready is asked too
 *  early, so AccountProvider says this before anything below it asks. */
export function opensSignedIn(): void {
  opening = hasAccount = true;
}

/** A sign-in is being made ready. Call what this returns once it is, or won't be. */
export function signInStarts(): () => void {
  arrivals++;
  opening = false;
  arrived();
  let done = false;
  const settle = () => {
    if (done) return;
    done = true;
    clearTimeout(late);
    arrivals--;
    arrived();
  };
  const late = setTimeout(settle, ARRIVES_WITHIN_MS);
  return settle;
}

/** Somebody is signing in, and the server doesn't know them yet. */
export const isSigningIn = (): boolean => (opening || arrivals > 0) && present() === null;

/** AccountProvider says so when the first account comes or the last one goes. */
export function accountIsHere(here: boolean): void {
  if (hasAccount === here) return;
  hasAccount = here;
  arrived();
}

/** There is an account, but its sign-in isn't there, or not yet, or the person hasn't agreed to
 *  use it here. */
export const isSignInMissing = (): boolean => hasAccount && (expected || visiting) && present() === null;

/** Waits until nobody is signing in any more, one way or the other. False if that takes longer. */
export function signInSettles(withinMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const settle = (settled: boolean) => {
      clearTimeout(limit);
      stops.forEach((stop) => stop());
      resolve(settled);
    };
    const look = () => { if (!isSigningIn()) settle(true); };
    const limit = setTimeout(() => settle(false), Math.max(0, withinMs));
    const stops = [onArrival(look), watchPerson(look)];
    look();
  });
}

/** Hears when a sign-in is on its way, and when it is ready or won't be. */
export function onArrival(listener: () => void): () => void {
  arrivalListeners.add(listener);
  return () => { arrivalListeners.delete(listener); };
}

/** The account service issues no identities, or the open library gets none. The person is the
 *  same, but carries on as a guest. `untilAgreed`: they can change that here. */
export function identityUnavailable(untilAgreed = false): void {
  trackPerson();
  expected = false;
  visiting = untilAgreed;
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
