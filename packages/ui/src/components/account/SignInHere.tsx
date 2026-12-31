import {useEffect, useState} from 'react';
import type {DataClient} from '@book.dev/sdk';
import {accountPerson} from './accountPerson';
import {isSignedOut} from '@/components/settings/adminGate';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {useData} from '@/data';
import {useLibraryClosed} from '@/lib/libraryClosed';
import {useNetworkViewOnly} from '@/lib/networkView';
import {isReadableOnTheWay} from '@/lib/signInServers';
import {useAccount, useHud, useNavigation, useTranslation} from '@/providers';
import type {Visit} from '@/providers/AccountProvider';
import {libraryHostLabel} from '@/providers/LibraryProvider';

/** Whether the person is only a visitor here and can change that. False where the library
 *  takes no sign-in at all. */
export function useVisits(): boolean {
  const {visit} = useAccount();
  const viewOnly = useNetworkViewOnly();
  return visit !== null && !viewOnly;
}

/** What the library said when it was asked without a sign-in: that somebody can sign in, that
 *  it wants an access token first, or neither. */
type Wants = 'signIn' | 'key' | null;

/** Asked before it looks at who somebody is, a server that wants a token says only this. */
const wantsKey = (error: unknown): boolean => error instanceof Error && /\(401\b[^)]*\): unauthorized$/.test(error.message);

/**
 * Asks a person whether the open library may have their sign-in, where that is up to them:
 * the account service has no name for the library, so the sign-in would be good at others
 * too. The library has opened without one before this asks. “Not now” leaves it at that, and
 * the account menu asks again. A sign-in is of no use where the access token is missing, so
 * this points to that instead.
 */
export default function SignInHere() {
  const {t} = useTranslation();
  const client = useData();
  const {setHud} = useHud();
  const {loading, error, retryInitialLoad} = useNavigation();
  const {visit, answerVisit, accounts, activeAccountId} = useAccount();
  const visits = useVisits();
  const {refusal} = useLibraryClosed();
  const [said, setSaid] = useState<{client: DataClient; wants: Wants} | null>(null);
  const [leftAt, setLeftAt] = useState<Visit | null>(null);
  // A server that can't be reached, or is no library, needs nobody's sign-in. It is asked
  // again when the library loads again, and each time the person asks: `visit` is new then.
  useEffect(() => {
    if (!visit || visit.declined || loading) return;
    let over = false;
    const heard = (wants: Wants) => { if (!over) setSaid({client, wants}); };
    client.getInstanceInfo().then(
      (info) => heard(info.you ? 'signIn' : null),
      (reason: unknown) => heard(wantsKey(reason) ? 'key' : isSignedOut(reason) ? 'signIn' : null),
    );
    return () => { over = true; };
  }, [visit, loading, client]);

  const account = accounts.find((one) => one.id === activeAccountId);
  if (!visit || !account) return null;
  const wants = said?.client === client ? said.wants : null;
  const asks = !visit.declined && visits && refusal === null;
  const host = <span className="mb-2 block break-all font-medium text-foreground">{libraryHostLabel(visit.server)}</span>;
  const answer = (yes: boolean) => {
    answerVisit(visit, yes);
    if (yes && error) retryInitialLoad(); // it couldn't be reached before, and now it answers
  };
  const leave = () => setLeftAt(visit); // says nothing about whether they trust the server
  const openSettings = () => {
    leave();
    setHud((draft) => {
      draft.settings.open = true;
      draft.settings.tab = 'libraries';
      return draft;
    });
  };
  return (
    <>
      <Dialog open={asks && wants === 'signIn'} onOpenChange={(open) => { if (!open) answer(false); }}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t('signInHere.question', {name: accountPerson(account, t).name})}</DialogTitle>
            <DialogDescription>
              {host}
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
      <Dialog open={asks && wants === 'key' && leftAt !== visit} onOpenChange={(open) => { if (!open) leave(); }}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t('signInHere.keyTitle')}</DialogTitle>
            <DialogDescription>{host}{t('signInHere.keyText')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={leave}>{t('signInHere.notNow')}</Button>
            <Button onClick={openSettings}>{t('signInHere.openSettings')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
