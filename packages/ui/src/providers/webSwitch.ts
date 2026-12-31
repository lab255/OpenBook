import {API, CLIENT_HEADER, type FetchLike, type InstanceInfo, type SiteVisibility} from '@book.dev/sdk';
import {answerWithin} from '@/lib/answerWithin';

/**
 * What the windows of the app share about the web address, and the library's own switches
 * for it (`webAddressOff` and `webAddressSignIn`, see the server's webAddress.ts).
 */

/** Set anew each time the address is turned off. A connection that began before that has
 *  ended, in whichever window it is. */
export const STOPPED_KEY = 'openbook.forwarding.stopped';
/** The account that was signed out here while its library was on the web. The address stays
 *  on, but off the web until that account has signed in anew. */
export const SIGNED_OUT_KEY = 'openbook.forwarding.signedOut';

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

export const readSignedOut = (): string | null => stored(SIGNED_OUT_KEY);
export const writeSignedOut = (id: string | null): void => store(SIGNED_OUT_KEY, id);

/** How long the library may take. The next change of the switch waits for this one, and so
 *  does a new sign-in's address. Whoever asked tries again. */
const SWITCH_LIMIT_MS = 10_000;

/** Whether an address with this audience lets nobody through who isn't signed in. */
export const asksToSignIn = (audience: SiteVisibility): boolean => audience !== 'public' && audience !== 'published';

type Switches = Pick<InstanceInfo, 'webAddressOff' | 'webAddressSignIn'>;

export interface LibrarySwitch {
  turnOff(): Promise<void>;
  turnOn(): Promise<void>;
  /** Whether everyone signs in at the web address, as the library itself has it. */
  readSignIn(): Promise<boolean>;
  /** Changes that, and says what the library has afterwards. */
  setSignIn(on: boolean): Promise<boolean>;
}

/** The library's switches, asked over the app's own way to it, so it needs no network and
 *  no account. `identity` is the one there is for this library, if any. */
export function librarySwitch(identity: () => string | null, localFetch: FetchLike = (input, init) => fetch(input, init)): LibrarySwitch {
  const ask = (init?: {method: string; body: string}) => answerWithin(SWITCH_LIMIT_MS, async (signal): Promise<Switches> => {
    const jws = identity();
    const res = await localFetch(API.instance, {
      ...init,
      signal,
      headers: {'content-type': 'application/json', [CLIENT_HEADER]: '1', ...(jws ? {'X-OpenBook-Identity': jws} : {})},
    });
    if (!res.ok) throw Object.assign(new Error(`${API.instance} → ${res.status}`), {status: res.status});
    return await res.json() as Switches;
  });
  const set = (change: Switches) => ask({method: 'PUT', body: JSON.stringify(change)});
  // One after the other, so that the last one asked for is the one that holds.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const done = last.then(work, work);
    last = done.catch(() => undefined);
    return done;
  };
  // Only what a library says when it is asked counts: an older one takes the change, and does nothing.
  const readSignIn = async () => (await ask()).webAddressSignIn === true;
  return {
    turnOff: () => inTurn(async () => { await set({webAddressOff: true}); }),
    turnOn: () => inTurn(async () => { if ((await ask()).webAddressOff) await set({webAddressOff: false}); }),
    readSignIn: () => inTurn(readSignIn),
    setSignIn: (webAddressSignIn) => inTurn(async () => {
      await set({webAddressSignIn});
      return readSignIn();
    }),
  };
}
