import {useForwarding} from '@/providers';

/** The web address as far as the open library is concerned. While that one comes from
 *  another server, this computer's address says nothing about its pages, and a setting of
 *  the address must not be changed because of them. */
export function useOpenAddress(): ReturnType<typeof useForwarding> {
  const address = useForwarding();
  return address.otherLibrary ? {...address, supported: false, publishedHost: null, siteVisibility: null} : address;
}
