import {useEffect} from 'react';
import {useForwarding, usePlatformCapabilities} from '@/providers';
import {useKeepAwake} from '@/lib/keepAwake';

/** The host lets the computer sleep again a few minutes after the last request, in case this
 *  page hangs or crashes. */
const ASK_AGAIN_MS = 60_000;

/**
 * Keeps the computer awake while this window has the library on the web, if the person chose
 * that. A connection that dropped counts too: asleep, it could never come back. Turned off,
 * stopped for good or waiting for its account doesn't. While it waits, the old connection can
 * still be trying, so the status alone doesn't say it.
 */
export function KeepAwake() {
  const {keepAwake} = usePlatformCapabilities();
  const {enabled, status, waitsFor} = useForwarding();
  const chosen = useKeepAwake();
  const on = chosen && enabled && !waitsFor && status !== 'idle' && status !== 'offline';
  useEffect(() => {
    if (!on || !keepAwake) return;
    const ask = () => void keepAwake(true).catch(() => undefined); // asked again anyway
    ask();
    const timer = setInterval(ask, ASK_AGAIN_MS);
    return () => {
      clearInterval(timer);
      void keepAwake(false).catch(() => undefined); // the last request runs out by itself
    };
  }, [on, keepAwake]);
  return null;
}
