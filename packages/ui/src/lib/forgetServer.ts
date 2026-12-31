import {getServerUrlOverride, isSameServer, setServerToken} from '@book.dev/sdk';

/** Forgets what is stored here for a server, once no library is there any more. `left` are
 *  the addresses of the libraries that stay. */
export function forgetServer(server: string | null, left: Array<string | null>): void {
  if ([...left, getServerUrlOverride()].some((other) => isSameServer(other, server))) return;
  setServerToken(server, null);
}
