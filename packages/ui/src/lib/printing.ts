import {createContext, useContext, useState, type Dispatch, type SetStateAction} from 'react';

/** True while the page prints. ThemeProvider sets it. */
export const PrintingContext = /* @__PURE__ */ createContext(false);
export const usePrinting = (): boolean => useContext(PrintingContext);

/**
 * True in anything that mounted because the page prints, such as what a closed
 * toggle holds. Printing must never write, upload, load or start anything, so
 * whatever does that when it mounts has to ask this first.
 */
export function usePrintOnly(): boolean {
  const printing = usePrinting();
  const [mountedToPrint, setMountedToPrint] = useState(printing);
  // What stays after the print, such as a block someone else just added, is ordinary from then on.
  if (!printing && mountedToPrint) setMountedToPrint(false);
  return printing && mountedToPrint;
}

/** Half a sheet of A4, less its margins. */
const HALF_SHEET = 520;

/** Lets code longer than about half a sheet split. CSS can't ask how tall a block is. */
export function markLongCode(printing: boolean): void {
  document.querySelectorAll<HTMLElement>('.obe-codeblock').forEach((code) => code.toggleAttribute('data-long', printing && code.offsetHeight > HALF_SHEET));
}

const NONE: Set<string> = /* @__PURE__ */ new Set();

/** What is folded shut on screen. Nothing is while the page prints, and what was folded stays saved as it is. */
export const useOpenInPrint = (folds: Set<string>): Set<string> => (usePrinting() ? NONE : folds);

export type Folds = [Set<string>, Dispatch<SetStateAction<Set<string>>>];

/** Folds that last for this visit. */
export function useFolds(): Folds {
  const [folds, setFolds] = useState<Set<string>>(new Set());
  return [useOpenInPrint(folds), setFolds];
}
