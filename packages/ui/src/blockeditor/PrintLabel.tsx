import type {ReactNode} from 'react';
import {Lock} from 'lucide-react';
import {usePrinting} from '@/lib/printing';

/** On paper, the name of a tab above its content. */
export function PrintLabel({children, locked}: {children: ReactNode; locked?: boolean}) {
  return usePrinting() ? <p className="obe-print-label">{children}{locked && <Lock className="h-3 w-3" aria-hidden />}</p> : null;
}
