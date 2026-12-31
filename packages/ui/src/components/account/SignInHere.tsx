import {useEffect, useState} from 'react';
import {isThisComputer} from '@book.dev/sdk';
import {accountPerson} from './accountPerson';
import {isSignedOut} from '@/components/settings/adminGate';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {useData} from '@/data';
import {useLibraryClosed} from '@/lib/libraryClosed';
import {useNetworkViewOnly} from '@/lib/networkView';
import {useAccount, useTranslation} from '@/providers';
import {libraryHostLabel} from '@/providers/LibraryProvider';

/** Without encryption, and not only inside this computer. */
function isReadableOnTheWay(server: string): boolean {
  const {protocol, hostname} = new URL(server);
  return protocol === 'http:' && !isThisComputer(hostname);
}

/** Whether the person is only a visitor here and can change that. False where the library
 *  takes no sign-in at all. */
export function useVisits(): boolean {
  const {visit} = useAccount();
  const viewOnly = useNetworkViewOnly();
  return visit !== null && !viewOnly;
}

/**
 * Asks a person whether the open library may have their sign-in, where that is up to them:
 * the account service has no name for the library, so the sign-in would be good at others
 * too. The library has opened without one before this asks. “Not now” leaves it at that, and
 * the account menu asks again.
 */
export default function SignInHere() {
  const {t} = useTranslation();
  const client = useData();
  const {visit, answerVisit, accounts, activeAccountId} = useAccount();
  const visits = useVisits();
  const {refusal} = useLibraryClosed();
  // A server that can't be reached, or is no library, needs nobody's sign-in.
  const [answers, setAnswers] = useState(false);
  const asks = visit !== null && !visit.declined;
  useEffect(() => {
    if (!asks) return;
    let over = false;
    const heard = (does: boolean) => { if (!over) setAnswers(does); };
    client.getInstanceInfo().then((info) => heard(!!info.you), (error: unknown) => heard(isSignedOut(error)));
    return () => { over = true; };
  }, [asks, client]);

  const account = accounts.find((one) => one.id === activeAccountId);
  if (!visit || !account) return null;
  const answer = (yes: boolean) => answerVisit(visit, yes);
  return (
    <Dialog open={asks && answers && visits && refusal === null} onOpenChange={(open) => { if (!open) answer(false); }}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t('signInHere.question', {name: accountPerson(account, t).name})}</DialogTitle>
          <DialogDescription>
            <span className="mb-2 block break-all font-medium text-foreground">{libraryHostLabel(visit.server)}</span>
            {t('signInHere.trust')}
            {isReadableOnTheWay(visit.server) && ` ${t('signInHere.unencrypted')}`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => answer(false)}>{t('signInHere.notNow')}</Button>
          <Button onClick={() => answer(true)}>{t('signInHere.signIn')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
