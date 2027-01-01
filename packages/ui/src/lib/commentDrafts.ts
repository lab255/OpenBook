import {getServerUrlOverride, type CommentInput} from '@book.dev/sdk';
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
    const runs: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(runs) ? runs.filter(run => typeof run?.t === 'string') : [];
  } catch { return []; }
}

export const hasText = (runs: TextRun[]) => runs.some(run => run.t.trim());

export function keepDraft(key: string, runs: TextRun[]): void {
  try {
    if (hasText(runs)) localStorage.setItem(key, JSON.stringify(runs));
    else {
      localStorage.removeItem(key);
      localStorage.removeItem(`${key}.sending`);
    }
  } catch { /* no storage: the draft lives as long as its field */ }
}

/** The id a draft is sent with. The same text keeps it until it is posted, also through a
 *  reload, so that sending it again doesn't post it twice. */
export function sendingId(key: string, runs: TextRun[]): string {
  const text = JSON.stringify(runs);
  try {
    const sent = JSON.parse(localStorage.getItem(`${key}.sending`) ?? 'null') as {id: string; text: string} | null;
    if (sent?.text === text) return sent.id;
  } catch { /* a new one, then */ }
  const id = crypto.randomUUID();
  try { localStorage.setItem(`${key}.sending`, JSON.stringify({id, text})); } catch { /* as above */ }
  return id;
}

/** Forgets what this person hasn't posted, in every library, and what was left without signing in. */
export function clearCommentDrafts(person: Person): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix(person)) || key.startsWith(prefix(null))) localStorage.removeItem(key);
    }
  } catch { /* no storage, no drafts */ }
}
