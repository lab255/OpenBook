import {useForwarding, useOptionalAccount, useTranslation} from '@/providers';
import {Button} from '@/components/ui/button';

/** Why the web address is off although it is turned on, and the way back: the account it
 *  belongs to isn't signed in here. `canSwitch`: the switch for it is beside this. */
export function AddressWaits({canSwitch = false}: {canSwitch?: boolean}) {
  const {t} = useTranslation();
  const {waitsFor, signInPending} = useForwarding();
  const account = useOptionalAccount();
  if (__OB_SAFE_EXPORT_VIEWER__ || !waitsFor) return null;
  const inUse = account?.connected ? account.accounts.find((one) => one.id === account.activeAccountId) : undefined;
  return (
    <div role="status" className="flex flex-col items-start gap-2 text-sm">
      <p className="w-full break-words">
        {waitsFor.account ? t('forwarding.waitsForAccount', {account: waitsFor.account}) : t('forwarding.waitsForOwner')}
      </p>
      {canSwitch && inUse && (
        <p className="w-full break-words text-xs text-muted-foreground">
          {t('forwarding.waitsSwitch', {account: inUse.email ?? inUse.name})}
        </p>
      )}
      {account && !signInPending && !account.signInPending && (
        <Button variant="outline" size="sm" onClick={account.signIn}>{t('forwarding.signIn')}</Button>
      )}
    </div>
  );
}
