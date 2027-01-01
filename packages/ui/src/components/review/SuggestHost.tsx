import {t, type TKey} from '@/i18n';
import {useEffect, useState} from 'react';
import type {SuggestionInput} from '@book.dev/sdk';
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {Button} from '@/components/ui/button';
import {useData} from '@/data';
import {useNavigation} from '@/providers';
import {REVIEW_PANE_ID} from '@/lib/homePage';
import {pingReviewData, setReviewTarget} from '@/lib/reviewPane';
import {saveOnce} from '@/lib/saveOnce';
import {registerSuggestHost, type SuggestEditRequest} from '@/lib/suggestBridge';
import {useAuthorName} from './ReviewPaneBody';
import {notSent, useReview} from './useReview';

/**
 * Bridges the (provider-less) block editor's inline "Suggest edit" / "Comment"
 * affordances to the app's data client + Review pane. Rendered from
 * `BlockPageDocument` (which sits inside the providers the editor's own React
 * root does not), it registers handlers on the `suggestBridge` singleton:
 *
 *  - Suggest edit → a small composer dialog; submitting persists a human
 *    `replace-text` suggestion (same model as an AI one) targeting the block,
 *    then opens the Review pane focused on it. A reader who may not see suggestions is
 *    told so before sending, and gets a confirmation here instead.
 *  - Comment → opens the Review pane focused on the block's comment thread.
 */
export function SuggestHost() {
  const client = useData();
  const {openInSplit} = useNavigation();
  const authorName = useAuthorName();
  const [editReq, setEditReq] = useState<SuggestEditRequest | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState<TKey | null>(null);
  const {hidden} = useReview(editReq?.pageId ?? null);

  useEffect(
    () =>
      registerSuggestHost({
        onSuggestEdit: (req) => {
          setEditReq(req);
          setDraft(req.before);
          setSent(false);
          setFailed(null);
        },
        onComment: (req) => {
          setReviewTarget(req.pageId, {blockId: req.blockId});
          openInSplit(REVIEW_PANE_ID);
        },
      }),
    [openInSplit],
  );

  const submit = async (): Promise<void> => {
    if (!editReq || busy || hidden === null) return;
    setBusy(true);
    setFailed(null);
    try {
      const input: SuggestionInput = {
        pageId: editReq.pageId,
        authorKind: 'human',
        authorName,
        kind: 'replace-text',
        target: {blockId: editReq.blockId},
        before: editReq.before,
        after: draft,
        // Same payload shape the AI bridge replays: applyKind drives the CRDT
        // mutation; summary feeds the diff/agent cards.
        payload: {
          applyKind: 'update_block',
          pageId: editReq.pageId,
          blockId: editReq.blockId,
          text: draft,
          // The block text at suggestion time → the merge base, so accepting two
          // edits to the same block keeps both rather than clobbering one.
          before: editReq.before,
          summary: 'Suggested edit',
        },
      };
      const created = await saveOnce(client, JSON.stringify(input), (once) => once.createSuggestion(input));
      if (hidden) {
        setSent(true);
        return;
      }
      pingReviewData();
      setEditReq(null);
      setReviewTarget(created.pageId, {suggestionId: created.id});
      openInSplit(REVIEW_PANE_ID);
    } catch (error) {
      setFailed(notSent(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={editReq !== null} onOpenChange={(o) => !o && setEditReq(null)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('review.edit')}</DialogTitle>
          <DialogDescription role={sent ? 'status' : undefined}>
            {sent ? t('review.sent') : t('review.description')}{hidden && !sent && ` ${t('review.hiddenBefore')}`}
          </DialogDescription>
        </DialogHeader>
        {!sent && <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-foreground/80">{t('review.current')}</span>
            <p className="rounded-md border border-border bg-muted px-2.5 py-1.5 text-sm text-muted-foreground">
              {editReq?.before || t('history.diffEmptyBlock')}
            </p>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-foreground/80">{t('review.suggested')}</span>
            <textarea
              autoFocus
              rows={4}
              value={draft}
              onChange={(e) => { setDraft(e.target.value); setFailed(null); }}
              className="w-full resize-none rounded-md border border-border bg-card px-2.5 py-1.5 text-sm outline-hidden focus:border-ring"
              aria-label={t('review.text')}
            />
          </label>
          {failed && <p role="alert" className="text-xs text-destructive">{t(failed)}</p>}
        </div>}
        <DialogFooter>
          <Button variant="outline" onClick={() => setEditReq(null)}>
            {sent ? t('common.close') : t('common.cancel')}
          </Button>
          {!sent && <Button disabled={busy || hidden === null || draft === editReq?.before} onClick={() => void submit()}>
            {t('review.suggest')}
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default SuggestHost;
