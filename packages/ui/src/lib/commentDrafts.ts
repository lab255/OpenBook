import {contentHash, getServerUrlOverride, type CommentInput} from '@book.dev/sdk';
import type {TextRun} from '@/blockeditor/model';

/** A comment that isn't posted yet stays on this device, so that it survives a quit, a reload
 *  or a crash without a question. It belongs to one person in one library: nobody else who
 *  uses the device sees it, and it goes when they sign out. */
export type Target = Pick<CommentInput, 'pageId' | 'suggestionId' | 'blockId'>;
/** The account on this device, or `null` for someone who isn't signed in. */
type Person = string | null;

const prefix = (person: Person) => `openbook.commentDraft.${person ?? 'guest'}.`;
export const draftKey = (person: Person, {pageId, suggestionId, blockId}: Target) =>
  `${prefix(person)}${encodeURIComponent(getServerUrlOverride() ?? 'local')}.${pageId}.${suggestionId ?? blockId ?? ''}`;

export function readDraft(key: string): TextRun[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    const runs: TextRun[] = Array.isArray(stored) ? stored.filter(run => typeof run?.t === 'string') : [];
    // Two windows with the same draft send the same comment.
    if (hasText(runs)) sendingId(key, runs);
    return runs;
  } catch { return []; }
}

export const hasText = (runs: TextRun[]) => runs.some(run => run.t.trim());

export function keepDraft(key: string, runs: TextRun[]): void {
  try {
    if (hasText(runs)) {
      localStorage.setItem(key, JSON.stringify(runs));
      // Takes the place of what belonged to the text before. Another window finds it with the draft.
      sendingId(key, runs);
    } else {
      localStorage.removeItem(key);
      localStorage.removeItem(`${key}.sending`);
    }
  } catch { /* no storage: the draft lives as long as its field */ }
}

/** What the text in a field is sent with, also when another window has posted it. */
const ids = new WeakMap<TextRun[], string>();
const fingerprint = (id: string, runs: TextRun[]) => contentHash(id + JSON.stringify(runs));

/** The id a draft is sent with. The same text keeps it until it is posted, also through a
 *  reload, so that sending it again doesn't post it twice. A fingerprint says which text it is
 *  for, and goes with it as soon as the text changes. */
export function sendingId(key: string, runs: TextRun[]): string {
  let id = ids.get(runs);
  if (id) return id;
  try {
    const sent = JSON.parse(localStorage.getItem(`${key}.sending`) ?? 'null') as {id: string; of: string} | null;
    if (sent && sent.of === fingerprint(sent.id, runs)) id = sent.id;
  } catch { /* a new one, then */ }
  id ??= crypto.randomUUID();
  ids.set(runs, id);
  try { localStorage.setItem(`${key}.sending`, JSON.stringify({id, of: fingerprint(id, runs)})); } catch { /* as above */ }
  return id;
}

/** The next time, the text is sent as a new comment. */
export function forgetSendingId(key: string, runs: TextRun[]): void {
  ids.delete(runs);
  try { localStorage.removeItem(`${key}.sending`); } catch { /* as above */ }
}

/** Forgets what this person hasn't posted, in every library, and what was left without signing in. */
export function clearCommentDrafts(person: Person): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix(person)) || key.startsWith(prefix(null))) localStorage.removeItem(key);
    }
  } catch { /* no storage, no drafts */ }
}
