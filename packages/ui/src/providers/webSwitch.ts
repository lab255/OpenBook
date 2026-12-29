import {API, CLIENT_HEADER, getIdentityCredential, type FetchLike} from '@book.dev/sdk';

/**
 * What the windows of the app share about the web address, and the library's own switch
 * for it (`webAddressOff`, see the server's webAddress.ts).
 */

/** Set anew each time the address is turned off. A connection that began before that has
 *  ended, in whichever window it is. */
export const STOPPED_KEY = 'openbook.forwarding.stopped';
/** The account that was signed out while its library was on the web. */
const SIGNED_OUT_KEY = 'openbook.forwarding.signedOut';

export interface SignedOutAccount {
  id: string;
  /** Null when the account gave no address, or was removed. */
  email: string | null;
}

const stored = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const store = (key: string, value: string | null): void => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* this window still knows */
  }
};

export const readStopped = (): string | null => stored(STOPPED_KEY);
export const markStopped = (): void => store(STOPPED_KEY, `${Date.now()}-${Math.random()}`);

export function readSignedOut(): SignedOutAccount | null {
  try {
    const value = JSON.parse(stored(SIGNED_OUT_KEY) ?? 'null') as Partial<SignedOutAccount> | null;
    return typeof value?.id === 'string' ? {id: value.id, email: typeof value.email === 'string' ? value.email : null} : null;
  } catch {
    return null;
  }
}
export const writeSignedOut = (account: SignedOutAccount | null): void =>
  store(SIGNED_OUT_KEY, account && JSON.stringify(account));

/** The library's switch, asked over the app's own way to it, so it needs no network and
 *  no account. */
export function librarySwitch(localFetch: FetchLike = (input, init) => fetch(input, init)): {turnOff(): Promise<void>; turnOn(): Promise<void>} {
  const ask = async (init?: {method: string; body: string}): Promise<{webAddressOff?: boolean}> => {
    const {jws} = getIdentityCredential();
    const res = await localFetch(API.instance, {
      ...init,
      headers: {'content-type': 'application/json', [CLIENT_HEADER]: '1', ...(jws ? {'X-OpenBook-Identity': jws} : {})},
    });
    if (!res.ok) throw Object.assign(new Error(`${API.instance} → ${res.status}`), {status: res.status});
    return await res.json() as {webAddressOff?: boolean};
  };
  const set = (webAddressOff: boolean) => ask({method: 'PUT', body: JSON.stringify({webAddressOff})});
  // One after the other, so that the last one asked for is the one that holds.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = (work: () => Promise<unknown>): Promise<void> => {
    const done = last.then(work, work).then(() => undefined);
    last = done.catch(() => undefined);
    return done;
  };
  return {
    turnOff: () => inTurn(() => set(true)),
    turnOn: () => inTurn(async () => { if ((await ask()).webAddressOff) await set(false); }),
  };
}
