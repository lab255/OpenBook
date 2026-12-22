import {useInsertionEffect} from 'react';
import appStates from '@/lib/appStates.css?raw';

/** Into <head>, not rendered: see the menu ink sheet in ThemeProvider. */
export function useAppStates(): void {
  useInsertionEffect(() => {
    const sheet = document.createElement('style');
    sheet.textContent = appStates;
    document.head.append(sheet);
    return () => sheet.remove();
  }, []);
}
