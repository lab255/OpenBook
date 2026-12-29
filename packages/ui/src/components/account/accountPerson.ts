import {isMacPlatform} from '@/lib/shortcuts';
import {useAccount, useConfirm, usePlatformCapabilities, useTranslation, type ConnectedAccount} from '@/providers';
import {accountAfter} from '@/providers/AccountProvider';
import {useForwarding} from '@/providers/ForwardingProvider';

type Translate = ReturnType<typeof useTranslation>['t'];

export interface AccountPerson {
  /** The person's name, or their address when the account gives no name. */
  name: string;
  /** What tells two accounts of one name apart. Null when `name` already says it. */
  detail: string | null;
  /** How a sentence names the account: by its address where it has one. */
  label: string;
  /** What the avatar's colour follows, so two accounts of one name differ. */
  seed: string;
}

/** Who an account is, in words. It never names a server. */
export function accountPerson(account: ConnectedAccount, t: Translate): AccountPerson {
  const label = account.email ?? account.personName ?? t('account.person.openBookAccount');
  const name = account.personName ?? label;
  const other = account.email === name ? null : account.email;
  const detail = other ?? (account.identityOnly && !account.email ? t('account.switcher.openBookIdentity') : null);
  return {name, detail, label, seed: account.email ?? account.subject ?? account.id};
}

/** The line under a name in a menu: signed out comes first, then the address. */
export function personLine(account: ConnectedAccount, detail: string | null, t: Translate): string | null {
  return account.needsSignIn ? [t('account.person.signedOut'), detail].filter(Boolean).join(' · ') : detail;
}

/** Where the person is, for texts such as "You, on this Mac". */
export function useHere(): 'mac' | 'browser' | 'device' {
  const {account} = usePlatformCapabilities();
  if (!account?.redirectUri) return 'browser';
  return isMacPlatform && !navigator.maxTouchPoints ? 'mac' : 'device';
}

const BROWSERS: Array<[string, RegExp]> = [
  ['Edge', /Edg(?:e|A|iOS)?\//],
  ['Opera', /OPR\//],
  ['Samsung Internet', /SamsungBrowser\//],
  ['Firefox', /(?:Firefox|FxiOS)\//],
  ['Chrome', /(?:Chrome|CriOS)\//],
  ['Safari', /Version\/.*Safari\//],
];

/** What runs OpenBook here, by name. The account service tells devices apart by a
 * number after that name, which says nothing to a person. */
export function useProgram(): string {
  const {deviceName} = useAccount();
  const browser = useHere() === 'browser' && BROWSERS.find(([, agent]) => agent.test(navigator.userAgent))?.[0];
  return browser || deviceName.split(' · ')[0];
}

/** The place inside a sentence ("this browser"), and on its own ("This browser"). */
export function usePlace(): {place: string; title: string} {
  const {t} = useTranslation();
  const place = t(`account.person.place.${useHere()}`);
  return {place, title: place.charAt(0).toUpperCase() + place.slice(1).trimEnd()};
}

/** Takes an account off this device, after saying what that changes. */
export function useRemoveAccount(): (account: ConnectedAccount) => Promise<void> {
  const {t} = useTranslation();
  const confirm = useConfirm();
  const {accounts, activeAccountId, removeAccount} = useAccount();
  const {leavesWeb} = useForwarding();
  const {place} = usePlace();
  return async (account) => {
    const inUse = account.id === activeAccountId;
    const next = inUse && accountAfter(accounts, account.id);
    const name = accountPerson(account, t).label;
    const ok = await confirm({
      title: t('account.switcher.removeConfirmTitle', {name}),
      description: [
        leavesWeb?.(account.id) && t('account.person.signOutWeb'),
        t('account.switcher.removeConfirmBody', {name, here: place}),
        next && !next.needsSignIn && t('account.person.signOutNext', {account: accountPerson(next, t).label}),
      ].filter(Boolean).join(' '),
      confirmText: t('common.remove'),
      cancelText: t('common.cancel'),
      destructive: true,
      returnFocus: document.activeElement,
    });
    if (ok) removeAccount(account.id);
  };
}

/** The way to leave the account in use, by name. One that was refused is signed out
 * already, so it is removed. */
export function useSignOut(): {label: string; run: () => Promise<void>} | null {
  const {t} = useTranslation();
  const confirm = useConfirm();
  const remove = useRemoveAccount();
  const {accounts, activeAccountId, signOut} = useAccount();
  const {leavesWeb} = useForwarding();
  const active = accounts.find((account) => account.id === activeAccountId);
  if (!active) return null;
  const label = accountPerson(active, t).label;
  if (active.needsSignIn) return {label: t('account.switcher.removeAccount', {name: label}), run: () => remove(active)};
  const run = async (): Promise<void> => {
    const next = accountAfter(accounts, active.id);
    const ok = await confirm({
      title: t('account.person.signOutTitle', {account: label}),
      description: [
        leavesWeb?.(active.id) && t('account.person.signOutWeb'),
        t(active.identityOnly ? 'account.person.signOutHere' : 'account.person.signOutSync'),
        next && !next.needsSignIn && t('account.person.signOutNext', {account: accountPerson(next, t).label}),
      ].filter(Boolean).join(' '),
      confirmText: t('account.signin.signOut'),
      cancelText: t('common.cancel'),
      returnFocus: document.activeElement,
    });
    if (ok) signOut(active.id); // the one the question named, whichever is in use by now
  };
  return {label: t('account.person.signOutOf', {account: label}), run};
}
