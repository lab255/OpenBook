import {Loader2} from 'lucide-react';
import {AddressWaits, useShareLibrary} from '@/components/AddressWaits';
import {Button} from '@/components/ui/button';
import {useAddressOpens} from '@/lib/addressOpens';
import {isMacPlatform} from '@/lib/shortcuts';
import {useForwarding, useOptionalAccount, useTranslation} from '@/providers';

/** The one step before a page of this computer's library can be shared. */
export function AddressStep({onNotNow}: {onNotNow: () => void}) {
  const {t} = useTranslation();
  const {busy, claimRefusal, signInPending, waitsFor, needsTurn, error} = useForwarding();
  const share = useShareLibrary();
  const account = useOptionalAccount();
  const connected = account?.connected ?? false;
  const waits = !!waitsFor || !!needsTurn;
  const opens = useAddressOpens(t);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="rounded-md bg-muted px-3 py-2.5 text-sm">{t(isMacPlatform ? 'sharePage.needsAddress.mac' : 'sharePage.needsAddress.computer')}</p>
      {waits ? <AddressWaits /> : (
        <>
          {opens.is === 'ok' && !opens.owned && <p className="text-sm text-muted-foreground">{t('sharePage.links')}</p>}
          {opens.is === 'ok' && opens.lines.map((line) => <p key={line} className="text-sm">{line}</p>)}
          {opens.is === 'failed' && <p role="alert" className="text-sm text-destructive">{t('sharePage.cantCheck')}</p>}
          {claimRefusal === 'unverified' && (
            <p className="text-xs text-muted-foreground">
              {t('forwarding.claimRefusedUnverified')}
              {account?.remintIdentity && (
                <>
                  {' '}
                  <button type="button" onClick={() => void account.remintIdentity()} className="font-medium underline underline-offset-2 hover:text-foreground">{t('forwarding.refreshIdentity')}</button>
                </>
              )}
            </p>
          )}
          {claimRefusal === 'issuance-disabled' && <p className="text-xs text-muted-foreground">{t('forwarding.claimRefusedIssuanceDisabled')}</p>}
        </>
      )}
      <div role="status">
        {!waits && !connected && signInPending && <p className="text-sm">{t('sharePage.signingIn')}</p>}
        {claimRefusal === 'claim-failed' && <p className="text-sm text-destructive">{t('forwarding.claimFailed')}</p>}
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" size="sm" onClick={onNotNow}>{t('sharePage.notNow')}</Button>
        {!waits && (opens.is === 'failed' ? <Button size="sm" onClick={opens.again}>{t('access.tryAgain')}</Button> : (
          <Button size="sm" disabled={busy || opens.is !== 'ok'} onClick={() => void share()}>
            {(busy || opens.is !== 'ok') && <Loader2 className="h-4 w-4 animate-spin" />}
            {t(busy ? 'forwarding.registering' : connected ? 'sharePage.turnOn' : 'sharePage.signInTurnOn')}
          </Button>
        ))}
      </div>
    </div>
  );
}
