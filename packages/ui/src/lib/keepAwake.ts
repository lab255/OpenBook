import {useSyncExternalStore} from 'react';

/**
 * "Keep this Mac awake while plugged in": off unless the person turned it on, for every
 * window of the app on this computer.
 */
export const KEEP_AWAKE_KEY = 'openbook.forwarding.keepAwake';

const here = new Set<() => void>();

export const readKeepAwake = (): boolean => {
  try {
    return localStorage.getItem(KEEP_AWAKE_KEY) === '1';
  } catch {
    return false;
  }
};

export const writeKeepAwake = (on: boolean): void => {
  try {
    if (on) localStorage.setItem(KEEP_AWAKE_KEY, '1');
    else localStorage.removeItem(KEEP_AWAKE_KEY);
  } catch {
    /* it stays as it was, and so does the switch */
  }
  here.forEach((heard) => heard());
};

const subscribe = (heard: () => void): (() => void) => {
  here.add(heard);
  window.addEventListener('storage', heard); // the other windows
  return () => {
    here.delete(heard);
    window.removeEventListener('storage', heard);
  };
};

export const useKeepAwake = (): boolean => useSyncExternalStore(subscribe, readKeepAwake, () => false);
