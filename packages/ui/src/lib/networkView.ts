import {useSyncExternalStore} from 'react';
import {isNetworkViewOnly, onNetworkView} from '@book.dev/sdk';
import {useOptionalData} from '@/data/DataProvider';

/**
 * Whether the open library was reached over the local network, where it can only be viewed.
 * What can't work there is hidden, and NetworkViewBar says why.
 */
export function useNetworkViewOnly(): boolean {
  return useClientViewOnly(useOptionalData());
}

/** The same, for a screen that brings its own connection. */
export function useClientViewOnly(client: object | null): boolean {
  return useSyncExternalStore(onNetworkView, () => client !== null && isNetworkViewOnly(client), () => false);
}
