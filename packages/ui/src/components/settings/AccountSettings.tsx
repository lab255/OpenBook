import {Button} from '@/components/ui/button';
import {SettingsScreen, SettingsSection} from '@/components/settings/primitives';
import AccountSwitcher from '@/components/settings/AccountSwitcher';
import SignIn from '@/components/account/SignIn';
import {accountPerson} from '@/components/account/accountPerson';
import {PERSON_WRAP} from '@/components/ui/menu-app-classes';
import {cn} from '@/lib/utils';
import {useAccount, useTranslation} from '@/providers';

/**
 * The OpenBook account: sign this device in and mirror preferences + the library
 * list there. The data server is untouched — only settings sync through the account
 * service. The page says what works without an account before it offers one.
 *
 * With no account connected this is the sign-in surface; once at least one is
 * connected it hands off to {@link AccountSwitcher} — the multi-account list
 * (switch / add / remove / sign out) introduced in OB-206.
 */
export default function AccountSettings() {
  const {t} = useTranslation();
  const {accounts, activeAccountId, error, signIn, signInPending, identityExpired, syncNow, ableMode} = useAccount();
  const signin = ableMode ? 'account.signin.able' as const : 'account.signin' as const;
  const refused = accounts.find((account) => account.id === activeAccountId && account.needsSignIn);

  return (
    <SettingsScreen title={t('account.signin.title')} description={accounts.length === 0 ? t(`${signin}.description`) : undefined}>
      {/* The account in use was refused. It stays in use until the person signs in
          again or picks another one. */}
      {refused && !signInPending && (
        <SettingsSection>
          <div className="flex flex-col items-start gap-2 rounded-lg border border-border p-4">
            <p className={cn(PERSON_WRAP, 'text-sm font-medium')}>{t('account.reauth.signedOut', {account: accountPerson(refused, t).label})}</p>
            <p className="text-sm text-muted-foreground">{t('account.reauth.againBody')}</p>
            <Button size="sm" onClick={signIn}>{t('account.reauth.again')}</Button>
          </div>
        </SettingsSection>
      )}
      {/* The identity lapsed for another reason, such as no connection. `syncNow`
          tries again; a sign-in that is then refused shows the box above. */}
      {!refused && identityExpired && accounts.length > 0 && (
        <SettingsSection>
          <div className="flex flex-col items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-4">
            <p className="text-sm font-medium">{t('account.reauth.title')}</p>
            <p className="text-sm text-muted-foreground">{t('account.reauth.body')}</p>
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button variant="outline" size="sm" onClick={syncNow}>
              {t('account.reauth.reconnect')}
            </Button>
          </div>
        </SettingsSection>
      )}
      {accounts.length === 0 ? (
        <SettingsSection>
          <SignIn />
          {ableMode ? <p className="text-xs text-muted-foreground">{t('account.signin.able.whatSyncs')}</p> : <WithAndWithout />}
        </SettingsSection>
      ) : (
        <AccountSwitcher />
      )}
    </SettingsScreen>
  );
}

/** What works anyway, beside what an account adds. */
function WithAndWithout() {
  const {t} = useTranslation();
  const lists = [
    ['account.person.without', ['account.person.withoutWrite', 'account.person.withoutOffline', 'account.person.withoutFiles']],
    ['account.person.with', ['account.person.withSync', 'account.person.withName', 'account.person.withAddress']],
  ] as const;
  return (
    <div className="mt-4 grid gap-4 sm:grid-cols-2">
      {lists.map(([title, items]) => (
        <div key={title}>
          <h4 className="text-sm font-medium">{t(title)}</h4>
          <ul className="mt-1 flex flex-col gap-1 text-sm text-muted-foreground">
            {items.map((item) => <li key={item}>{t(item)}</li>)}
          </ul>
        </div>
      ))}
    </div>
  );
}
