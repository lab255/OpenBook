import {markLocalLibrary, type DataClient} from '@book.dev/sdk';
import {openPlugins, syncPlugins as sync, type PluginStatus} from '../host';

/** Opens `client` as the library on this computer, as the app does, and loads its extensions. */
export function syncPlugins(client: DataClient): Promise<PluginStatus[]> {
  openPlugins(markLocalLibrary(client));
  return sync(client);
}
