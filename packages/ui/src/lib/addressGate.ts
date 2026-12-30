import {useCallback} from 'react';
import {isAddressClosed, type AddressGate, type AddressOpened, type SiteVisibility} from '@book.dev/sdk';
import {useOpenAddress} from '@/lib/useOpenAddress';
import {usePlatformCapabilities} from '@/providers';

export interface WebGate {
  /** Who the web address of the open library lets in. */
  gate: AddressGate;
  /** It is being read, so there is an answer soon. */
  loading: boolean;
  /** As it is now. `unread` if it can't be read. */
  read: () => Promise<AddressGate>;
  /** Changes it, and says what holds afterwards. */
  set: (to: SiteVisibility) => Promise<AddressGate>;
}

/** The gate of the web address, for whatever says or changes who gets in. What isn't known is
 *  `unread`, and never taken for open or closed. */
export function useAddressGate(): WebGate {
  const {supported, publishedHost, siteVisibility, siteVisibilityUnread, readSiteVisibility, setSiteVisibility} = useOpenAddress();
  const {browserLocalLibrary} = usePlatformCapabilities();
  const gate = publishedHost ? (siteVisibilityUnread ? null : siteVisibility) ?? 'unread' : supported || browserLocalLibrary ? null : 'elsewhere';
  const read = useCallback(async () => (publishedHost ? await readSiteVisibility?.() ?? 'unread' : gate), [publishedHost, readSiteVisibility, gate]);
  const set = useCallback(async (to: SiteVisibility) => await setSiteVisibility(to) ?? 'unread', [setSiteVisibility]);
  return {gate, loading: gate === 'unread' && !siteVisibilityUnread, read, set};
}

/** For a choice that opens the address: what it does now. */
export const opensGate = ({set}: WebGate) => async (): Promise<AddressOpened> => {
  const now = await set('published');
  return now === 'unread' ? 'unknown' : isAddressClosed(now) ? 'closed' : 'open';
};
