import {isMacPlatform} from '@/lib/shortcuts';
import {useAccount, useConfirm, usePlatformCapabilities, useTranslation, type ConnectedAccount} from '@/providers';
import {accountAfter} from '@/providers/AccountProvider';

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

/** Signs out the account in use, after saying what that changes. */
export function useSignOut(): () => Promise<void> {
  const {t} = useTranslation();
  const confirm = useConfirm();
  const {accounts, activeAccountId, signOut} = useAccount();
  return async () => {
    const active = accounts.find((account) => account.id === activeAccountId);
    if (!active) return;
    const next = accountAfter(accounts, active.id);
    const ok = await confirm({
      title: t('account.person.signOutTitle', {account: accountPerson(active, t).label}),
      description: [
        t(active.identityOnly ? 'account.person.signOutHere' : 'account.person.signOutSync'),
        next && t('account.person.signOutNext', {account: accountPerson(next, t).label}),
      ].filter(Boolean).join(' '),
      confirmText: t('account.signin.signOut'),
      cancelText: t('common.cancel'),
      returnFocus: document.activeElement,
    });
    if (ok) signOut();
  };
}
