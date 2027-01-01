import {useEffect, useRef} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {API, CLIENT_HEADER, decodeIdentity} from '@book.dev/sdk';
import {useAccount} from '@book.dev/ui';
import {tauriFetch} from './ipc';

/** Who the library was last told about, and that it still has to hear that they signed out. */
const TOLD_KEY = 'openbook.devicesOwner';
const LEFT_KEY = 'openbook.devicesOwner.left';
const SOON_MS = 5_000;
const LATER_MS = 60_000;

/** Tells this computer's library, over the app's own connection, whether its owner is signed in
 *  here. `nothing`: it lets no computers in, and so has nothing to be told. */
async function say(devicesOwner: string | null, identity?: string): Promise<'heard' | 'refused' | 'nothing'> {
  const headers: Record<string, string> = {'Content-Type': 'application/json', [CLIENT_HEADER]: '1'};
  if (identity) headers['X-OpenBook-Identity'] = identity;
  const {ok, status} = await tauriFetch(API.instance, {method: 'PUT', headers, body: JSON.stringify({devicesOwner})});
  // The door heeds it at once, rather than at its next look.
  if (ok) await invoke('direct_look').catch(() => undefined);
  if (status >= 500) throw new Error(`the library answered ${status}`);
  return ok ? 'heard' : status === 400 || status === 404 ? 'nothing' : 'refused';
}

/**
 * The library answers other computers only while its owner is signed in here, and only the app
 * knows that. One thing is said after the other, and signing out goes first: it is kept until
 * the library has heard it, also over a restart of the app.
 */
export function keepDevicesOwner(identity: () => Promise<string | null>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = Promise.resolve();
  let stopped = false;
  let signedIn = false;
  let telling: string | null = null;

  const turn = async (): Promise<void> => {
    clearTimeout(timer);
    let again = 0;
    try {
      while (!stopped) {
        if (localStorage.getItem(LEFT_KEY)) {
          again = SOON_MS;
          if ((await say(null)) === 'refused') break;
          localStorage.removeItem(LEFT_KEY);
          localStorage.removeItem(TOLD_KEY);
        }
        again = signedIn ? LATER_MS : 0; // they may become the owner, or their service answer
        const made = signedIn ? await identity() : null;
        if (localStorage.getItem(LEFT_KEY)) continue; // signed out in the meantime
        const claims = made && decodeIdentity(made)?.claims;
        if (!made || !claims || stopped) break;
        const subject = `${claims.iss}#${claims.sub}`;
        telling = subject; // it counts as told from here on, also if the answer never comes
        const before = localStorage.getItem(TOLD_KEY);
        if (!before) localStorage.setItem(TOLD_KEY, subject);
        const answer = await say(subject, made);
        if (answer === 'heard') localStorage.setItem(TOLD_KEY, subject);
        else if (!before && !localStorage.getItem(LEFT_KEY)) localStorage.removeItem(TOLD_KEY);
        if (answer !== 'refused') again = 0;
        if (!localStorage.getItem(LEFT_KEY)) break;
      }
    } catch {
      again ||= SOON_MS; // the library can't be reached
    }
    telling = null;
    if (again && !stopped) timer = setTimeout(next, again);
  };
  const next = (): void => void (last = last.then(turn));

  return {
    /** An account is in use, or none is. */
    inUse(one: boolean): void {
      signedIn = one;
      next();
    },
    /** An account was signed out here. Without knowing that it is somebody else's, it counts as the owner's. */
    left(subject: string | null): void {
      const told = localStorage.getItem(TOLD_KEY);
      if (!told || (subject && subject !== told && subject !== telling)) return;
      localStorage.setItem(LEFT_KEY, '1');
      next();
    },
    stop(): void {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

export function DevicesOwner() {
  const {accounts, activeAccountId, identityHere, onLeave} = useAccount();
  const now = useRef({accounts, identityHere});
  now.current = {accounts, identityHere};
  const keeper = useRef<ReturnType<typeof keepDevicesOwner> | null>(null);
  useEffect(() => {
    const mine = keepDevicesOwner(() => now.current.identityHere.ask());
    keeper.current = mine;
    return () => mine.stop();
  }, []);
  useEffect(() => onLeave?.((id) => keeper.current?.left(now.current.accounts.find((one) => one.id === id)?.subject ?? null)), [onLeave]);
  const active = accounts.find((one) => one.id === activeAccountId);
  const usable = active && !active.needsSignIn ? active.id : null;
  useEffect(() => keeper.current?.inUse(usable !== null), [usable]);
  return null;
}
