import type {OwnSite} from '@book.dev/sdk';
import type {Library} from '@/providers/LibraryProvider';

/** The same on every device, so that two that put a library on the list at once mean one. */
export const siteId = ({prefix}: Pick<OwnSite, 'prefix'>): string => `web-${prefix}`;

export const SITE_ICON = '🌐';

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

/** By what a library with a web address is known, under each of its names. */
const siteIds = ({id, serverUrl}: Pick<Library, 'id' | 'serverUrl'>): string[] => {
  const prefix = /^([^.]+)\.book\.(?:cloud|pub)$/.exec(hostOf(serverUrl) ?? '')?.[1];
  return [...(prefix ? [siteId({prefix})] : []), ...(id.startsWith('web-') ? [id] : [])];
};

/** Whether two entries are one library: they have the same address, or both are one web address. */
export const isSameLibrary = (a: Pick<Library, 'id' | 'serverUrl'>, b: Pick<Library, 'id' | 'serverUrl'>): boolean =>
  a.serverUrl === b.serverUrl || (a.serverUrl !== null && b.serverUrl !== null && siteIds(a).some((id) => siteIds(b).includes(id)));

/** Whether the entry came on the list by itself, and nobody has changed it since. */
export const isAutomatic = (library: Library): boolean =>
  library.id.startsWith('web-') && library.icon === SITE_ICON && library.name === hostOf(library.serverUrl);

/** The own web addresses that are noted in a list. */
export const notedIn = (libraries: Array<Partial<Library>>): string[] =>
  [...new Set(libraries.flatMap(({ownAddresses}) => (Array.isArray(ownAddresses) ? ownAddresses.filter((one) => typeof one === 'string') : [])))];

/** Whether this is one of the person's own libraries, as noted in their list. */
export const isOwnSite = (library: Library, libraries: Library[]): boolean => {
  const noted = notedIn(libraries).map((prefix) => siteId({prefix}));
  return siteIds(library).some((id) => noted.includes(id));
};

/** The web address with this host. */
export const siteAt = (host: string): OwnSite => ({host, prefix: host.split('.')[0]});
