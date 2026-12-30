import {useCallback, useState} from 'react';
import type {VisitorOutcome} from '@book.dev/sdk';
import type {TKey} from '@/i18n';

/** What was shown when somebody agreed to it isn't what would happen now. */
export class Stale extends Error {}
/** It can't be chosen any more. */
export class Gone extends Error {}

const PROBLEM: Partial<Record<VisitorOutcome, TKey>> = {
  changed: 'visitors.changed', notOffered: 'visitors.notOffered', addressClosed: 'visitors.stillClosed',
};

/**
 * Makes one change to who can open the library, and reads everything again after it, whatever
 * became of it. `then` is what to say: nothing went wrong, or what did.
 */
export function useAccessChange(again: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{key: TKey; bad: boolean} | null>(null);
  const run = useCallback(async (make: () => Promise<VisitorOutcome | TKey>): Promise<boolean> => {
    setBusy(true);
    setSaid(null);
    const is = await make().catch((e: unknown): VisitorOutcome | TKey => (e instanceof Stale ? 'changed' : e instanceof Gone ? 'notOffered' : 'visitors.failed'));
    await again();
    setBusy(false);
    const problem = is === 'done' ? null : PROBLEM[is as VisitorOutcome] ?? is as TKey;
    setSaid({key: problem ?? 'visitors.saved', bad: problem !== null});
    return problem === null;
  }, [again]);
  return {busy, said, run, clear: useCallback(() => setSaid(null), [])};
}
