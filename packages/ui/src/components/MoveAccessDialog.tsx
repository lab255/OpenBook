import {useEffect, useState} from 'react';
import type {PageMoveAccess} from '@book.dev/sdk';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {onMoveAccessRequest, type MoveAccessRequest} from '@/lib/pageActions';
import {isBlank, shownName} from '@/lib/shownName';
import {useTranslation} from '@/providers';

type Translate = ReturnType<typeof useTranslation>['t'];

/** What sharing the page at its new place would do, and what the move does either way. */
function changes(t: Translate, comma: string, {opens, closes}: PageMoveAccess, page: string, to: string | null): string[] {
  if (!opens?.allowed) return [...(opens ? [t('moveAccess.cannot')] : []), ...(closes ? [t('moveAccess.closes')] : [])];
  // An account without an address has nothing to call it by.
  const names = opens.names?.every((name) => name.includes('@') && !name.includes('://')) ? opens.names.map((name) => shownName(name)).join(comma) : null;
  return [
    // Only people tell that the place itself is shared. The rest can be the library's default.
    to !== null && opens.people > 0 ? t('moveAccess.ifShared', {page, to}) : t('moveAccess.if', {page}),
    opens.visibility && t(`moveAccess.${opens.visibility}`),
    opens.people > 0 && (names
      ? t(opens.people === 1 ? 'moveAccess.onePerson' : 'moveAccess.people', {n: opens.people, names})
      : t(opens.people === 1 ? 'moveAccess.onePersonHidden' : 'moveAccess.peopleHidden', {n: opens.people})),
    opens.pages > 1 && t('moveAccess.inAll', {n: opens.pages}),
    closes && t('moveAccess.closesToo'),
  ].filter((line): line is string => !!line);
}

/**
 * Asks before a page moves to a place where others can open it, or away from one. Every
 * way to move a page asks here ({@link askMoveAccess}). Mounted once in DefaultLayout.
 */
export default function MoveAccessDialog() {
  const {t, locale} = useTranslation();
  const [request, setRequest] = useState<MoveAccessRequest | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => onMoveAccessRequest((next) => {
    setRequest(next);
    setOpen(true);
  }), []);
  const named = (name: string | null) => shownName(name && !isBlank(name) ? name : t('common.untitled'));
  const answer = (choice: 'share' | 'private' | 'cancel') => {
    setOpen(false);
    request?.answer(choice);
  };
  const opens = request?.access.opens;
  return (
    <Dialog open={open} onOpenChange={(next) => {if (!next) answer('cancel');}}>
      {request && (
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle className="pr-6 break-words">
              {request.to ? t('moveAccess.title', {page: named(request.page.name), to: named(request.to.name)}) : t('moveAccess.titleTop', {page: named(request.page.name)})}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="flex flex-col gap-1">
                {changes(t, locale === 'ja' || locale === 'zh' ? '、' : ', ', request.access, named(request.page.name), request.to && named(request.to.name)).map((line) => <p key={line} className="break-words">{line}</p>)}
              </div>
            </DialogDescription>
          </DialogHeader>
          {/* Three answers don't fit side by side in every language, so they never are.
              lib/tableCells.css has the look. */}
          <DialogFooter data-share-answers={opens?.allowed ? '' : undefined}>
            <Button variant="outline" onClick={() => answer('cancel')}>{t('common.cancel')}</Button>
            {opens?.allowed && <Button variant="outline" onClick={() => answer('share')}>{t('moveAccess.go')}</Button>}
            <Button onClick={() => answer('private')}>{t(opens ? 'moveAccess.keep' : 'moveAccess.move')}</Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
