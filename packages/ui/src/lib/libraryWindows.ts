import {useCallback, useEffect, useState} from 'react';
import {isMixedContentBlocked} from '@book.dev/sdk';
import {opensInBrowser} from '@/lib/libraryAddress';
import {useOptionalAccount, usePlatformCapabilities, useTranslation, type WindowLibrary} from '@/providers';

/** As in the host: `ACCOUNTS` in src-tauri/src/names.rs. */
const LINKS_FROM = 'https://account.book.pub';

/** Without a canvas there is no telling, and the window takes the colour when its page is there. */
const PLAIN = {light: [240, 241, 243], dark: [32, 32, 34]} as const;

/** The colour at the top left of this window, where the sidebar is. */
function sidebarColour(dark: boolean): [number, number, number] {
  try {
    const paint = document.createElement('canvas').getContext('2d', {willReadFrequently: true})!;
    for (let at = document.elementFromPoint(6, 6); at; at = at.parentElement) {
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = getComputedStyle(at).backgroundColor;
      paint.fillRect(0, 0, 1, 1);
      const [red, green, blue, seen] = paint.getImageData(0, 0, 1, 1).data;
      if (seen === 255) return [red, green, blue];
    }
  } catch { /* not in every test */ }
  return [...(dark ? PLAIN.dark : PLAIN.light)];
}

/** Whether this library opens in a window of its own here. */
export const hasOwnWindow = (url: string | null): url is string =>
  url !== null && opensInBrowser(url) && !isMixedContentBlocked(url) && url.startsWith('https://');

/**
 * Opens a library from the web in a window of this app, with the sign-in of the account in use.
 * Null where the app has no such windows; then it opens in the browser.
 */
export function useOpenLibraryWindow(): ((address: string, name: string, behind?: boolean) => Promise<void>) | null {
  const platform = usePlatformCapabilities().libraryWindows;
  const account = useOptionalAccount();
  const {t} = useTranslation();
  const active = account?.accounts?.find((one) => one.id === account.activeAccountId);
  // The app asks one account service for links, so it uses no sign-in of another one.
  const signedInAs = active && !active.needsSignIn && !active.identityOnly && active.accountUrl === LINKS_FROM ? active.id : null;
  const open = useCallback(async (address: string, name: string, behind = false) => {
    const words = {name};
    const question = (title: 'closeTitle' | 'reloadTitle' | 'quitTitle' | 'signOutTitle', body: 'closeBody' | 'quitBody', leave: 'close' | 'reload' | 'quit' | 'signOut') =>
      ({title: t(`libraryWindow.${title}`, words), body: t(`libraryWindow.${body}`, words), leave: t(`libraryWindow.${leave}`)});
    const dark = document.documentElement.classList.contains('dark');
    await platform!.open({
      address, name, behind, account: signedInAs,
      look: {dark, sidebar: sidebarColour(dark), mode: localStorage.getItem('theme'), appearance: localStorage.getItem('openbook.appearance')},
      words: {
        opening: t('libraryWindow.opening', words),
        cantReach: t('libraryWindow.cantReach', words),
        tryAgain: t('libraryWindow.tryAgain'),
        cantOpen: t('libraryWindow.cantOpen', words),
        signInAgain: t('libraryWindow.signInAgain', words),
        signIn: t('libraryWindow.signIn'),
        // The window puts in the name of the file.
        fileReady: t('libraryWindow.fileReady', {name: '{file}'}),
        save: t('libraryWindow.save'),
        notSaved: t('libraryWindow.notSaved', {name: '{file}'}),
        fileNotSaved: t('libraryWindow.fileNotSaved'),
        ok: t('libraryWindow.ok'),
        cancel: t('common.cancel'),
        close: question('closeTitle', 'closeBody', 'close'),
        reload: question('reloadTitle', 'closeBody', 'reload'),
        quit: question('quitTitle', 'quitBody', 'quit'),
        signOut: question('signOutTitle', 'quitBody', 'signOut'),
      },
    });
  }, [platform, signedInAs, t]);
  return platform ? open : null;
}

/** The libraries that have a window now. */
export function useWindowLibraries(): WindowLibrary[] {
  const platform = usePlatformCapabilities().libraryWindows;
  const [all, setAll] = useState<WindowLibrary[]>([]);
  useEffect(() => {
    if (!platform) return;
    let heard = false; // What changes is newer than the answer.
    const stop = platform.onChange((next) => { heard = true; setAll(next); });
    void platform.list().then((now) => { if (!heard) setAll(now); }, () => undefined);
    return () => { heard = true; stop(); };
  }, [platform]);
  return all;
}
