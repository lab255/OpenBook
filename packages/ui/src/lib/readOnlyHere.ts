import {createContext, useContext} from 'react';
import {useNetworkViewOnly} from './networkView';

/** Set by a page and by a database for what is on them: whether it can only be read. */
export const ReadOnlyHere = createContext(false);

/** Whether what is shown here can only be read: the whole library, or the page it is on. */
export function useReadOnlyHere(): boolean {
  const viewOnly = useNetworkViewOnly();
  return useContext(ReadOnlyHere) || viewOnly;
}
