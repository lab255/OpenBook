import {Link2, Loader2} from 'lucide-react';
import type {PageAcl, SharingStop} from '@book.dev/sdk';
import {Button} from '@/components/ui/button';
import {databaseRows} from '@/lib/networkAudience';
import {useTranslation} from '@/providers';
import {Line} from './Line';
import {personName} from './words';

/** How many people the list names before "and 3 more people". */
const NAMED = 5;

/** Asked before a page is no longer shared: all that ends, and who can open it after that. */
export function StopSharing({stop, owned, grants, form, busy, error, onCancel, onGo}: {
  stop: SharingStop;
  /** Until the library has an owner, nothing here decides who can open the page. */
  owned: boolean;
  grants: PageAcl[];
  /** Whether the page itself has a form for others. */
  form: boolean;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onGo: () => void;
}) {
  const {t, locale} = useTranslation();
  const comma = locale === 'ja' || locale === 'zh' ? '、' : ', ';
  const more = (n: number) => t(n === 1 ? 'sharePage.andOne' : 'sharePage.andMore', {n});
  const {pages, rows} = stop.under;
  const under = [pages > 0 && t(pages === 1 ? 'sharePage.underOne' : 'sharePage.underMany', {n: pages}), rows > 0 && databaseRows(t, rows)].filter(Boolean).join(comma);
  const above = [...stop.above.names, ...(stop.above.more > 0 ? [more(stop.above.more)] : [])];
  const after = {
    restricted: 'sharePage.afterNobody', members: stop.usual ? 'sharePage.afterMembersUsual' : 'sharePage.afterMembers', authenticated: 'sharePage.afterAccounts', public: 'sharePage.afterAnyone',
  } as const;
  const notes = [
    t(owned ? after[stop.visibility] : 'share.unclaimedNotice'),
    stop.stay > 0 && t(stop.stay === 1 ? 'sharePage.stayOne' : 'sharePage.stayMany', {n: stop.stay}),
    form && stop.ends === 'public' && t('sharePage.formStops'),
    stop.forms > 0 && t('sharePage.formLinks'),
    stop.you && t('sharePage.notYou'),
  ].filter((note) => note !== false && note !== undefined);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p id="share-stop-ends" className="text-sm">{t('sharePage.ends')}</p>
      <ul aria-labelledby="share-stop-ends" className="flex flex-col">
        {stop.ends === 'public' && <Line mark={<Link2 className="h-4 w-4" />} name={t('sharePage.endsLink')} note={t('sharePage.endsLinkNote')} />}
        {(stop.ends === 'authenticated' || stop.ends === 'members') && <Line mark="…" name={t(stop.ends === 'members' ? 'sharePage.members' : 'sharePage.accounts')} note={t('sharePage.endsScopeNote')} />}
        {grants.slice(0, NAMED).map((grant) => <Line key={personName(grant)} name={personName(grant)} note={t(grant.level === 'write' ? 'share.levelWrite' : 'share.levelRead')} />)}
        {grants.length > NAMED && <Line mark={`+${grants.length - NAMED}`} name={more(grants.length - NAMED)} />}
        {above.length > 0 && <Line mark={stop.above.names.length + stop.above.more} name={t('sharePage.endsAbove')} note={above.join(comma)} />}
        {under && <Line mark={pages + rows} name={under} note={t('sharePage.endsUnder')} />}
      </ul>
      <div className="flex flex-col gap-1.5 rounded-md bg-muted px-3 py-2.5 text-sm">
        {notes.map((note) => <p key={note} className="break-words">{note}</p>)}
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {/* The safe answer has the keyboard first. */}
        <Button autoFocus variant="outline" size="sm" onClick={onCancel}>{t('common.cancel')}</Button>
        <Button variant="destructive" size="sm" disabled={busy} onClick={onGo}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {t('sharePage.stop')}
        </Button>
      </div>
    </div>
  );
}
