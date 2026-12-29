import type {DataClient} from '@book.dev/sdk';
import {isThisComputersLibrary} from './networkAudience';

/** The address of the open library when it isn't this computer's own one, else null. The
 *  web address and the local endpoint both belong to this computer's library, whichever
 *  one is open. */
export function otherLibraryAddress(client: Pick<DataClient, 'connectionBaseUrl'>): string | null {
  return (!isThisComputersLibrary(client) && client.connectionBaseUrl) || null;
}
