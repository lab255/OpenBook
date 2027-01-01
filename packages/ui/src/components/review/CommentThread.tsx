import {useState} from 'react';
import {Copy, Trash2} from 'lucide-react';
import {isIdTaken, type CommentInput, type StoredComment} from '@book.dev/sdk';
import type {TextRun} from '@/blockeditor/model';
import {RichTextEditor, RichTextView, runsHaveText} from '@/blockeditor/RichTextEditor';
import {Button} from '@/components/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {IconButton} from '@/components/ui/icon-button';
import {MENU_DESTRUCTIVE_CLASS, MENU_WIDTH_SM} from '@/components/ui/menu-components';
import {useNetworkViewOnly} from '@/lib/networkView';
import {copyText} from '@/lib/pageActions';
import {useInstanceAnswer} from '@/lib/useCanWrite';
import type {TKey} from '@/i18n';
import {useHud, useTranslation} from '@/providers';
import {AuthorLabel} from './AuthorLabel';
import {useCommentDraft} from './useCommentDraft';
import {notSent} from './useReview';

/**
 * A threaded rich-text discussion: the comments for a target (a suggestion's
 * review thread, or a block's standalone comments) plus a composer. Comment
 * bodies are rich text (bold/italic/underline/links) via the shared
 * {@link RichTextEditor}. Posting and deleting bubble up to the host so it can
 * persist through the data client and refetch.
 */
export interface CommentThreadProps {
  comments: StoredComment[];
  /** The new-comment skeleton minus body (pageId + suggestionId/blockId). */
  newComment: Omit<CommentInput, 'body' | 'authorName'>;
  authorName: string;
  onPost: (input: CommentInput) => Promise<void> | void;
  /** Not given to whoever may not delete a comment here. */
  onDelete?: (id: string) => Promise<void> | void;
  /** Whether this reader may comment but not read the comments, their own included. `null`
   *  while that isn't known: nothing is sent before. */
  hidden?: boolean | null;
  /** Compact spacing when nested inside a suggestion card. */
  compact?: boolean;
}

const fmtTime = (iso: string): string => {
  try {
    return new Date(iso).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
  } catch {
    return '';
  }
};

/** The comments alone, to read and to delete. */
export function CommentList({comments, onDelete}: Pick<CommentThreadProps, 'comments' | 'onDelete'>) {
  const {t} = useTranslation();
  const viewOnly = useNetworkViewOnly();
  return (
    <ul className="flex flex-col gap-2">
      {comments.map((c) => (
        <ContextMenu key={c.id}>
          <ContextMenuTrigger asChild onContextMenu={(event) => event.stopPropagation()}>
            <li className="group rounded-md border border-border bg-muted px-2.5 py-2">
              <div className="mb-1 flex items-center gap-2">
                <AuthorLabel author={c} kind={c.authorKind}>
                  <span className="inline-block whitespace-nowrap text-[11px] text-muted-foreground">{fmtTime(c.createdAt)}</span>
                </AuthorLabel>
                <span className="flex-1" />
                {!viewOnly && onDelete && <IconButton
                  size="sm"
                  className="opacity-0 transition-opacity group-hover:opacity-100"
                  aria-label={t('comments.delete')}
                  title={t('comments.delete')}
                  onClick={() => void onDelete(c.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </IconButton>}
              </div>
              <RichTextView runs={c.body as TextRun[]} className="ob-comment-body text-sm" />
            </li>
          </ContextMenuTrigger>
          <ContextMenuContent className={MENU_WIDTH_SM}>
            <ContextMenuItem onSelect={() => void copyText(c.body.map((run) => run.t).join(''))}>
              <Copy className="mr-2 h-4 w-4" />
              {t('common.copy')}
            </ContextMenuItem>
            {!viewOnly && onDelete && <>
              <ContextMenuSeparator />
              <ContextMenuItem className={MENU_DESTRUCTIVE_CLASS} onSelect={() => void onDelete(c.id)}>
                <Trash2 className="mr-2 h-4 w-4" />
                {t('comments.delete')}
              </ContextMenuItem>
            </>}
          </ContextMenuContent>
        </ContextMenu>
      ))}
    </ul>
  );
}

export function CommentThread({comments, newComment, authorName, onPost, onDelete, hidden = false, compact}: CommentThreadProps) {
  const {t} = useTranslation();
  const {runs: draft, seed, change, id, anew} = useCommentDraft(newComment);
  const [posting, setPosting] = useState(false);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState<TKey | null>(null);
  const viewOnly = useNetworkViewOnly();
  const {setHud} = useHud();
  const {info} = useInstanceAnswer(false);
  // Visitors comment only where the library lets them. Anybody who signs in may.
  const signIn = info?.you?.kind === 'guest' && info.guestAccess !== 'write';
  const locked = viewOnly || signIn;

  const post = async (): Promise<void> => {
    if (!runsHaveText(draft) || posting || locked || hidden === null) return;
    setPosting(true);
    setSent(false);
    setFailed(null);
    try {
      await onPost({...newComment, id: id(), authorName, body: draft});
      change([], true); // re-seed the composer so it clears
      setSent(true);
    } catch (error) {
      if (isIdTaken(error)) anew();
      setFailed(notSent(error));
    } finally {
      setPosting(false);
    }
  };

  return (
    <div className={compact ? 'flex flex-col gap-2' : 'flex flex-col gap-3'}>
      {comments.length > 0 && <CommentList comments={comments} onDelete={onDelete} />}
      {viewOnly && <p className="text-xs text-muted-foreground">{t('networkView.comment')}</p>}
      {!viewOnly && signIn && <Button size="sm" variant="outline" className="self-start" onClick={() => setHud((draft) => {
        draft.settings.open = true;
        draft.settings.tab = 'signin';
        return draft;
      })}>{t('rights.signInToComment')}</Button>}
      {hidden && !locked && <p className="text-xs text-muted-foreground">{t('review.hiddenBefore')}</p>}
      {/* What was written before the library turned view only stays, to be copied or sent later. */}
      {(!locked || runsHaveText(draft)) && <div data-unsent={runsHaveText(draft) ? '' : undefined} className="flex flex-col gap-1.5" onContextMenu={(event) => event.stopPropagation()}>
        <RichTextEditor
          value={draft}
          onChange={(runs) => { change(runs); setFailed(null); }}
          seed={seed}
          placeholder={t('review.add')}
          ariaLabel={t('review.body')}
        />
        <Button size="sm" className="self-end" disabled={!runsHaveText(draft) || posting || locked || hidden === null} onClick={() => void post()}>
          {t('review.comment')}
        </Button>
        {failed && <p role="alert" className="text-xs text-destructive">{t(failed)}</p>}
      </div>}
      {hidden && <p role="status" className="text-xs text-muted-foreground">{sent && !runsHaveText(draft) ? t('review.sent') : ''}</p>}
    </div>
  );
}

export default CommentThread;
