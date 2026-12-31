import {UserRound} from 'lucide-react';
import {Button} from '@/components/ui/button';
import CentredNotice from '@/components/CentredNotice';
import {useVisitHere} from '@/components/account/visits';
import {useOptionalAccount, useTranslation} from '@/providers';
import {libraryHostLabel, useLibrary} from '@/providers/LibraryProvider';

/** Stands in for the start page while the sign-in the app opened with isn't there: what a
 *  visitor sees says nothing about the person's own pages. The page opens by itself when the
 *  sign-in arrives. Where none will come by itself, it says that they are signed out, or that
 *  they are only a visitor until they agree to sign in here. */
export default function WaitingForSignIn() {
  const {t} = useTranslation();
  const {library} = useLibrary();
  const account = useOptionalAccount();
  const visit = useVisitHere();
  if (account && visit) {
    return (
      <CentredNotice icon={<UserRound className="h-6 w-6" aria-hidden />} title={t('signInHere.title')} text={t('signInHere.text')} detail={libraryHostLabel(visit.server)}>
        <Button variant="outline" onClick={account.askVisit}>{t('signInHere.signIn')}</Button>
      </CentredNotice>
    );
  }
  const refused = account?.accounts.some((one) => one.id === account.activeAccountId && one.needsSignIn);
  const again = refused || !account?.token; // else the sign-in is good, and only the answer is missing

  return (
    <CentredNotice icon={<UserRound className="h-6 w-6" aria-hidden />} title={t(again ? 'signInWait.outTitle' : 'signInWait.title')} text={t(again ? 'signInWait.outText' : 'signInWait.text')} detail={library.serverUrl && libraryHostLabel(library.serverUrl)}>
      {account && (
        <Button variant="outline" disabled={account.signInPending} onClick={again ? account.signIn : account.syncNow}>
          {t(again ? 'account.reauth.again' : 'account.reauth.reconnect')}
        </Button>
      )}
    </CentredNotice>
  );
}
