import {API, isMixedContentBlocked} from '@book.dev/sdk';
import {takesIdentity} from '@/providers/identityTarget';

/** How long a library has to answer before it counts as not there. */
const ANSWER_LIMIT_MS = 5000;

/** Whether the library at `url` opens in the browser: people sign in to a web address on
 *  the address itself, and an app on an https page can't load an http one. */
export const opensInBrowser = (url: string): boolean => isMixedContentBlocked(url) || !takesIdentity(url);

/**
 * Whether a library answers at `url`. Anybody can type any address, so this tells the
 * other side nothing about who asks, and doesn't go where it sends us.
 */
export async function libraryAnswers(url: string, signal: AbortSignal): Promise<boolean> {
  const limit = new AbortController();
  const stop = (): void => limit.abort();
  const timer = setTimeout(stop, ANSWER_LIMIT_MS);
  signal.addEventListener('abort', stop);
  try {
    const res = await fetch(`${url.replace(/\/+$/, '')}${API.health}`, {
      signal: limit.signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
    });
    return res.ok && (await res.text()).trim() === 'ok';
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}
