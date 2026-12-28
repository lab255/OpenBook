import type {CommentInput} from '@book.dev/sdk';
import type {TextRun} from '@/blockeditor/model';

/** A comment that isn't posted yet stays on this device, so that it survives a quit, a reload
 *  or a crash without a question. */
type Target = Pick<CommentInput, 'pageId' | 'suggestionId' | 'blockId'>;
const keyOf = ({pageId, suggestionId, blockId}: Target) => `openbook.commentDraft.${pageId}.${suggestionId ?? blockId ?? ''}`;

export function readCommentDraft(target: Target): TextRun[] {
  try {
    const runs: unknown = JSON.parse(localStorage.getItem(keyOf(target)) ?? '[]');
    return Array.isArray(runs) ? runs.filter(run => typeof run?.t === 'string') : [];
  } catch { return []; }
}

export function keepCommentDraft(target: Target, runs: TextRun[]): void {
  try {
    if (runs.some(run => run.t.trim())) localStorage.setItem(keyOf(target), JSON.stringify(runs));
    else localStorage.removeItem(keyOf(target));
  } catch { /* no storage: the draft lives as long as its field */ }
}
