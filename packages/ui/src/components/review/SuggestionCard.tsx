import {STATUS_INK_CLASS} from '@/lib/statusStyles';
import {useRef, useState} from 'react';
import {Bot, Check, ChevronDown, ChevronRight, Copy, User, X} from 'lucide-react';
import type {CommentInput, StoredComment, StoredSuggestion} from '@book.dev/sdk';
import {Button} from '@/components/ui/button';
import {TOUCH_HEIGHT} from '@/components/ui/button-app-classes';
import {ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger} from '@/components/ui/context-menu';
import {MENU_DESTRUCTIVE_CLASS, MENU_WIDTH_MD} from '@/components/ui/menu-components';
import {copyText} from '@/lib/pageActions';
import {shownName} from '@/lib/shownName';
import {suggestionLabel} from '@/lib/suggestionPreview';
import {useTranslation} from '@/providers';
import {useNetworkViewOnly} from '@/lib/networkView';
import {cn} from '@/lib/utils';
import {CommentThread} from './CommentThread';
import {SuggestionChange, SuggestionWords} from './SuggestionChange';
import {useSuggestionPreview} from './useSuggestionPreview';

/**
 * One suggestion in the Review pane: what accepting it would change, accept / reject
 * controls, and its threaded rich-text discussion. The change is told by the app, from the
 * page as it is now, never in the words that came with it. Accepting applies the change
 * to the document (via the editor bridge, in one CRDT transaction) and resolves
 * the suggestion's status; rejecting just resolves it. Both flow up to the host.
 */
export interface SuggestionCardProps {
  suggestion: StoredSuggestion;
  comments: StoredComment[];
  authorName: string;
  /** Highlighted (e.g. focused from an inline affordance or the agent panel). */
  focused?: boolean;
  busy?: boolean;
  onAccept: (s: StoredSuggestion) => Promise<void> | void;
  onReject: (s: StoredSuggestion) => Promise<void> | void;
  onPostComment: (input: CommentInput) => Promise<void> | void;
  onDeleteComment: (id: string) => Promise<void> | void;
}

export function SuggestionCard({
  suggestion: s,
  comments,
  authorName,
  focused,
  busy,
  onAccept,
  onReject,
  onPostComment,
  onDeleteComment,
}: SuggestionCardProps) {
  const {t} = useTranslation();
  const viewOnly = useNetworkViewOnly();
  const [showThread, setShowThread] = useState(comments.length > 0);
  const open = s.status === 'open';
  const Chevron = showThread ? ChevronDown : ChevronRight;
  const card = useRef<HTMLDivElement>(null);
  const {preview, retry, stillSo} = useSuggestionPreview(s, card);
  // While it is open, the card has a whole sentence for this.
  const label = open ? null : suggestionLabel(s);
  const [checking, setChecking] = useState(false);
  const [changed, setChanged] = useState(false);
  // Nobody accepts what the card can't say yet, and there is no accepting what can't be done.
  const acceptable = preview.state === 'ready' && !checking;
  // Accepting does what the card says, or nothing.
  const accept = async (): Promise<void> => {
    setChecking(true);
    setChanged(false);
    try {
      if (await stillSo()) await onAccept(s);
      else setChanged(true);
    } finally { setChecking(false); }
  };
  const pointless = preview.state === 'elsewhere' || preview.state === 'nothing';
  const copyableText = !open ? s.after || s.before
    : preview.state === 'ready' ? preview.lines.filter(({sign}) => sign === '+').map(({text}) => text).join('\n') || preview.lines.map(({text}) => text).join('\n') || preview.what : '';

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={card}
          data-suggestion={s.id}
          data-suggestion-status={s.status}
          className={cn(
            'flex flex-col gap-2 rounded-lg border border-border bg-background/60 px-3 py-2.5',
            focused && 'ring-1 ring-ring',
            !open && 'opacity-70',
          )}
        >
          <div className="flex items-center gap-2">
            {s.authorKind === 'ai' ? (
              <Bot className="size-3.5 text-muted-foreground" aria-hidden />
            ) : (
              <User className="size-3.5 text-muted-foreground" aria-hidden />
            )}
            <span className="min-w-0 break-words text-xs font-medium">{shownName(s.authorName)}</span>
            {label && (
              <span className="shrink-0 rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">{t(label)}</span>
            )}
            <span className="flex-1" />
            {!open && (
              <span className={cn('text-[11px] font-medium', s.status === 'accepted' ? STATUS_INK_CLASS.ok : 'text-muted-foreground')}>
                {s.status === 'accepted' ? t('review.accepted') : t('review.rejected')}
              </span>
            )}
          </div>

          {open ? <SuggestionChange preview={preview} onRetry={retry} /> : <SuggestionWords suggestion={s} />}

          {open && changed && !pointless && <p role="status" className="text-xs font-medium">{t('review.changedSince')}</p>}

          {open && !viewOnly && (
            <div className="flex items-center gap-2">
              {!pointless && (
                <Button size="sm" className={TOUCH_HEIGHT} data-suggestion-accept disabled={busy || !acceptable} onClick={() => void accept()}>
                  <Check className="size-3.5" />
                  {t('review.accept')}
                </Button>
              )}
              <Button size="sm" variant="outline" className={TOUCH_HEIGHT} data-suggestion-reject disabled={busy} onClick={() => void onReject(s)}>
                <X className="size-3.5" />
                {t(preview.state === 'nothing' ? 'review.dismiss' : 'review.reject')}
              </Button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowThread((v) => !v)}
            className="inline-flex items-center gap-1 self-start text-[11px] text-muted-foreground transition-colors hover:text-foreground"
            aria-expanded={showThread}
          >
            <Chevron className="size-3" aria-hidden />
            {comments.length > 0 ? t(comments.length === 1 ? 'review.one' : 'review.many', {count: comments.length}) : t('review.discuss')}
          </button>

          {showThread && (
            <CommentThread
              compact
              comments={comments}
              newComment={{pageId: s.pageId, suggestionId: s.id, blockId: null}}
              authorName={authorName}
              onPost={onPostComment}
              onDelete={onDeleteComment}
            />
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className={MENU_WIDTH_MD}>
        {open && (
          <>
            {!pointless && (
              <ContextMenuItem disabled={busy || !acceptable} onSelect={() => void accept()}>
                <Check className="mr-2 h-4 w-4" />
                {t('menu.acceptSuggestion')}
              </ContextMenuItem>
            )}
            <ContextMenuItem
              className={MENU_DESTRUCTIVE_CLASS}
              disabled={busy}
              onSelect={() => void onReject(s)}
            >
              <X className="mr-2 h-4 w-4" />
              {t(preview.state === 'nothing' ? 'review.dismissSuggestion' : 'menu.rejectSuggestion')}
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        <ContextMenuItem disabled={!copyableText} onSelect={() => void copyText(copyableText)}>
          <Copy className="mr-2 h-4 w-4" />
          {t('common.copy')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export default SuggestionCard;
