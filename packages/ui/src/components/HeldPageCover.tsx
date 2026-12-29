import {UserRound} from 'lucide-react';
import {Button} from '@/components/ui/button';
import CentredNotice from '@/components/CentredNotice';
import {accountPerson} from '@/components/account/accountPerson';
import {useOptionalAccount, useTranslation} from '@/providers';
import {useLastPerson} from '@/lib/person';

/** Stands in for a page with unsaved text of somebody else, until the library says that who
 *  is here now can open it. It tells nothing about the page. */
export default function HeldPageCover({typedBy, onDiscard}: {typedBy: string; onDiscard: (whose?: string) => void}) {
  const {t} = useTranslation();
  const account = useOptionalAccount();
  const person = useLastPerson();
  const author = account?.accounts.find(({subject}) => subject === typedBy);
  const whose = author && accountPerson(author, t).label;
  return (
    <CentredNotice icon={<UserRound className="h-6 w-6" aria-hidden />} title={whose ? t('unsaved.coverTitleBy', {name: whose}) : t('unsaved.coverTitle')} text={t('unsaved.coverText')}>
      <div className="flex flex-col items-center gap-2">
        {account && (author && author.id !== account.activeAccountId
          ? <Button variant="outline" onClick={() => account.setActiveAccount(author.id)}>{t('account.switcher.switchTo', {name: whose!})}</Button>
          : person === null && <Button variant="outline" disabled={account.signInPending} onClick={account.signIn}>{t('account.reauth.again')}</Button>)}
        <Button variant="ghost" onClick={() => onDiscard(whose)}>{t('unsaved.discardChanges')}</Button>
      </div>
    </CentredNotice>
  );
}
