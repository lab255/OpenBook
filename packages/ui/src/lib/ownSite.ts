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

/** The prefix of a host of ours. A person's own domain has none. */
const prefixOf = (host: string | null): string | undefined => /^([^.]+)\.book\.(?:cloud|pub)$/.exec(host ?? '')?.[1];

/** Whether a host is no more than that, so that an address with it goes nowhere else. */
export const isHost = (host: string): boolean => hostOf(`https://${host}`) === host;

/** These web addresses are always encrypted, whatever somebody typed. */
export function withHttps(serverUrl: string): string {
  if (!/^http:/i.test(serverUrl) || !prefixOf(hostOf(serverUrl))) return serverUrl;
  const url = new URL(serverUrl);
  url.protocol = 'https:';
  return url.href.replace(/\/$/, '');
}

/** Whether an entry of the list is the library at this web address, under any of its names:
 *  it may have been typed by hand. Only its address says so, as that can be changed. */
export const isSite = ({serverUrl}: Pick<Library, 'serverUrl'>, site: OwnSite): boolean => {
  const host = hostOf(serverUrl);
  return host !== null && (host === site.host || (site.prefix !== '' && prefixOf(host) === site.prefix));
};

/** Whether two entries are one library: they have the same address, or both are one web address. */
export const isSameLibrary = (a: Pick<Library, 'serverUrl'>, b: Pick<Library, 'serverUrl'>): boolean => {
  const prefix = prefixOf(hostOf(a.serverUrl));
  return a.serverUrl === b.serverUrl || (prefix !== undefined && prefix === prefixOf(hostOf(b.serverUrl)));
};

/** Whether the entry came on the list by itself, and nobody has changed it since. */
export const isAutomatic = (library: Library): boolean =>
  library.id.startsWith('web-') && library.icon === SITE_ICON && library.name === hostOf(library.serverUrl);

/** The own web addresses that are noted in a list. */
export const notedIn = (libraries: Array<Partial<Library>>): string[] =>
  [...new Set(libraries.flatMap(({ownAddresses}) => (Array.isArray(ownAddresses) ? ownAddresses.filter((one) => typeof one === 'string') : [])))];

/** Whether this is one of the person's own libraries, as noted in their list. */
export const isOwnSite = ({serverUrl}: Library, libraries: Library[]): boolean =>
  notedIn(libraries).includes(prefixOf(hostOf(serverUrl)) ?? '');

/** The web address with this host. */
export const siteAt = (host: string): OwnSite => ({host, prefix: prefixOf(host) ?? ''});
