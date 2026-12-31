import {useEffect} from 'react';
import {useData} from '@/data';
import {openPlugins, syncPlugins} from '@/plugins';

/** Loads the library's enabled extensions once the data client exists, and stops them when it goes. */
export default function PluginBoot() {
  const client = useData();
  useEffect(() => {
    const close = openPlugins(client);
    void syncPlugins(client).catch(() => undefined);
    return close;
  }, [client]);
  return null;
}
