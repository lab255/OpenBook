import {settingsFocus} from '@/components/ui/dialog-focus';
import {Fragment, useRef, useState} from 'react';
import {Check, CircleUser, Info, LogIn, LogOut, Moon, Plus, Sun, SunMoon, UserPen} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {Button} from '@/components/ui/button';
import AboutDialog from '@/components/AboutDialog';
import SelfLine from '@/components/account/SelfLine';
import {useVisits} from '@/components/account/SignInHere';
import {accountPerson, personLine, useSignOut} from '@/components/account/accountPerson';
import {Monogram, ProfileAvatar} from '@/components/ProfileAvatar';
import {MENU_WIDTH_SM} from '@/components/ui/menu-components';
import {
  PERSON_ACTION, PERSON_AVATAR, PERSON_DETAIL, PERSON_FOOT, PERSON_LIST, PERSON_MENU, PERSON_NAME, PERSON_ROW, PERSON_TEXT, PERSON_WRAP,
} from '@/components/ui/menu-app-classes';
import {useAccount, useHud, usePlatformCapabilities, usePreferences, useTheme, useTranslation, type ColorMode} from '@/providers';

/**
 * The sidebar footer is the user: avatar, name and account, opening a small menu.
 * It lists the accounts on this device, switches between them and signs out, and
 * leads to the account's settings, the profile, the color mode and About.
 */
export default function ProfileMenu() {
  const {t} = useTranslation();
  const {setHud} = useHud();
  const {mode, setMode} = useTheme();
  const {accounts, activeAccountId, setActiveAccount, signIn, signInPending, askVisit} = useAccount();
  const visits = useVisits();
  const {profile} = usePreferences().preferences;
  const signOut = useSignOut();
  const {servedSameOrigin} = usePlatformCapabilities();
  const trigger = useRef<HTMLButtonElement>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const ModeIcon = mode === 'light' ? Sun : mode === 'dark' ? Moon : SunMoon;

  // The sidecar-served LAN UI (STAB-9) renders for a network guest, not the
  // owner: the footer's "Anonymous" identity is meaningless to them and its
  // "Edit profile" writes the host's shared preferences. Account sign-in can't
  // complete over a plain-LAN origin either, so drop the whole account footer.
  // SideNav also omits the surrounding bordered strip in this mode.
  if (servedSameOrigin) return null;

  const openSettings = (tab: 'profile' | 'signin'): void => {
    settingsFocus.remember(trigger.current);
    setHud((draft) => {
      draft.settings.open = true;
      draft.settings.tab = tab;
      return draft;
    });
  };
  // A browser opens a window only while it handles the press itself, so signing in
  // starts at once. Settings then shows the wait, with its way out.
  const startSignIn = (): void => {
    if (!signInPending) signIn();
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={trigger} variant="ghost" className={PERSON_FOOT} data-profile-menu>
            <SelfLine avatar={PERSON_AVATAR} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="top" className={PERSON_MENU}>
          {accounts.length === 0 ? (
            <DropdownMenuItem onSelectAfterClose={() => openSettings('signin')}>
              <LogIn className="mr-2 h-4 w-4" />
              {t('account.person.signIn')}
            </DropdownMenuItem>
          ) : (
            <>
              <DropdownMenuGroup className={PERSON_LIST} aria-label={t('account.switcher.heading')}>
                {accounts.map((account) => {
                  const person = accountPerson(account, t);
                  const line = personLine(account, person.detail, t);
                  const inUse = account.id === activeAccountId;
                  // Only the account in use has its own picture here; the others' stays with their settings.
                  const ownPicture = inUse && (profile.avatarImage || profile.avatar);
                  return (
                    <Fragment key={account.id}>
                      <DropdownMenuItem
                        role="menuitemradio"
                        aria-checked={inUse}
                        className={PERSON_ROW}
                        data-menu-account={account.id}
                        onSelect={() => { if (!inUse) setActiveAccount(account.id); }}
                      >
                        {ownPicture
                          ? <ProfileAvatar profile={profile} className={PERSON_AVATAR} />
                          : <Monogram name={person.name} seed={person.seed} className={PERSON_AVATAR} />}
                        <span className={PERSON_TEXT}>
                          <span className={PERSON_NAME} title={person.name}>{person.name}</span>
                          {line && <span className={PERSON_DETAIL} title={line}>{line}</span>}
                        </span>
                        {inUse && <Check className="ml-auto h-4 w-4" />}
                      </DropdownMenuItem>
                      {account.needsSignIn && (
                        <DropdownMenuItem
                          className={PERSON_ACTION}
                          aria-label={t('account.person.signInAgain', {account: person.label})}
                          onSelect={startSignIn}
                          onSelectAfterClose={() => openSettings('signin')}
                        >
                          {t('account.reauth.again')}
                        </DropdownMenuItem>
                      )}
                    </Fragment>
                  );
                })}
              </DropdownMenuGroup>
              {/* A list that scrolls is cut through a row, so it needs an edge. */}
              {accounts.length > 5 && <DropdownMenuSeparator />}
              {visits && (
                <DropdownMenuItem onSelectAfterClose={askVisit}>
                  <LogIn className="mr-2 h-4 w-4" />
                  {t('signInHere.menu')}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={startSignIn} onSelectAfterClose={() => openSettings('signin')}>
                <Plus className="mr-2 h-4 w-4" />
                {t('account.switcher.addAnother')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelectAfterClose={() => openSettings('signin')}>
                <CircleUser className="mr-2 h-4 w-4" />
                {t('account.person.accountSettings')}
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuItem onSelectAfterClose={() => openSettings('profile')}>
            <UserPen className="mr-2 h-4 w-4" />
            {t('profile.editProfile')}
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <ModeIcon className="mr-2 h-4 w-4" />
              {t('appearance.colorMode')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className={MENU_WIDTH_SM}>
              <DropdownMenuRadioGroup value={mode} onValueChange={(v) => setMode(v as ColorMode)}>
                <DropdownMenuRadioItem value="light">{t('appearance.light')}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="dark">{t('appearance.dark')}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="system">{t('appearance.system')}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem onSelectAfterClose={() => setAboutOpen(true)}>
            <Info className="mr-2 h-4 w-4" />
            {t('profile.aboutApp')}
          </DropdownMenuItem>
          {signOut && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelectAfterClose={() => {
                // The dialog gives focus back to where it was when it opened.
                trigger.current?.focus();
                void signOut.run();
              }}>
                <LogOut className="mr-2 h-4 w-4" />
                <span className={PERSON_WRAP}>{signOut.label}</span>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <AboutDialog opener={trigger} open={aboutOpen} onOpenChange={setAboutOpen} />
    </>
  );
}
