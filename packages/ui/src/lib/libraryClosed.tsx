import React, {createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {decodeIdentity, isForAgentsOnly, onAddressRefusal, refusedIdentity, type IdentityClaims} from '@book.dev/sdk';
import {useOptionalData} from '@/data/DataProvider';
import {HOME_PAGE_ID, TRASH_PAGE_ID} from '@/lib/homePage';
import {isThisComputersLibrary} from '@/lib/networkAudience';
import {useNetworkViewOnly} from '@/lib/networkView';
import {useOptionalAccount} from '@/providers/AccountProvider';
import {useNavigation} from '@/providers/NavigationProvider';

/** Why the open library lets nobody in as they are: its address is only for agents, or it
 *  refuses the sign-in in use, whose claims these are. Null while it doesn't. */
type LibraryRefusal = 'agents' | {claims: IdentityClaims; who: string} | null;

/** Never about this computer's own library: that one takes only sign-ins for its web address
 *  on purpose. */
function useRefusal(): LibraryRefusal {
  const client = useOptionalData();
  const account = useOptionalAccount();
  const viewOnly = useNetworkViewOnly(); // it takes no sign-in at all, and another bar says so
  const refused = useSyncExternalStore(onAddressRefusal, () => client && refusedIdentity(client), () => null);
  const forAgents = useSyncExternalStore(onAddressRefusal, () => client !== null && isForAgentsOnly(client), () => false);
  if (forAgents) return 'agents';
  const claims = refused === null ? null : decodeIdentity(refused)?.claims;
  if (!client || !claims || viewOnly || isThisComputersLibrary(client)) return null;
  // Whoever it was about may have signed out by now, or gone on with another account.
  const who = `${claims.iss}#${claims.sub}`;
  return account?.accounts.some((one) => one.id === account.activeAccountId && one.subject === who) ? {claims, who} : null;
}

/** `covers`: the reason takes the place of the page. A page that was open when the library
 *  closed stays, because it can hold what isn't saved yet, and the reason is above it. */
interface Closed {
  refusal: LibraryRefusal;
  covers: boolean;
  /** What came of accepting the sign-in, wherever the reason is shown. */
  answer: Answer | null;
  setAnswer: (answer: Answer) => void;
}
type Answer = 'refused' | 'failed' | 'stays';
const ClosedContext = createContext<Closed>({refusal: null, covers: false, answer: null, setAnswer: () => undefined});

export function LibraryClosedProvider({children}: React.PropsWithChildren) {
  const refusal = useRefusal();
  const {primaryPageId} = useNavigation();
  const kept = useRef<string | null>(null);
  if (!refusal) kept.current = primaryPageId === HOME_PAGE_ID || primaryPageId === TRASH_PAGE_ID ? null : primaryPageId;
  else if (kept.current !== primaryPageId) kept.current = null;
  const covers = refusal !== null && kept.current === null;
  const who = refusal === 'agents' ? refusal : refusal?.who;
  const aud = refusal === 'agents' ? null : refusal?.claims.aud;
  const [answer, setAnswer] = useState<Answer | null>(null);
  useEffect(() => setAnswer(null), [who, aud]); // it was about another refusal
  const value = useMemo(() => ({refusal, covers, answer, setAnswer}), [who, aud, covers, answer]);
  return <ClosedContext.Provider value={value}>{children}</ClosedContext.Provider>;
}

/** Why nothing opens in the library, if so: an empty list of pages says nothing about it then. */
export const useLibraryClosed = (): Closed => useContext(ClosedContext);

/** Whether nothing can be changed or added in the open library: it isn't offered then. */
export function useNothingToChange(): boolean {
  const {refusal} = useLibraryClosed();
  return useNetworkViewOnly() || refusal !== null;
}
