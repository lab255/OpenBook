import {isSameServer} from '@book.dev/sdk';
import {useOptionalData} from '@/data/DataProvider';
import {useNetworkViewOnly} from '@/lib/networkView';
import {useOptionalAccount} from '@/providers';
import type {Visit} from '@/providers/AccountProvider';

/** The person is only a visitor in the library on screen, and can change that. Never one of
 *  another library: in the web app the accounts stay while the library changes. */
export function useVisitHere(): Visit | null {
  const visit = useOptionalAccount()?.visit ?? null;
  const client = useOptionalData();
  return visit && isSameServer(visit.server, client?.connectionBaseUrl ?? null) ? visit : null;
}

/** The same as yes or no. No where the library takes no sign-in at all. */
export function useVisits(): boolean {
  const viewOnly = useNetworkViewOnly();
  return useVisitHere() !== null && !viewOnly;
}
