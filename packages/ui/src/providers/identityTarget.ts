import {directLibrary, getForwardingAudience} from '@book.dev/sdk';
import {isThisComputersLibrary} from '@/lib/networkAudience';

/** Web addresses. People sign in to a library there on the address itself. */
const ON_THE_WEB = /\.book\.(?:cloud|pub)\.?$/i;

const parse = (server: string): URL | null => {
  try {
    return new URL(server);
  } catch {
    return null;
  }
};

/** Whether that is the library on this computer, whose web address can be on. */
export const keepsThisLibrary = (server: string | null): boolean => isThisComputersLibrary({connectionBaseUrl: server ?? ''});

/** Whom an identity for the library on `server` is made out to: that server, and nobody
 *  else. This computer's web address is only ever a name of this computer's library.
 *  Undefined where the server has no name. */
export function audienceOf(server: string | null): string | undefined {
  return (keepsThisLibrary(server) ? getForwardingAudience() : null) ?? ((server && parse(server)?.host) || undefined);
}

/** Whether the library on `server` is sent an identity at all. */
export function takesIdentity(server: string | null): boolean {
  if (keepsThisLibrary(server)) return true;
  if (directLibrary(server)) return false;
  const url = server && parse(server);
  return !url || (!ON_THE_WEB.test(url.hostname) && url.host !== getForwardingAudience());
}

/** Whether `server` is the one this page came from. */
export const servesThisPage = (server: string | null): boolean => !server || parse(server)?.origin === window.location.origin;
