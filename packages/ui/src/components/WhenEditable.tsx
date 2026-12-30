import React from 'react';
import {useReadOnlyHere} from '@/lib/readOnlyHere';

/** Leaves out what changes a page where it can only be read. */
export const WhenEditable: React.FC<React.PropsWithChildren> = ({children}) => useReadOnlyHere() ? null : <>{children}</>;
