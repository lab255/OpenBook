import {invoke} from '@tauri-apps/api/core';
import type {ServerInfo} from '@book.dev/sdk';
import type {PlatformCapabilities} from '@book.dev/ui';

/** The app's own question before the library gets a new owner (ownership.rs). Only where the
 *  app runs the library's server: one that somebody started by hand doesn't know it. */
export async function ownLibraryHere(): Promise<PlatformCapabilities['ownLibrary']> {
  const {managed} = await invoke<Pick<ServerInfo, 'managed'>>('server_info').catch(() => ({managed: !import.meta.env.DEV}));
  return managed ? (identity, language) => invoke('library_own', {identity, language}) : undefined;
}
