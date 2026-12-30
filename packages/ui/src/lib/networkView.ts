import {useCallback, useSyncExternalStore} from 'react';
import {isNetworkViewOnly, onNetworkView} from '@book.dev/sdk';
import {useOptionalData} from '@/data/DataProvider';
import type {SettingsTab} from '@/lib/hud';
import {usePlatformCapabilities} from '@/providers';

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

/** They change the library or need its owner. */
const LIBRARY_TABS: readonly SettingsTab[] = ['access', 'ai', 'extensions', 'admin', 'agents'];
/** About the person or this computer: they work in the app, whatever library is open. */
const APP_TABS: readonly SettingsTab[] = ['sharing', 'profile', 'signin'];

/** Whether a settings screen can do anything here, for the open library. */
export function useSettingsTabWorks(): (tab: SettingsTab) => boolean {
  const viewOnly = useNetworkViewOnly();
  const {serverControls, updates} = usePlatformCapabilities();
  const inApp = !!serverControls;
  const canUpdate = !!updates;
  return useCallback(
    (tab) => (tab !== 'updates' || canUpdate) && (!viewOnly || !(LIBRARY_TABS.includes(tab) || (!inApp && APP_TABS.includes(tab)))),
    [viewOnly, inApp, canUpdate],
  );
}
