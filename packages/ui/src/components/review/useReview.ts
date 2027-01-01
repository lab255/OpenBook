import {useCallback, useEffect, useRef, useState} from 'react';
import {isIdTaken, type CommentInput, type StoredComment, type StoredSuggestion} from '@book.dev/sdk';
import {useData} from '@/data';
import {isForbidden, isRefused} from '@/components/settings/adminGate';
import {aiBridge} from '@/lib/aiBridge';
import {lastPerson} from '@/lib/person';
import {noteReviewShown} from '@/lib/reviewAccess';
import {pingReviewData, subscribeReviewData} from '@/lib/reviewPane';
import {saveOnce} from '@/lib/saveOnce';
import type {TKey} from '@/i18n';

/** What to say about a comment or a suggestion that wasn't sent. */
export const notSent = (error: unknown): TKey =>
  isIdTaken(error) ? 'review.unsure' : isRefused(error) ? 'rights.refused' : 'review.notSent';

/**
 * Loads and mutates a page's review layer (suggestions + comments) and keeps it
 * in sync across surfaces. Suggestions/comments have no SSE channel, so every
 * mutation pings a module-level signal (`pingReviewData`) that all `useReview`
 * consumers listen to and refetch from — the inline indicators, the Review
 * pane, and the agent panel stay consistent without a live stream.
 *
 * Accepting a suggestion applies the change through the editor bridge (one CRDT
 * transaction when the editor is mounted; a savePage fallback otherwise), then
 * marks it accepted. Rejecting only marks it rejected.
 */
export interface UseReview {
  suggestions: StoredSuggestion[];
  comments: StoredComment[];
  loading: boolean;
  /** Whether the server keeps this page's comments and suggestions from this reader, who may
   *  still add to them. `null` until it has answered. */
  hidden: boolean | null;
  /** Comments anchored to a specific suggestion (its review thread). */
  commentsForSuggestion: (suggestionId: string) => StoredComment[];
  /** Standalone comments anchored to a block (no suggestion). */
  commentsForBlock: (blockId: string) => StoredComment[];
  acceptSuggestion: (s: StoredSuggestion) => Promise<void>;
  rejectSuggestion: (s: StoredSuggestion) => Promise<void>;
  postComment: (input: CommentInput) => Promise<void>;
  deleteComment: (id: string) => Promise<void>;
  reload: () => Promise<void>;
}

/** What was loaded, and for which page. */
interface Loaded {
  pageId: string | null;
  suggestions: StoredSuggestion[];
  comments: StoredComment[];
  hidden: boolean | null;
}
const NOTHING: Loaded = {pageId: null, suggestions: [], comments: [], hidden: null};

export function useReview(pageId: string | null): UseReview {
  const client = useData();
  const [loaded, setLoaded] = useState(NOTHING);
  const [loading, setLoading] = useState(false);
  // Until this page has answered there is nothing to show: not what the last page had.
  const {suggestions, comments, hidden} = loaded.pageId === pageId ? loaded : NOTHING;
  // An answer that a later request has overtaken is dropped.
  const latest = useRef(0);

  const reload = useCallback(async (): Promise<void> => {
    const mine = ++latest.current;
    if (!pageId) {
      setLoading(false);
      setLoaded(NOTHING);
      return;
    }
    setLoading(true);
    const who = lastPerson();
    let next: (before: Loaded) => Loaded;
    try {
      const [s, c] = await Promise.all([client.listSuggestions(pageId), client.listComments(pageId)]);
      next = () => ({pageId, suggestions: s, comments: c, hidden: false});
      noteReviewShown(client, pageId, who, true);
    } catch (error) {
      if (isForbidden(error)) noteReviewShown(client, pageId, who, false);
      // a fresh page with no review rows just shows nothing
      next = (before) => isForbidden(error) ? {...NOTHING, pageId, hidden: true}
        : {...(before.pageId === pageId ? before : NOTHING), pageId, hidden: false};
    }
    if (mine !== latest.current) return;
    setLoaded(next);
    setLoading(false);
  }, [client, pageId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Refetch whenever any surface reports a mutation (no SSE for this layer).
  useEffect(() => subscribeReviewData(() => void reload()), [reload]);

  const commentsForSuggestion = useCallback(
    (suggestionId: string) => comments.filter((c) => c.suggestionId === suggestionId),
    [comments],
  );
  const commentsForBlock = useCallback(
    (blockId: string) => comments.filter((c) => !c.suggestionId && c.blockId === blockId),
    [comments],
  );

  const acceptSuggestion = useCallback(
    async (s: StoredSuggestion): Promise<void> => {
      // Apply first; only resolve the status if the change actually landed.
      await aiBridge.applySuggestion(s);
      await client.updateSuggestion(s.id, {status: 'accepted'});
      pingReviewData();
    },
    [client],
  );

  const rejectSuggestion = useCallback(
    async (s: StoredSuggestion): Promise<void> => {
      await client.updateSuggestion(s.id, {status: 'rejected'});
      pingReviewData();
    },
    [client],
  );

  const postComment = useCallback(
    async (input: CommentInput): Promise<void> => {
      await saveOnce(client, JSON.stringify(input), (once) => once.createComment(input));
      pingReviewData();
    },
    [client],
  );

  const deleteComment = useCallback(
    async (id: string): Promise<void> => {
      await client.deleteComment(id);
      pingReviewData();
    },
    [client],
  );

  return {
    suggestions,
    comments,
    loading,
    hidden,
    commentsForSuggestion,
    commentsForBlock,
    acceptSuggestion,
    rejectSuggestion,
    postComment,
    deleteComment,
    reload,
  };
}
