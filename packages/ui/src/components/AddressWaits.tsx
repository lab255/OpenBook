import {useForwarding, useOptionalAccount, useTranslation} from '@/providers';
import {Button} from '@/components/ui/button';
import {isMacPlatform} from '@/lib/shortcuts';

/** Why the web address is off although it is turned on, and the way back: another account
 *  than the ones that can serve it now. `canSwitch`: the switch for it is beside this. */
export function AddressWaits({canSwitch = false}: {canSwitch?: boolean}) {
  const {t} = useTranslation();
  const {waitsFor, signInPending} = useForwarding();
  const account = useOptionalAccount();
  if (__OB_SAFE_EXPORT_VIEWER__ || !waitsFor) return null;
  const {reason, account: name} = waitsFor;
  const inUse = account?.connected
    ? account.accounts.find((one) => one.id === account.activeAccountId && one.id !== waitsFor.id && !one.identityOnly)
    : undefined;
  const toggle = t('forwarding.toggle');
  const why = reason === 'switch' ? t('forwarding.waitsToSwitch', {account: name ?? ''})
    : reason === 'noAddress' ? t('forwarding.waitsNoAddress', {account: name ?? ''})
      : name ? t('forwarding.waitsForAccount', {account: name})
        : t('forwarding.waitsForOwner', {here: t(isMacPlatform ? 'forwarding.waitsHere.mac' : 'forwarding.waitsHere.computer')});
  const instead = !canSwitch ? null
    : inUse ? t('forwarding.waitsInstead', {account: inUse.email ?? inUse.name, toggle})
      : reason === 'noAddress' ? t('forwarding.waitsOther', {toggle}) : null;
  const action = !account || signInPending || account.signInPending ? null
    : reason === 'switch' && waitsFor.id ? {label: t('forwarding.waitsSwitchTo', {account: name ?? ''}), run: () => account.setActiveAccount(waitsFor.id!)}
      : reason === 'signIn' && name ? {label: t('forwarding.waitsSignIn', {account: name}), run: account.signIn}
        : {label: t('forwarding.waitsAdd'), run: account.signIn};
  return (
    <div role="status" className="flex flex-col items-start gap-2 text-sm">
      <p className="w-full break-words">{why}</p>
      {instead && <p className="w-full break-words text-xs text-muted-foreground">{instead}</p>}
      {action && (
        <Button variant="outline" size="sm" className="max-w-full" onClick={action.run}>
          <span className="truncate">{action.label}</span>
        </Button>
      )}
    </div>
  );
}
