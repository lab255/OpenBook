import type {AccessSummary, DataClient} from '@book.dev/sdk';
import type {TKey} from '@/i18n';

/** What other devices on the network can view: what anyone with the link can open. */
export interface NetworkAudience {
  /** The library's default opens every page, except this many pages and rows with a setting of their own. */
  every: boolean;
  except: number;
  pages: number;
  /** Rows of the databases that open with those pages. */
  rows: number;
}

/** The one place that says it, for the switch and for Settings → Access. The server has the rule: networkView.ts. */
export function networkAudience({ownerSubject, guestAccess, defaultVisibility, closedPages, openPages}: AccessSummary): NetworkAudience {
  // Without an owner, or with visitors turned away, nothing opens there.
  if (ownerSubject === null || guestAccess === 'off') return {every: false, except: 0, pages: 0, rows: 0};
  const open = openPages.filter(({page, visibility}) => visibility === 'public' && !page.trashed);
  return {
    every: defaultVisibility === 'public',
    except: closedPages,
    pages: open.reduce((sum, {pages = 0}) => sum + 1 + pages, 0),
    rows: open.reduce((sum, {rows}) => sum + rows, 0),
  };
}

export const opensNothing = ({every, pages}: NetworkAudience): boolean => !every && pages === 0;

/** "every page except 2", "3 pages and 40 database rows": to go into a sentence. */
export function networkPages(t: (key: TKey, vars?: Record<string, string | number>) => string, {every, except, pages, rows}: NetworkAudience): string {
  if (every) return except === 0 ? t('networkView.everyPage') : t(except === 1 ? 'networkView.everyPageButOne' : 'networkView.everyPageBut', {n: except});
  const count = t(pages === 1 ? 'access.onePage' : 'access.pages', {n: pages});
  return rows === 0 ? count : t('networkView.withRows', {pages: count, rows: databaseRows(t, rows)});
}

export const databaseRows = (t: (key: TKey, vars?: Record<string, string | number>) => string, n: number): string =>
  t(n === 1 ? 'networkView.oneRow' : 'networkView.rows', {n});

/** In the desktop app: whether the open library is the one this computer keeps, which its own
 *  switches are about. The app opens that one without an address. Whatever was opened by
 *  address is another library, also on this computer. */
export const isThisComputersLibrary = ({connectionBaseUrl}: Pick<DataClient, 'connectionBaseUrl'>): boolean => !connectionBaseUrl;

/** Whether the open library is kept on this device, by the desktop app or in the browser. It
 *  opens for whoever uses the device, signed in or not. `serverControls`: this is the desktop app. */
export const isOwnLibrary = (client: DataClient, serverControls: boolean): boolean =>
  client.connectionBaseUrl === undefined || (serverControls && isThisComputersLibrary(client));
