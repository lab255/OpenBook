import {useConfirm, useForwarding, useOptionalAccount, useTranslation} from '@/providers';
import {Button} from '@/components/ui/button';
import {isMacPlatform} from '@/lib/shortcuts';

/** Why the web address is off although it is turned on, and the way back: another account
 *  than the ones that can serve it now. `canSwitch`: the switch for it is beside this. */
export function AddressWaits({canSwitch = false}: {canSwitch?: boolean}) {
  const {t} = useTranslation();
  const {waitsFor, signInPending, ownedByOther, needsTurn} = useForwarding();
  const account = useOptionalAccount();
  if (__OB_SAFE_EXPORT_VIEWER__) return null;
  const toggle = t('forwarding.toggle');
  const active = account?.accounts.find((one) => one.id === account.activeAccountId);
  if (!waitsFor && needsTurn) {
    if (!active || active.identityOnly) return <Box why={t('forwarding.waitsOther', {toggle})} instead={null} action={null} />;
    // To the account in use it is somebody else's library only if that is certain.
    const moves = needsTurn.owner && active.subject && needsTurn.owner !== active.subject;
    return <Box why={t(moves ? 'forwarding.ownedMove' : 'forwarding.turnWith', {account: active.email ?? active.name, toggle})} instead={null} action={null} />;
  }
  if (!waitsFor) {
    if (!ownedByOther) return null;
    const {id, pending} = ownedByOther;
    const own = {account: ownedByOther.account, toggle};
    const why = t('forwarding.ownedByOther', own);
    // Without confirmed identities nothing can move the library.
    if (!account || account.identityIssuance === 'unconfigured') return <Box why={why} instead={null} action={null} />;
    return active?.id === id ? (
      <Box
        why={why}
        instead={t(pending ? 'forwarding.ownedConfirm' : 'forwarding.ownedOffOn', own)}
        action={pending ? {label: t('forwarding.checkAgain'), run: () => void account.identityHere.remint()} : null}
      />
    ) : (
      <Box
        why={why}
        instead={t(pending ? 'forwarding.ownedSwitch' : 'forwarding.ownedSwitchOffOn', own)}
        action={{label: t('forwarding.waitsSwitchTo', own), run: () => account.setActiveAccount(id)}}
      />
    );
  }
  const {reason, account: name} = waitsFor;
  const inUse = account?.connected
    ? account.accounts.find((one) => one.id === account.activeAccountId && one.id !== waitsFor.id && !one.identityOnly)
    : undefined;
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
  return <Box why={why} instead={instead} action={action} />;
}

function Box({why, instead, action}: {why: string; instead: string | null; action: {label: string; run: () => void} | null}) {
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

/** Says which library a setting of this device is about while another one is open. */
export function HereOnly() {
  const {t} = useTranslation();
  const {otherLibrary} = useForwarding();
  if (__OB_SAFE_EXPORT_VIEWER__ || !otherLibrary) return null;
  return <p className="text-sm">{t(isMacPlatform ? 'forwarding.hereOnly.mac' : 'forwarding.hereOnly.computer')}</p>;
}

/** Turns the web address on. Asks first if the library would leave another owner. `stillSo` has
 *  the last word, right before it is turned on, also after signing in for it. */
export function useShareLibrary(): (stillSo?: () => Promise<boolean>) => Promise<void> {
  const {t} = useTranslation();
  const {enable, otherLibrary} = useForwarding();
  const confirm = useConfirm();
  return (stillSo) => enable((account) => confirm({
    title: t(!otherLibrary ? 'forwarding.moveTitle' : isMacPlatform ? 'forwarding.moveTitleHere.mac' : 'forwarding.moveTitleHere.computer', {account}),
    description: t('forwarding.moveBody', {account}),
    confirmText: t('forwarding.move'),
    cancelText: t('common.cancel'),
  }), stillSo);
}
