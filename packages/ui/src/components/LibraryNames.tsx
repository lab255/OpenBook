import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {getForwardingAudience, type InstanceInfo} from '@book.dev/sdk';
import {useOptionalData} from '@/data/DataProvider';
import {forgetHereName, setHereName, shownName, useHeardHereName, useHereName} from '@/lib/libraryName';
import {isSite, siteAt} from '@/lib/ownSite';
import {useLastPerson} from '@/lib/person';
import {useRemovedLibraries} from '@/lib/removedLibraries';
import {useLibrary, useOptionalAccount, usePlatformCapabilities} from '@/providers';
import {useForwarding} from '@/providers/ForwardingProvider';
import type {Library} from '@/providers/LibraryProvider';

/** Puts down what the open library calls itself. One that says nothing doesn't know names, or
 *  not who asks: the entry of another computer's keeps the name it had. */
function useHearName(): (info: Pick<InstanceInfo, 'name' | 'localOwner'>) => void {
  const {library: {serverUrl}, noteOwnName} = useLibrary();
  return useCallback((info) => {
    if (serverUrl === null) setHereName(info.name === undefined ? undefined : shownName(info.name), info.localOwner === true);
    else if (info.name !== undefined) noteOwnName(serverUrl, shownName(info.name));
  }, [serverUrl, noteOwnName]);
}

export interface Naming {
  save: (name: string) => Promise<void>;
}

/** How its owner names the open library, or null for everybody else. Undefined until it is
 *  known who asks. */
export function useNaming(): Naming | null | undefined {
  const data = useOptionalData();
  const person = useLastPerson();
  const {library, updateLibrary} = useLibrary();
  const hear = useHearName();
  const [asked, setAsked] = useState<{mayName: boolean; localOwner?: boolean} | null>(null);
  useEffect(() => {
    let gone = false;
    setAsked(null);
    void data?.getInstanceInfo().then((info) => {
      if (!gone) setAsked({mayName: info.youRole === 'owner' && info.name !== undefined, localOwner: info.localOwner});
    }, () => undefined);
    return () => { gone = true; };
  }, [data, person]);
  const {id, serverUrl} = library;
  return useMemo(() => (!asked || !data ? undefined : !asked.mayName ? null : {
    save: async (name) => {
      const config = await data.setInstancePolicy({name: name || null});
      // The entry's own name would hide it.
      if (serverUrl !== null) updateLibrary(id, {name: new URL(serverUrl).host});
      hear({name: config.name ?? null, localOwner: asked.localOwner});
    },
  }), [asked, data, id, serverUrl, updateLibrary, hear]);
}

/** The libraries to show: the one that opens without an address isn't listed a second time
 *  with its web address. */
export function useListedLibraries(): Library[] {
  const {libraries, library} = useLibrary();
  const {forwardedHost} = usePlatformCapabilities();
  const {host} = useForwarding();
  return useMemo(() => {
    const here = [host, getForwardingAudience(), forwardedHost].flatMap((one) => (one ? [siteAt(one)] : []));
    return libraries.filter((lib) => lib.id === library.id || !here.some((site) => isSite(lib, site)));
  }, [libraries, library.id, host, forwardedHost]);
}

/** Keeps the names of libraries right, and the person's own ones with a web address on their list. */
export default function LibraryNames(): null {
  useRemovedLibraries();
  const data = useOptionalData();
  const person = useLastPerson();
  const hear = useHearName();
  const askedAs = useRef(person);
  useEffect(() => {
    let gone = false;
    if (!person || askedAs.current !== person) forgetHereName();
    askedAs.current = person;
    void data?.getInstanceInfo().then((info) => { if (!gone) hear(info); }, () => undefined);
    return () => { gone = true; };
  }, [data, person, hear]);

  // This computer's library has a web address: the person's other devices list it by that, and
  // get its name from here.
  const {libraries, noteOwnName} = useLibrary();
  const {host, publishedHost} = useForwarding();
  const name = useHereName();
  const heard = useHeardHereName();
  useEffect(() => {
    if (name === null && !heard) return; // it may have one
    const entry = host && libraries.find((lib) => isSite(lib, siteAt(host)));
    if (entry && entry.serverUrl && name !== (entry.ownName ?? null)) noteOwnName(entry.serverUrl, name);
  }, [host, libraries, name, heard, noteOwnName]);

  // An address that is new here is new to the list.
  const account = useOptionalAccount();
  const syncNow = useRef(account?.syncNow);
  syncNow.current = account?.syncNow;
  const ready = account?.status === 'connected' && !!account.token;
  const asked = useRef<string | null>(null);
  const noted = !!publishedHost && libraries.some((lib) => isSite(lib, siteAt(publishedHost)) || lib.ownAddresses?.includes(siteAt(publishedHost).prefix));
  useEffect(() => {
    if (!ready || !publishedHost || noted || asked.current === publishedHost) return;
    asked.current = publishedHost;
    syncNow.current?.();
  }, [ready, publishedHost, noted]);
  return null;
}
