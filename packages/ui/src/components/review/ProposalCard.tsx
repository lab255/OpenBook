import {useState, type ReactNode} from 'react';
import {ArrowRight, Bot, Check, ChevronDown, ChevronRight, CircleDashed, HelpCircle, User, X} from 'lucide-react';
import type {ProposalKind, ProposalPart, ProposalShown, StoredProposal} from '@book.dev/sdk';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import type {TKey} from '@/i18n';
import {bareName, needsMark, visitorName} from '@/lib/authors';
import {useNetworkViewOnly} from '@/lib/networkView';
import {isBlank, shownName, visibleText} from '@/lib/shownName';
import {STATUS_INK_CLASS} from '@/lib/statusStyles';
import {cn} from '@/lib/utils';
import {useTranslation} from '@/providers';
import {AuthorMark} from './AuthorLabel';
import {CommentList} from './CommentThread';
import {ProposalContent} from './ProposalContent';

const KIND: Record<ProposalKind, TKey> = {page: 'review.newPage', row: 'review.newRow', database: 'review.newDatabase'};
const MAKES: Record<ProposalKind, TKey> = {page: 'review.makePage', row: 'review.makeRow', database: 'review.makeDatabase'};
/** What a card names without showing it: one of them, and several. */
const PARTS: Record<ProposalPart, [TKey, TKey]> = {
  text: ['review.moreText', 'review.moreText'], formula: ['review.formula', 'review.formulas'], embed: ['review.embed', 'review.embeds'], image: ['review.image', 'review.images'],
  table: ['review.tableOne', 'review.tables'], link: ['review.link', 'review.links'], other: ['review.other', 'review.others'], file: ['review.file', 'review.files'],
};
const SMALL_LINK = 'ob-hit ob-hit-line inline-flex items-center gap-1 self-start text-[11px] transition-colors';
/** The line of properties ends at the edge of the card, long before this many. */
const MOST = 20;

export interface ProposalCardProps {
  proposal: StoredProposal;
  /** The name of the page it waits on. */
  page: string;
  busy?: boolean;
  onAccept: (proposal: StoredProposal) => Promise<void>;
  onReject: (proposal: StoredProposal) => Promise<void>;
  /** Fetches the proposal with its whole text. */
  onShow: (id: string) => Promise<StoredProposal>;
  onOpen: (pageId: string) => void;
  onDeleteComment: (id: string) => Promise<void> | void;
}

/**
 * Something new that waits for a person. Every word on it is the library's, except the name,
 * the first lines and the properties, which are what would be made. Accepting sends back what
 * was shown, so that nothing else can be made by it.
 */
export function ProposalCard({proposal, page, busy, onAccept, onReject, onShow, onOpen, onDeleteComment}: ProposalCardProps) {
  const {t, locale} = useTranslation();
  const viewOnly = useNetworkViewOnly();
  const [whole, setWhole] = useState<StoredProposal | null>(null);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<TKey | null>(null);
  const {kind, status, sender, shown, made, comments = []} = proposal;
  const [showThread, setShowThread] = useState(comments.length > 0);
  const Chevron = showThread ? ChevronDown : ChevronRight;
  const visitor = visitorName(sender) !== undefined;
  const nameless = isBlank(sender.name) || (visitor && !visitorName(sender));
  /** Something that nobody signed in for, and that gave no name. */
  const strangeApp = sender.app && visitor && nameless;
  const Sender = visitor ? CircleDashed : sender.app ? Bot : nameless ? HelpCircle : User;
  const named = (name: string, longest?: number) => shownName(isBlank(name) ? t('common.untitled') : name, longest);

  const showAll = async (): Promise<void> => {
    setFailed(null);
    try {
      const next = await onShow(proposal.id);
      if (!next.shown) return setFailed('review.notShown');
      setWhole(next);
      setOpen(true);
    } catch {
      setFailed('review.notShown');
    }
  };
  const decide = async (run: (proposal: StoredProposal) => Promise<void>, about: StoredProposal, wrong: TKey): Promise<void> => {
    setOpen(false);
    setFailed(null);
    try {
      await run(about);
    } catch {
      setFailed(wrong);
    }
  };
  /** The properties in one line, and what else there is that the card doesn't show. */
  const properties = ({values = [], columns = []}: ProposalShown): string => {
    const all = [...values.slice(0, MOST).map(({name, value}) => `${shownName(name)}: ${shownName(value)}`), ...columns.slice(0, MOST).map(({name}) => shownName(name))];
    return all.join(', ') + (values.length + columns.length > MOST ? '…' : '');
  };
  const besides = ({also}: ProposalShown): string | null => also.length === 0 ? null : t('review.also', {
    what: new Intl.ListFormat(locale, {type: 'conjunction'}).format(also.map(({part, count}) => t(PARTS[part][count === 1 ? 0 : 1], {count}))),
  });
  /** What happens, for whom, and what doesn't. */
  const consequences = ({shown: about, canAccept}: StoredProposal): ReactNode => about && (
    <div className="flex flex-col gap-1 text-xs text-muted-foreground">
      <p className="break-words">{t(MAKES[kind], {page: named(kind === 'row' && about.database ? about.database : page)})}</p>
      <p>{t(about.opensTo === 'members' ? 'review.members' : 'review.invited')}</p>
      {about.sharedAround && <p>{t(about.opensTo === 'members' ? (kind === 'row' ? 'review.rowSharedOpen' : 'review.sharedOpen') : kind === 'row' ? 'review.rowShared' : 'review.shared')}</p>}
      <p>{t('review.deletes')}</p>
      {!about.fits && <p className="text-destructive">{t('review.unfit')}</p>}
      {!canAccept && <p data-proposal-needs className="text-foreground">{t(kind === 'database' ? 'review.needsAdminDatabase' : 'review.needsAdmin')}</p>}
    </div>
  );
  const accept = (about: StoredProposal) => about.canAccept && (
    <Button size="sm" data-proposal-accept disabled={busy || !about.shown?.fits} onClick={() => void decide(onAccept, about, 'review.again')}>
      <Check className="size-3.5" />
      {t('review.accept')}
    </Button>
  );
  const reject = (about: StoredProposal) => (
    <Button size="sm" variant="outline" data-proposal-reject disabled={busy} onClick={() => void decide(onReject, about, 'review.notDone')}>
      <X className="size-3.5" />
      {t('review.reject')}
    </Button>
  );

  return (
    <div data-proposal={proposal.id} data-proposal-status={status} className={cn('flex flex-col gap-2 rounded-lg border border-border bg-background/60 px-3 py-2.5', status !== 'open' && 'border-border/70')}>
      {/* Once decided, all but the way to the new page steps back. */}
      <div className={cn('flex flex-wrap items-center gap-x-2 gap-y-1', status !== 'open' && 'opacity-70')}>
        <Sender className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 break-words text-xs font-medium" dir="auto">{visitor && !strangeApp ? bareName(t, sender) : nameless ? t(sender.app ? 'review.someApp' : 'review.someone') : visibleText(sender.name)}</span>
        {(needsMark(sender) || strangeApp) && <AuthorMark>{t('review.visitorMark')}</AuthorMark>}
        <span className="rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">{t(KIND[kind])}</span>
        {sender.removed && <span className="text-[11px] text-muted-foreground">{t('review.appRemoved')}</span>}
        <span className="flex-1" />
        {status !== 'open' && (
          <span className={cn('text-[11px] font-medium', status === 'accepted' ? STATUS_INK_CLASS.ok : 'text-muted-foreground')}>
            {t(status === 'accepted' ? 'review.accepted' : 'review.rejected')}
          </span>
        )}
      </div>

      {made && (
        <button type="button" data-proposal-made onClick={() => onOpen(made.pageId)} className="ob-compact flex min-w-0 items-center gap-2 rounded-md border border-border bg-muted px-2.5 py-1.5 text-left text-sm font-medium text-foreground transition-colors hover:bg-hover">
          <span className="min-w-0 flex-1 break-words">{named(made.name)}</span>
          <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      )}

      {shown && (
        <>
          <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border bg-muted px-2.5 py-1.5">
            <p className="break-words text-sm font-medium">{named(shown.name)}</p>
            {properties(shown) && <p data-proposal-properties className="truncate text-xs text-muted-foreground" dir="auto">{properties(shown)}</p>}
            {shown.lines.map((line, i) => <p key={i} className="break-words text-xs text-muted-foreground" dir="auto">{visibleText(line)}</p>)}
          </div>
          {besides(shown) && <p data-proposal-also className="text-xs text-muted-foreground">{besides(shown)}</p>}
          <button type="button" className={cn(SMALL_LINK, 'text-primary underline-offset-2 hover:underline')} data-proposal-show onClick={() => void showAll()}>{t('review.all')}</button>
          {consequences(proposal)}
        </>
      )}
      {failed && <p role="alert" className="text-xs text-destructive">{t(failed)}</p>}
      {shown && !viewOnly && <div className="flex flex-wrap items-center gap-4">{accept(proposal)}{reject(proposal)}</div>}

      {/* From when it was a suggestion. A proposal takes no new ones. */}
      {comments.length > 0 && (
        <div className={cn('flex flex-col gap-2', status !== 'open' && 'opacity-70')}>
          {/* The margin keeps its tap area off the buttons above. */}
          <button type="button" className={cn(SMALL_LINK, 'mt-0.5 text-muted-foreground hover:text-foreground')} aria-expanded={showThread} onClick={() => setShowThread((now) => !now)}>
            <Chevron className="size-3" aria-hidden />
            {t(comments.length === 1 ? 'review.one' : 'review.many', {count: comments.length})}
          </button>
          {showThread && <CommentList comments={comments} onDelete={onDeleteComment} />}
        </div>
      )}

      {whole?.shown && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent size="lg" className="flex max-h-[85vh] flex-col">
            <DialogHeader>
              <DialogTitle className="break-words pr-6">{named(whole.shown.name)}</DialogTitle>
              <DialogDescription>{t(kind === 'database' ? KIND.database : 'review.asText')}</DialogDescription>
            </DialogHeader>
            {/* Can be reached and scrolled with the keyboard. */}
            <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border p-3" tabIndex={0} role="region" aria-label={t('review.all')} data-proposal-content>
              {/* The title leaves out the middle of a long name. */}
              {named(whole.shown.name) !== named(whole.shown.name, Infinity) && <p className="mb-4 break-words text-sm font-medium">{named(whole.shown.name, Infinity)}</p>}
              <ProposalContent shown={whole.shown} />
            </div>
            {consequences(whole)}
            {!viewOnly && <DialogFooter className="gap-4">{reject(whole)}{accept(whole)}</DialogFooter>}
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
