import {Button} from '@/components/ui/button';
import {SettingsScreen, SettingsSection} from '@/components/settings/primitives';
import AccountSwitcher from '@/components/settings/AccountSwitcher';
import SignInWaiting, {ManualCodeEntry} from '@/components/settings/SignInWaiting';
import {useAccount, useTranslation} from '@/providers';

/**
 * Account & sync: connect this device to account.book.pub (the deep-link OAuth
 * flow) and mirror preferences + the library list there. The data server is
 * untouched — only settings sync through the account service.
 *
 * With no account connected this is the sign-in surface; once at least one is
 * connected it hands off to {@link AccountSwitcher} — the multi-account list
 * (switch / add / remove / sign out) introduced in OB-206.
 */
export default function AccountSettings() {
  const {t} = useTranslation();
  const {accounts, activeAccountId, error, signIn, submitCode, signInPending, identityExpired, syncNow, ableMode} = useAccount();
  const signin = ableMode ? 'account.signin.able' as const : 'account.signin' as const;
  const refused = accounts.find((account) => account.id === activeAccountId && account.needsSignIn);

  return (
    <SettingsScreen title={t('account.signin.title')} description={t(`${signin}.description`)} scope="account">
      {/* The account in use was refused. It stays in use until the person signs in
          again or picks another one. */}
      {refused && !signInPending && (
        <SettingsSection>
          <div className="flex flex-col items-start gap-2 rounded-lg border border-border p-4">
            <p className="text-sm font-medium">{t('account.reauth.again')}</p>
            <p className="text-sm text-muted-foreground">{t('account.reauth.againBody', {name: refused.name})}</p>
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
          {signInPending ? (
            <SignInWaiting />
          ) : (
            <Button variant="outline" size="sm" className="w-full truncate sm:w-auto" onClick={signIn}>
              {t(`${signin}.signInButton`)}
            </Button>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
          {!ableMode && !signInPending && <ManualCodeEntry onSubmit={submitCode} />}
          <p className="text-xs text-muted-foreground">{t(`${signin}.whatSyncs`)}</p>
        </SettingsSection>
      ) : (
        <AccountSwitcher />
      )}
    </SettingsScreen>
  );
}
