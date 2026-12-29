import React from 'react';
import {useNetworkViewOnly} from '@/lib/networkView';

/** Leaves out what changes the library where it can only be viewed. */
export const WhenEditable: React.FC<React.PropsWithChildren> = ({children}) => useNetworkViewOnly() ? null : <>{children}</>;
