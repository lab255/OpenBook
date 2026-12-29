import {STATUS_INK_CLASS, STATUS_DOT_CLASS} from '@/lib/statusStyles';
import {ArrowPathIcon, ArrowTopRightOnSquareIcon, PlusIcon} from '@heroicons/react/24/outline';
import {CheckIcon} from '@radix-ui/react-icons';
import {Trash2} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {SettingsSection} from '@/components/settings/primitives';
import {SignInWaiting} from '@/components/account/SignIn';
import {accountPerson, usePlace, useProgram, useRemoveAccount, useSignOut} from '@/components/account/accountPerson';
import {Monogram} from '@/components/ProfileAvatar';
import {ACCOUNT_DORMANT, ACCOUNT_LEAVE, ACCOUNT_LIST, ACCOUNT_SIGNED_OUT, ACCOUNT_WAY_BACK, PERSON_WRAP} from '@/components/ui/menu-app-classes';
import {cn} from '@/lib/utils';
import {useAccount, usePlatformCapabilities, useTranslation, type AccountStatus} from '@/providers';

/**
 * The multi-account switcher (OB-206): lists every connected account, marks the
 * active one with a live status, and lets the user switch between them, add
 * another, remove one, or sign the active one out — all over the `useAccount()`
 * actions (the provider owns the logic; this is the surface). The single active
 * account's sync details and dashboard link sit below the list.
 *
 * Per Devon's OB-194 note the dormant accounts read as "Signed in" (available),
 * never "syncing": only the active account talks to the server, so only it shows
 * a live status.
 */
export default function AccountSwitcher() {
  const {t} = useTranslation();
  const {
    accounts,
    activeAccountId,
    status,
    lastSyncedAt,
    error,
    accountUrl,
    setActiveAccount,
    addAccount,
    signIn,
    signInPending,
    syncNow,
  } = useAccount();
  const platform = usePlatformCapabilities();
  const {place, title: placeTitle} = usePlace();
  const program = useProgram();
  const remove = useRemoveAccount();
  const signOut = useSignOut();

  const openExternal = (url: string): void => {
    if (platform.account?.openSignIn) platform.account.openSignIn(url);
    else if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener,noreferrer');
  };

  const lastSynced = lastSyncedAt ? new Date(lastSyncedAt).toLocaleString() : t('account.signin.never');
  const multiple = accounts.length > 1;
  const activeNeedsSignIn = accounts.find((account) => account.id === activeAccountId)?.needsSignIn === true;
  const activeIdentityOnly = accounts.find((account) => account.id === activeAccountId)?.identityOnly === true;

  return (
    <>
      <SettingsSection title={t('account.switcher.heading')}>
        <ul className={ACCOUNT_LIST}>
          {accounts.map((acc) => {
            const active = acc.id === activeAccountId;
            const person = accountPerson(acc, t);
            const wayBack = !active && acc.needsSignIn;
            return (
              <li
                key={acc.id}
                data-account-id={acc.id}
                data-active={active ? 'true' : 'false'}
                className={cn(
                  'group flex items-center gap-3 rounded-lg border p-3 transition-colors',
                  active ? 'border-brand/40 bg-brand/5' : 'border-border',
                  wayBack && ACCOUNT_SIGNED_OUT,
                )}
              >
                <button
                  type="button"
                  // The active row's button is a no-op (you're already on it); mark it
                  // aria-disabled and skip the redundant re-activate call.
                  onClick={() => {
                    if (!active) setActiveAccount(acc.id);
                  }}
                  aria-current={active ? 'true' : undefined}
                  aria-disabled={active ? 'true' : undefined}
                  aria-label={active ? person.label : t('account.switcher.switchTo', {name: person.label})}
                  className={cn(
                    'flex min-w-0 flex-1 items-center gap-3 text-left outline-hidden',
                    !active && 'cursor-pointer',
                  )}
                >
                  <Monogram name={person.name} seed={person.seed} className="h-9 w-9 text-xs" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-medium" title={person.name}>{person.name}</span>
                    {person.detail && <span className="truncate text-xs text-muted-foreground" title={person.detail}>{person.detail}</span>}
                  </span>
                  {!wayBack && <StatusPill active={active} status={acc.status} signedOut={acc.needsSignIn} />}
                  {active && <CheckIcon className="h-4 w-4 shrink-0 text-brand" />}
                </button>
                {wayBack && (
                  <div className={ACCOUNT_WAY_BACK}>
                    <StatusPill active={false} status={acc.status} signedOut />
                    {!signInPending && (
                      <Button variant="outline" size="sm" aria-label={t('account.person.signInAgain', {account: person.label})} onClick={signIn}>
                        {t('account.reauth.again')}
                      </Button>
                    )}
                  </div>
                )}
                {/* Only dormant rows get a trash: the active account is left
                    through the button below, so a remove here would be redundant. */}
                {!active && (
                  <button
                    type="button"
                    aria-label={t('account.switcher.removeAccount', {name: person.label})}
                    title={t('common.remove')}
                    onClick={() => void remove(acc)}
                    className="ob-compact flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-colors hover:bg-hover hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {signInPending ? <SignInWaiting /> : (
          <Button variant="outline" size="sm" className="self-start" onClick={addAccount}>
            <PlusIcon className="h-4 w-4" />
            {t('account.switcher.addAnother')}
          </Button>
        )}
        {/* A refused account already has its own box above this list. */}
        {error && !(activeNeedsSignIn && error === t('account.error.rejectedReauth')) && <p className="text-sm text-destructive">{error}</p>}
      </SettingsSection>

      <SettingsSection title={t('account.switcher.activeAccount')}>
        <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">{placeTitle}</dt>
            <dd className="truncate font-medium">{program}</dd>
            {!activeIdentityOnly && (
              <>
                <dt className="text-muted-foreground">{t('account.signin.lastSynced')}</dt>
                <dd className="font-medium">{lastSynced}</dd>
              </>
            )}
          </dl>
          <div className="mt-1 flex flex-wrap gap-2">
            {!activeIdentityOnly && (
              <>
                <Button variant="outline" size="sm" onClick={syncNow} disabled={status === 'syncing' || activeNeedsSignIn}>
                  <ArrowPathIcon className="h-4 w-4" />
                  {t('account.signin.syncNow')}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => openExternal(`${accountUrl}/dashboard`)}>
                  <ArrowTopRightOnSquareIcon className="h-4 w-4" />
                  {t('account.signin.openDashboard')}
                </Button>
              </>
            )}
            {signOut && (
              <Button variant="ghost" size="sm" className={ACCOUNT_LEAVE} onClick={() => void signOut.run()}>
                <span className={PERSON_WRAP}>{signOut.label}</span>
              </Button>
            )}
          </div>
        </div>
      </SettingsSection>

      <SettingsSection>
        <p className="text-xs text-muted-foreground">
          {t(activeIdentityOnly ? 'account.signin.able.whatSyncs' : 'account.signin.whatSyncs')}
        </p>
        {/* An account that was refused is signed out already. */}
        {!activeNeedsSignIn && (
          <p className="text-xs text-muted-foreground">
            {activeIdentityOnly
              ? t('account.signin.able.signOutHint', {here: place})
              : multiple
                ? t('account.switcher.signOutActiveHint', {here: place})
                : t('account.signin.signOutHint', {here: place})}
          </p>
        )}
      </SettingsSection>
    </>
  );
}

/**
 * The right-aligned status chip. The ACTIVE account reflects its live sync
 * status (syncing / needs attention / active); every other account is dormant
 * and reads as "Signed in" — it isn't talking to the server, so it never shows a
 * spinner. One whose sign-in was refused says so either way.
 */
function StatusPill({active, status, signedOut}: {active: boolean; status: AccountStatus; signedOut: boolean}) {
  const {t} = useTranslation();
  if (signedOut) {
    return (
      <span className={cn('flex shrink-0 items-center gap-1.5 text-xs font-medium', STATUS_INK_CLASS.warn)}>
        <span className={cn('h-1.5 w-1.5 rounded-full', STATUS_DOT_CLASS.warn)} />
        {t('account.person.signedOut')}
      </span>
    );
  }
  if (!active && status !== 'error') {
    return (
      <span className={cn('flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground', ACCOUNT_DORMANT)}>
        <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/40" />
        {t('account.switcher.dormant')}
      </span>
    );
  }
  const tone: Record<'syncing' | 'error' | 'live', {dot: string; text: string; label: string}> = {
    syncing: {dot: cn(STATUS_DOT_CLASS.warn, 'animate-pulse'), text: STATUS_INK_CLASS.warn, label: t('account.switcher.syncing')},
    error: {dot: 'bg-destructive', text: 'text-destructive', label: t('account.switcher.error')},
    live: {dot: 'bg-brand', text: 'text-brand', label: t('account.switcher.active')},
  };
  const key: 'syncing' | 'error' | 'live' =
    status === 'syncing' || status === 'connecting' ? 'syncing' : status === 'error' ? 'error' : 'live';
  const {dot, text, label} = tone[key];
  return (
    <span className={cn('flex shrink-0 items-center gap-1.5 text-xs font-medium', text)}>
      <span className={cn('h-1.5 w-1.5 rounded-full', dot)} />
      {label}
    </span>
  );
}
