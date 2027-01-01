import type {OwnSite} from '@book.dev/sdk';
import type {Library} from '@/providers/LibraryProvider';

/** The same on every device, so that two that put a library on the list at once mean one. */
export const siteId = ({prefix}: Pick<OwnSite, 'prefix'>): string => `web-${prefix}`;

const hostOf = (serverUrl: string | null): string | null => {
  try {
    return serverUrl && new URL(serverUrl).host;
  } catch {
    return null;
  }
};

/** Whether an entry of the list is the library at this web address, under any of its names:
 *  it may have been typed by hand. */
export const isSite = (library: Pick<Library, 'id' | 'serverUrl'>, site: OwnSite): boolean => {
  const host = hostOf(library.serverUrl);
  return host !== null && (library.id === siteId(site) || [site.host, `${site.prefix}.book.cloud`, `${site.prefix}.book.pub`].includes(host));
};

/** The web address with this host. */
export const siteAt = (host: string): OwnSite => ({host, prefix: host.split('.')[0]});
