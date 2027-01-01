import {useCallback, useEffect, useState} from 'react';
import type {TextRun} from '@/blockeditor/model';
import {draftKey, forgetSendingId, hasText, keepDraft, readDraft, sendingId, type Target} from '@/lib/commentDrafts';
import {useOptionalAccount} from '@/providers';

/** The unsent comment in a field, and how to change it. `seed` changes when the text was
 *  replaced from outside the field. `id` is what it is sent with, until `anew`. */
export function useCommentDraft(target: Target) {
  const person = useOptionalAccount()?.activeAccountId ?? null;
  const key = draftKey(person, target);
  const [draft, setDraft] = useState(() => ({key, runs: readDraft(key), seed: 0, from: ''}));
  let current = draft;
  if (draft.key !== key) {
    // Someone who signs in while writing goes on writing, with what they had left here before
    // below it. Anyone else starts with their own.
    const goesOn = draft.key === draftKey(null, target) && hasText(draft.runs);
    const own = readDraft(key);
    const runs = !goesOn ? own : own.length ? [...draft.runs, {t: '\n\n'}, ...own] : draft.runs;
    current = {key, runs, seed: draft.seed + 1, from: goesOn ? draft.key : ''};
    setDraft(current);
  }
  const {from, runs, seed} = current;
  useEffect(() => {
    if (!from) return;
    keepDraft(key, runs);
    keepDraft(from, []);
    // Only as they sign in; from then on every change is kept as it is made.
  }, [key, from]);
  const change = useCallback((next: TextRun[], replace = false) => {
    keepDraft(key, next);
    setDraft(now => now.key === key ? {...now, runs: next, seed: now.seed + (replace ? 1 : 0)} : now);
  }, [key]);
  const id = useCallback(() => sendingId(key, runs), [key, runs]);
  const anew = useCallback(() => forgetSendingId(key, runs), [key, runs]);
  return {runs, seed, change, id, anew};
}
