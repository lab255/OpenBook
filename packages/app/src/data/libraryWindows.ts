import {invoke} from '@tauri-apps/api/core';
import {getCurrentWindow} from '@tauri-apps/api/window';
import type {LibraryWindowsPlatform, WindowLibrary} from '@book.dev/ui';

/** What the host tells this window, until the returned function is called. */
function hear<T>(event: string, told: (what: T) => void): () => void {
  const stop = getCurrentWindow().listen<T>(event, ({payload}) => told(payload));
  return () => void stop.then((end) => end()).catch(() => undefined);
}

/** Libraries from the web in windows of their own (src-tauri/src/library_window). */
export const libraryWindows: LibraryWindowsPlatform = {
  open: (opening) => invoke('library_window_open', {opening}),
  list: () => invoke<WindowLibrary[]>('library_windows'),
  only: (account) => invoke<boolean>('library_windows_only', {account}),
  onChange: (told) => hear('library-windows', told),
  onSignIn: (told) => hear('library-window-sign-in', told),
};
