import {useEffect, useRef, useState} from 'react';
import {useOpenLibraryWindow} from '@/lib/libraryWindows';
import {useLibraryLabel} from '@/lib/libraryName';
import {useLibrary, useOptionalAccount, usePlatformCapabilities} from '@/providers';

/** A sign-in that was given up has no sign of its own; one that worked says so within seconds. */
const GIVEN_UP_MS = 20_000;

/**
 * The app's part for windows with a library from the web, in its main window only: opens the
 * ones again that were open when the app closed, signs in when one of them needs it, and
 * keeps none of an account that isn't in use any more.
 */
export function LibraryWindows() {
  const platform = usePlatformCapabilities().libraryWindows;
  const account = useOptionalAccount();
  const {libraries} = useLibrary();
  const labelOf = useLibraryLabel();
  const open = useOpenLibraryWindow();
  const active = account?.activeAccountId ?? null;
  const inUse = account?.accounts?.find((one) => one.id === active);
  const nameAt = (address: string): string => {
    const known = libraries.find((library) => library.serverUrl?.replace(/\/+$/, '') === address);
    return known ? labelOf(known) : new URL(address).host;
  };

  const now = useRef({open, nameAt, inUse, signIn: account?.signIn});
  now.current = {open, nameAt, inUse, signIn: account?.signIn};

  const started = useRef(false);
  useEffect(() => {
    if (!platform) return;
    void platform.only(active).then(async () => {
      if (started.current) return;
      started.current = true;
      if (!now.current.inUse || now.current.inUse.needsSignIn) return;
      for (const {address, name, again} of await platform.list()) {
        if (again) await now.current.open?.(address, name, true);
      }
    }).catch(() => undefined); // the menu opens them as well
  }, [platform, active]);

  // A window asks for the app's usual sign-in, and opens after it.
  const [wanted, setWanted] = useState<{address: string; before: object | null} | null>(null);
  const signedIn = account?.signedIn ?? null;
  const last = useRef(signedIn);
  last.current = signedIn;
  useEffect(() => platform?.onSignIn((address) => {
    setWanted({address, before: last.current});
    now.current.signIn?.();
  }), [platform]);
  const pending = account?.signInPending ?? false;
  const ready = inUse !== undefined && !inUse.needsSignIn;
  useEffect(() => {
    if (!wanted || pending) return;
    if (signedIn !== wanted.before && ready) {
      setWanted(null);
      void now.current.open?.(wanted.address, now.current.nameAt(wanted.address)).catch(() => undefined);
      return;
    }
    const timer = setTimeout(() => setWanted(null), GIVEN_UP_MS);
    return () => clearTimeout(timer);
  }, [wanted, pending, signedIn, ready]);
  return null;
}
