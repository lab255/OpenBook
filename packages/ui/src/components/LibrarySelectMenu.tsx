import {settingsFocus} from '@/components/ui/dialog-focus';
import {useEffect, useRef, useState} from 'react';
import {getServerUrlOverride, setServerUrlOverride, isMixedContentBlocked} from '@book.dev/sdk';
import {libraryAnswers, opensInBrowser} from '@/lib/libraryAddress';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {MenuRowButton} from '@/components/ui/menu-row-button';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import LibraryInfo from '@/components/LibraryInfo';
import {IconPicker} from '@/components/IconPicker';
import {ChevronUpDownIcon, Cog6ToothIcon, PlusIcon} from '@heroicons/react/24/outline';
import {CheckIcon, GlobeIcon} from '@radix-ui/react-icons';
import {AppWindow, Trash2, Cloud} from 'lucide-react';
import {LibraryStatusDot} from '@/components/LibraryStatusDot';
import {useListedLibraries} from '@/components/LibraryNames';
import {useHereName, useLibraryLabel} from '@/lib/libraryName';
import {inAppWindow} from '@/lib/inAppWindow';
import {hasOwnWindow, useOpenLibraryWindow, useWindowLibraries} from '@/lib/libraryWindows';
import {useRemoveLibrary} from '@/lib/removedLibraries';
import {isOwnSite, withHttps} from '@/lib/ownSite';
import {cn} from '@/lib/utils';
import {
  usePlatformCapabilities,
  useTranslation,
  useLibrary,
  useHud,
  useOptionalAccount,
  isSafeServerUrl,
  libraryHostLabel,
  type Library,
} from '@/providers';

/**
 * The library switcher. `variant` controls the trigger only:
 *  - `sidebar` (default) — the full-width, two-line button at the top of the
 *    sidebar (web);
 *  - `titlebar` — a compact icon + name button for the desktop titlebar.
 * The dropdown contents (library list + "connect to a library") are identical.
 *
 * Connect (LM-3): "Connect to a library…" asks for an address. If a library
 * answers there, it is added and opened; if not, everything stays as it was. A
 * library from the web is added and opened in a window of its own, or in the browser
 * where the app has no such windows.
 *
 * Discovery (LM-4): when signed in, the libraries synced to the account are shown
 * under a "From your account" group, also those that were added on another device.
 */
export default function LibrarySelectMenu({variant = 'sidebar'}: {variant?: 'sidebar' | 'titlebar'}) {
  const {library, selectLibrary, addLibrary} = useLibrary();
  const libraries = useListedLibraries();
  const labelOf = useLibraryLabel();
  const removeLibrary = useRemoveLibrary();
  const {setHud} = useHud();
  const {t} = useTranslation();
  // Account is optional chrome — degrade (no "From your account" group) rather
  // than crash if this ever renders outside an AccountProvider.
  const account = useOptionalAccount();
  // On a forwarded `<prefix>.book.cloud` site the app talks to the owner's
  // instance same-origin, so the local/default library (no server override)
  // has no host to name itself after — label it with the site host instead of
  // the generic "My Library".
  // On the sidecar-served LAN UI (STAB-9) the local library is the host's,
  // reached over the network — so its "This device" connection label is wrong
  // for a guest. Show a context-neutral "Local network" instead.
  const {forwardedHost, servedSameOrigin, account: accountPlatform} = usePlatformCapabilities();
  const isForwardedLocal = (ws: {serverUrl: string | null}): boolean =>
    Boolean(forwardedHost) && ws.serverUrl === null;
  const servedLocalLabel = (ws: {serverUrl: string | null}): string | undefined =>
    servedSameOrigin && ws.serverUrl === null ? t('library.localNetwork') : undefined;
  const hereName = useHereName();
  const nameFor = (ws: Library): string =>
    isForwardedLocal(ws) ? hereName ?? forwardedHost! : labelOf(ws);

  const [addOpen, setAddOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [name, setName] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [icon, setIcon] = useState('');
  const [error, setError] = useState<string | null>(null);
  // This page can't find out whether a library answers there, but the browser can open it.
  const [cantTell, setCantTell] = useState(false);
  // The question to the address that was typed, while no answer is here.
  const asking = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);
  const stopAsking = () => {
    asking.current?.abort();
    asking.current = null;
    setCantTell(false);
    setChecking(false);
  };
  useEffect(() => () => asking.current?.abort(), []);

  // The library somebody chose in the menu, while it is asked whether it is there, and when it
  // isn't. Until it answers, the open one stays.
  const [trying, setTrying] = useState<{id: string; answers?: 'no'} | null>(null);
  const tryingNow = useRef<AbortController | null>(null);
  const stopTrying = () => {
    tryingNow.current?.abort();
    tryingNow.current = null;
    setTrying(null);
  };
  useEffect(() => () => tryingNow.current?.abort(), []);
  const open = async (ws: Library) => {
    stopTrying();
    const mine = new AbortController();
    tryingNow.current = mine;
    setTrying({id: ws.id});
    const answers = await libraryAnswers(ws.serverUrl!, mine.signal);
    if (mine.signal.aborted) return;
    if (answers === 'no') return setTrying({id: ws.id, answers});
    stopTrying();
    setMenuOpen(false);
    selectLibrary(ws.id);
  };

  const openForm = () => {
    stopAsking();
    setName('');
    setServerUrl('');
    setIcon('');
    setError(null);
    setAddOpen(true);
  };

  const closeAdd = () => {
    stopAsking();
    setAddOpen(false);
  };

  const openOutside = (url: string) => {
    if (!isSafeServerUrl(url)) return;
    if (accountPlatform?.openSignIn) accountPlatform.openSignIn(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  };

  const openWindow = useOpenLibraryWindow();
  const windows = useWindowLibraries();
  const inWindow = (url: string | null): url is string => openWindow !== null && hasOwnWindow(url);
  const windowOf = (url: string) => windows.find((one) => one.open && one.address === url.replace(/\/+$/, ''));
  const openFromWeb = (url: string, title: string) => {
    if (inWindow(url)) void openWindow!(url, title).catch(() => openOutside(url));
    else openOutside(url);
  };

  // The library is added first: the switch can replace everything here, this menu included.
  const connectTo = async (input: string, meta: {name: string; icon: string}) => {
    const url = withHttps(input.trim().replace(/\/+$/, ''));
    if (!url) {
      setError(t('library.urlRequired'));
      return;
    }
    // Reject anything that isn't a well-formed http(s) URL before it can re-point
    // the data client (a poisoned/typo'd scheme never reaches the connection).
    if (!isSafeServerUrl(url)) {
      setError(t('library.urlUnsafe'));
      return;
    }
    if (url !== getServerUrlOverride()) {
      if (opensInBrowser(url)) {
        addLibrary({...meta, serverUrl: url});
        openFromWeb(url, meta.name || libraryHostLabel(url));
        closeAdd();
        return;
      }
      stopAsking();
      const mine = new AbortController();
      asking.current = mine;
      setError(null);
      setChecking(true);
      const answers = await libraryAnswers(url, mine.signal);
      if (mine.signal.aborted) return;
      stopAsking();
      if (answers !== 'yes') {
        if (answers === 'no') setError(t('library.noAnswer'));
        else setCantTell(true);
        return;
      }
    }
    addLibrary({...meta, serverUrl: url});
    closeAdd();
    setServerUrlOverride(url);
  };

  const typed = withHttps(serverUrl.trim());
  const submit = () => {
    if (!cantTell) return void connectTo(serverUrl, {name, icon});
    openOutside(typed);
    closeAdd();
  };
  const typedOpensInBrowser = isSafeServerUrl(typed) && typed !== '' && opensInBrowser(typed) && !inWindow(typed);

  // ── Group the switcher list (LM-4). ─────────────────────────────────────────
  // The active account's synced libraries (empty when signed out). The local
  // device library (serverUrl null) is always "on this device", never surfaced as
  // an account library even though the sync blob carries it.
  const synced = account?.syncedLibraries ?? [];
  const accountUrls = new Set(synced.map((l) => l.serverUrl).filter((url) => url !== null && isSafeServerUrl(url)));
  const isSynced = (l: Library): boolean => accountUrls.has(l.serverUrl);
  const hasAccountGroup = libraries.some(isSynced);
  // One library needs nothing to tell it from others.
  const single = libraries.length === 1 && !hasAccountGroup;

  const sayTrying = (): string =>
    (trying?.answers === 'no' ? t('library.noAnswerFrom') : t('library.status.checking'));
  const tried = trying && libraries.find((l) => l.id === trying.id);

  const renderRow = (ws: Library) => {
    const active = ws.id === library.id;
    const canRemove = !active && libraries.length > 1;
    const says = trying?.id === ws.id && sayTrying();
    const outside = !active && ws.serverUrl !== null && opensInBrowser(ws.serverUrl);
    const shown = outside && inWindow(ws.serverUrl) ? windowOf(ws.serverUrl) : undefined;
    const where = () => {
      if (shown?.cantReach) return t('libraryWindow.cantReachShort');
      if (outside && !inWindow(ws.serverUrl)) return t(isOwnSite(ws, libraries) ? 'library.yoursInBrowser' : 'library.opensInBrowser');
      return servedLocalLabel(ws) ?? libraryHostLabel(ws.serverUrl);
    };
    return (
      <DropdownMenuItem
        key={ws.id}
        onSelect={(event) => {
          if (outside) openFromWeb(ws.serverUrl!, nameFor(ws));
          else if (active || ws.serverUrl === null) selectLibrary(ws.id);
          else {
            event.preventDefault(); // the menu stays until the library answers
            void open(ws);
          }
        }}
        onKeyDown={(e) => {
          if (canRemove && (e.key === 'Delete' || e.key === 'Backspace')) {
            e.preventDefault();
            e.stopPropagation();
            removeLibrary(ws);
          }
        }}
        className="group flex items-center gap-2"
      >
        <span className="flex h-6 w-6 shrink-0 items-center justify-center text-lg leading-none">{ws.icon}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-sm">{nameFor(ws)}</span>
            {isSynced(ws) && (
              <span
                className="flex shrink-0 items-center text-muted-foreground"
                title={t('library.accountSyncedHint')}
                aria-label={t('library.accountSyncedHint')}
              >
                <Cloud className="h-3 w-3" aria-hidden="true" />
              </span>
            )}
          </span>
          {!isForwardedLocal(ws) && !single && (
            <span className={cn('text-xs text-muted-foreground', says ? 'whitespace-normal' : 'truncate')}>
              {says ? says : where()}
            </span>
          )}
        </span>
        {active ? (
          <CheckIcon className="h-4 w-4 shrink-0" />
        ) : shown ? (
          <AppWindow role="img" aria-label={t('libraryWindow.isOpen')} className="mr-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        ) : outside ? null : (
          <LibraryStatusDot serverUrl={ws.serverUrl} active={false} className="mr-1" />
        )}
        {canRemove && (
          // Keep the flex reservation on a non-interactive shell. The button's
          // reveal and focus border can then change only its paint, never the
          // width used to position the status dot immediately before it.
          <span className="relative h-6 w-6 shrink-0">
            <MenuRowButton
              aria-label={t('library.removeLibrary', {name: nameFor(ws)})}
              title={t('common.remove')}
              className="absolute inset-0"
              onClick={() => removeLibrary(ws)}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </MenuRowButton>
          </span>
        )}
      </DropdownMenuItem>
    );
  };

  const info = (
    <LibraryInfo
      icon={library.icon}
      name={nameFor(library)}
      url={isForwardedLocal(library) ? forwardedHost! : library.serverUrl ?? ''}
      subtitle={servedLocalLabel(library)}
    />
  );
  // A window of the app shows this one library. The others are in the app's own menu.
  if (variant === 'sidebar' && inAppWindow()) return <div className="flex h-control-lg w-full items-center px-2">{info}</div>;

  return (
    <>
      <DropdownMenu
        open={menuOpen}
        onOpenChange={(next) => {
          if (!next) stopTrying();
          setMenuOpen(next);
        }}
      >
        <DropdownMenuTrigger asChild>
          {variant === 'titlebar' ? (
            <Button
              ref={trigger}
              variant="ghost"
              size="sm"
              className="flex max-w-[200px] items-center gap-1.5 px-2"
              onContextMenu={(event) => {
                event.preventDefault();
                setMenuOpen(true);
              }}
            >
              {library.icon ? (
                <span className="shrink-0 text-base leading-none">{library.icon}</span>
              ) : (
                <GlobeIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate text-sm font-medium">{nameFor(library)}</span>
              <ChevronUpDownIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </Button>
          ) : (
            <Button ref={trigger} variant="ghost" className="flex w-full justify-start gap-1 px-2">
              {info}
              <ChevronUpDownIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
            </Button>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72">
          <span role="status" className="sr-only">{tried && sayTrying()}</span>
          {hasAccountGroup ? (
            <>
              <DropdownMenuLabel>{t('library.onThisDevice')}</DropdownMenuLabel>
              {libraries.filter((l) => !isSynced(l)).map(renderRow)}
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{t('library.fromAccount')}</DropdownMenuLabel>
              {libraries.filter(isSynced).map(renderRow)}
            </>
          ) : (
            libraries.map(renderRow)
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelectAfterClose={openForm}
          >
            <PlusIcon className="ml-1 mr-3 h-4 w-4" />
            {t('library.connectAction')}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelectAfterClose={() => {
              settingsFocus.remember(trigger.current);
              setHud((draft) => {
                draft.settings.open = true;
                draft.settings.tab = 'libraries';
                return draft;
              });
            }}
          >
            <Cog6ToothIcon className="ml-1 mr-3 h-4 w-4" />
            {t('library.manage')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={addOpen} onOpenChange={(open) => (open ? setAddOpen(true) : closeAdd())}>
        <DialogContent size="sm" onCloseAutoFocus={() => trigger.current?.focus()}>
          <DialogHeader>
            <DialogTitle>{t('library.connectTitle')}</DialogTitle>
            <DialogDescription>{t('library.connectDescription')}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4 py-1">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ws-url">{t('library.serverUrl')}</Label>
              <Input
                id="ws-url"
                type="url"
                value={serverUrl}
                placeholder={t('library.urlPlaceholder')}
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                aria-invalid={error ? true : undefined}
                aria-describedby="ws-url-note"
                onChange={(e) => {
                  stopAsking();
                  setServerUrl(e.target.value);
                  setError(null);
                }}
                onKeyDown={(e) => e.key === 'Enter' && submit()}
              />
              <p id="ws-url-note" role="status" className={error ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
                {error ?? (checking
                  ? t('library.status.checking')
                  : cantTell ? t('library.cantTell') : typedOpensInBrowser && t(isMixedContentBlocked(typed) ? 'library.mixedContentBlocked' : 'library.webAddress'))}
              </p>
            </div>
            <div className="flex gap-3">
              <div className="flex w-16 flex-col gap-1.5">
                <Label htmlFor="ws-icon">{t('library.icon')}</Label>
                <IconPicker
                  id="ws-icon"
                  value={icon}
                  onPick={setIcon}
                  fallback="📓"
                  ariaLabel={t('library.icon')}
                  className="flex h-control-lg items-center justify-center rounded-md border border-input bg-transparent text-lg transition-colors hover:bg-hover"
                />
              </div>
              <div className="flex flex-1 flex-col gap-1.5">
                <Label htmlFor="ws-name">{t('library.nameOptional')}</Label>
                <Input
                  id="ws-name"
                  value={name}
                  placeholder={t('library.namePlaceholder')}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={closeAdd}>
              {t('common.cancel')}
            </Button>
            <Button disabled={checking} onClick={submit}>
              {t(typedOpensInBrowser || cantTell ? 'library.openInBrowser' : 'library.connectButton')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
