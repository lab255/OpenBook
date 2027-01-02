import {Fragment, useCallback, useEffect, useRef, useState, type ReactNode} from 'react';
import {ChevronRight, FileInput, Globe, Laptop, Library, Link2, Loader2, LogIn, Mail, Trash2, UserCheck, UserPlus, UserRound} from 'lucide-react';
import {DEFAULT_ACCOUNT_URL, type AccessSummary, type AgentTokenMeta, type DataClient, type InstanceInfo, type LibraryDevice, type MemberRole, type ServerInfo} from '@book.dev/sdk';
import {useData} from '@/data';
import {useConfirm, useForwarding, useHud, useNavigation, useOptionalAccount, usePlatformCapabilities, useTranslation} from '@/providers';
import {HereOnly} from '@/components/AddressWaits';
import {Button} from '@/components/ui/button';
import {giveFocus} from '@/components/ui/focus-ring';
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {initialsOf, monogramHue} from '@/components/ProfileAvatar';
import {accountPerson} from '@/components/account/accountPerson';
import {IconButton} from '@/components/ui/icon-button';
import {SettingsScreen} from '@/components/settings/primitives';
import {AddMember, RoleSelect} from '@/components/settings/access/AddMember';
import {CopyButton} from '@/components/settings/access/CopyButton';
import {Network} from '@/components/settings/access/Network';
import {AttemptContext, type Attempt} from '@/components/settings/access/useAccessChange';
import {Visitors} from '@/components/settings/access/Visitors';
import {WebAddress} from '@/components/settings/access/WebAddress';
import {cleanError, isForbidden, isSignedOut} from '@/components/settings/adminGate';
import {accessRows, hasAccess, pagesLevel, worksOverWeb, type AccessLevel, type AudienceRow, type PageEntry, type PersonRow} from '@/lib/accessRows';
import {useAddressGate, type WebGate} from '@/lib/addressGate';
import {databaseRows, isThisComputersLibrary, networkAudience, networkPages, opensNothing} from '@/lib/networkAudience';
import {SETTINGS_SECTION_PEOPLE, type SettingsTab} from '@/lib/hud';
import {ACCESS_SECTIONS} from '@/lib/settingsIndex';
import {isMacPlatform} from '@/lib/shortcuts';
import {STATUS_DOT_CLASS} from '@/lib/statusStyles';
import {cn} from '@/lib/utils';
import type {TKey} from '@/i18n';

/**
 * Settings → Access: everyone and everything that can open this library, and the only
 * place where that is decided for the library itself. Who holds a grant comes from the
 * library (`GET /api/access`), whether they can reach it from this app.
 *
 * Every sentence here has to hold for what was read. What couldn't be read is said
 * to be unknown, never taken for "off", and "only" needs every way in to be known.
 */

const LEVEL: Record<AccessLevel, TKey> = {
  view: 'access.canView', comment: 'access.canComment', edit: 'access.canEdit', manage: 'access.canManage', answer: 'access.canAnswer',
};
const AUDIENCE: Record<AudienceRow['who'], {name: TKey; icon: ReactNode}> = {
  reach: {name: 'access.anyoneReaching', icon: <Globe />},
  link: {name: 'access.anyoneLink', icon: <Link2 />},
  signedIn: {name: 'access.anyoneSignedIn', icon: <UserCheck />},
  formLink: {name: 'access.anyoneFormLink', icon: <FileInput />},
  formPage: {name: 'access.anyoneFormPage', icon: <FileInput />},
};

const SETTINGS_SECTION_COMPUTERS = 'settings-access-computers';

/** The least time between two reads because the window came to the front. */
const FOCUS_READ_MS = 30_000;

/** A list folds to this many rows, so that one long group doesn't bury the others. */
const FOLD_AT = 8;

/** What the "n pages" button of a row opens. */
interface PageList {
  title: string;
  /** What holds for all of them, beyond the row they came from. */
  note?: string;
  pages: PageEntry[];
}

function Group({title, onManage, id, action, above, children}: {
  title: string;
  onManage?: () => void;
  id?: string;
  /** Beside the title. */
  action?: ReactNode;
  /** Between the title and the rows. */
  above?: ReactNode;
  children: ReactNode;
}) {
  const {t} = useTranslation();
  return (
    <section id={id} tabIndex={id ? -1 : undefined} aria-label={title} className="flex flex-col gap-2 outline-hidden">
      <div className="flex min-h-control-sm items-center justify-between gap-3">
        <h4 className="text-sm font-semibold">{title}</h4>
        {action}
        {onManage && (
          <Button variant="outline" size="sm" aria-label={t('access.manageGroup', {group: title})} onClick={onManage}>
            {t('access.manage')}
          </Button>
        )}
      </div>
      {above}
      <ul className="divide-y divide-border rounded-lg border border-border">{children}</ul>
    </section>
  );
}

const ICON = 'flex h-7 w-7 shrink-0 items-center justify-center';

function Row({icon, name, detail, action, dim}: {
  icon?: ReactNode;
  name: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
  /** What the row shows doesn't work at the moment. */
  dim?: boolean;
}) {
  return (
    <li className={cn('flex min-h-14 items-center gap-x-3 gap-y-1 px-3.5 py-2.5 max-sm:flex-wrap')}>
      <span className={cn(ICON, dim && 'opacity-50')} aria-hidden="true">{icon}</span>
      <div className="min-w-0 flex-1 max-sm:basis-[60%]">
        <p className={cn('text-sm font-medium wrap-anywhere', dim && 'text-muted-foreground')}>{name}</p>
        {detail && <p className="text-xs text-muted-foreground wrap-anywhere">{detail}</p>}
      </div>
      {action && (
        <div className={'flex shrink-0 items-center justify-end text-xs text-muted-foreground max-sm:w-full max-sm:justify-start max-sm:pl-10'}>
          {action}
        </div>
      )}
    </li>
  );
}

const Glyph = ({children}: {children: ReactNode}) => (
  <span className={cn(ICON, 'rounded-md bg-muted text-muted-foreground [&>svg]:h-4 [&>svg]:w-4')}>{children}</span>
);
const Monogram = ({name, round}: {name: string; round?: boolean}) => (
  <span className={cn(ICON, 'text-[11px] font-medium', round ? ['rounded-full', monogramHue(name)] : 'rounded-md bg-muted')}>
    {initialsOf(name)}
  </span>
);

/** A level without pages behind it, as far from the edge as one with an arrow. */
const Level = ({children}: {children: ReactNode}) => <span className="sm:pr-4.5">{children}</span>;

/** "Can view ›": opens the pages behind a row. */
function PagesButton({label, name, onClick}: {label: string; name: string; onClick: (opener: HTMLElement) => void}) {
  return (
    <Button variant="ghost" size="sm" className="-mr-2 gap-1 px-2 font-normal max-sm:-ml-2" aria-label={`${name}: ${label}`} aria-haspopup="dialog" onClick={(e) => onClick(e.currentTarget)}>
      {label}
      <ChevronRight className="h-3.5 w-3.5" />
    </Button>
  );
}

/** "Can edit 1 page ›", in the line under a name. */
function PagesLink({label, name, onClick}: {label: string; name: string; onClick: (opener: HTMLElement) => void}) {
  return (
    <button
      type="button"
      aria-label={`${name}: ${label}`}
      aria-haspopup="dialog"
      onClick={(e) => onClick(e.currentTarget)}
      className="inline-flex min-h-6 cursor-pointer items-center gap-0.5 rounded-[4px] outline-hidden transition-colors duration-(--motion-fast) hover:text-foreground focus-visible:shadow-[var(--ring-control)]"
    >
      {label}
      <ChevronRight className="h-3 w-3" />
    </button>
  );
}

function ShowAll({count, onClick}: {count: number; onClick: () => void}) {
  const {t} = useTranslation();
  return (
    <li className="p-1">
      <Button variant="ghost" size="sm" className="w-full" onClick={onClick}>{t('access.showAll', {n: count})}</Button>
    </li>
  );
}

/** Whether people sign in there with an OpenBook account. */
const isOpenBook = (issuer: string): boolean => issuer.replace(/\/$/, '') === DEFAULT_ACCOUNT_URL;
/** Another sign-in service by its address, without the "https://". */
const providerName = (issuer: string): string => issuer.replace(/^https?:\/\//, '').replace(/\/$/, '');

/** What anyone may read about a library that nobody owns, for a caller who can't read the rest. */
const unownedSummary = ({guestAccess, trustedIssuers}: InstanceInfo): AccessSummary => ({
  ownerSubject: null, guestAccess, defaultVisibility: 'members', trustedIssuers, emailAuthority: null,
  members: [], membersFollowLibrary: false, pageGrants: [], openPages: [], closedPages: 0, forms: [],
  agents: {enabled: false, remote: false, edits: 'suggest', directPages: [], tokens: []},
});

interface Facts {
  /** The library that was read. Another one can have been opened since. */
  client: DataClient;
  summary: AccessSummary;
  /** `partial`: only what anyone may read about a library without an owner. `roster`: its server
   *  is older and names nobody but its members. */
  is: 'whole' | 'partial' | 'roster';
  info: InstanceInfo;
}

export default function AccessSettings() {
  const client = useData();
  const confirm = useConfirm();
  const {t, locale} = useTranslation();
  const {hud: {settings: {section}}, setHud} = useHud();
  const {selectPage} = useNavigation();
  const {serverControls, browserLocalLibrary} = usePlatformCapabilities();
  const account = useOptionalAccount();
  const {supported: hasWebAddress, enabled: webOn, status, host, publishedHost, errorClass, siteVisibility, retryPending, ownedByOther, waitsFor, needsTurn, otherLibrary, busy} = useForwarding();
  const gate = useAddressGate();
  // Everything that may have changed something since this is open, how much of it the last read
  // has seen, and whether somebody did any of the rest here.
  const tries = useRef({count: 0, mine: false});
  const [tried, setTried] = useState(tries.current);
  const [seen, setSeen] = useState(0);
  const note = useCallback((mine: boolean) => {
    const {current} = tries;
    setTried(tries.current = {count: current.count + 1, mine: mine || current.mine});
  }, []);
  const saw = useCallback((count: number) => {
    setSeen(count);
    if (tries.current.count === count) tries.current = {count, mine: false};
  }, []);
  const attempt = useCallback<Attempt>(async (make) => {
    note(true);
    try {
      return await make();
    } finally {
      note(true);
    }
  }, [note]);
  const web: WebGate = {...gate, set: (to) => attempt(() => gate.set(to))};
  // The web address can take a while, and turns itself on when OpenBook starts.
  const wasOn = useRef(webOn);
  useEffect(() => {
    if (wasOn.current === webOn && !busy) return;
    wasOn.current = webOn;
    note(false);
  }, [webOn, busy, note]);

  const [read, setFacts] = useState<Facts | null>(null);
  const facts = read?.client === client ? read : null;
  /** Null if it can't be read. */
  const [network, setNetwork] = useState<ServerInfo | null>(null);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [refused, setRefused] = useState<{of: 'people' | 'computers'; why: string} | null>(null);
  const [failure, setFailure] = useState<'signedOut' | 'forbidden' | 'outdated' | 'failed' | null>(null);
  const [allPeople, setAllPeople] = useState(false);
  const [allApps, setAllApps] = useState(false);
  const [list, setList] = useState<PageList | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const reads = useRef(0);
  const lastRead = useRef(0);

  const readGate = useRef(web.read);
  readGate.current = web.read;

  const load = useCallback(async () => {
    const turn = ++reads.current;
    const before = tries.current.count;
    const [summary, info, network] = await Promise.allSettled([client.getAccessSummary(), client.getInstanceInfo(), serverControls?.info(), readGate.current()]);
    const old = summary.status === 'rejected' && info.status === 'fulfilled' && /\(404\b/.test(String(summary.reason));
    const members = old ? await client.listMembers().catch(() => null) : null;
    if (turn !== reads.current) return;
    lastRead.current = Date.now();
    setNetwork(network.status === 'fulfilled' ? network.value ?? null : null);
    if (members && info.status === 'fulfilled') {
      const {ownerSubject, defaultVisibility} = info.value;
      setFacts({client, info: info.value, is: 'roster', summary: {...unownedSummary(info.value), ownerSubject, defaultVisibility: defaultVisibility ?? 'members', members}});
      setFailure(null);
      saw(before);
      return;
    }
    // Nobody may read the summary over a server until someone owns the library. That everyone can
    // get in is the most important thing to know then, and the library says so to anyone.
    const unowned = info.status === 'fulfilled' && info.value.claimed === false;
    if (info.status === 'rejected' || (summary.status === 'rejected' && !(unowned && isForbidden(summary.reason)))) {
      const reason: unknown = summary.status === 'rejected' ? summary.reason : info.status === 'rejected' ? info.reason : null;
      setFailure(isSignedOut(reason) ? 'signedOut' : isForbidden(reason) ? 'forbidden' : /\(404\b/.test(String(reason)) ? 'outdated' : 'failed');
      return;
    }
    setFacts({
      client,
      summary: summary.status === 'fulfilled' ? summary.value : unownedSummary(info.value),
      is: summary.status === 'fulfilled' ? 'whole' : 'partial',
      info: info.value,
    });
    setFailure(null);
    saw(before);
  }, [client, serverControls, saw]);
  // Turning the web address on gives the library an owner, so read again when it changes.
  useEffect(() => { void load(); }, [load, status]);
  // Something may have changed while another window was in front. Reading is slow for a large
  // library, so a return soon after the last read only makes the next one due.
  useEffect(() => {
    let due: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      clearTimeout(due);
      due = setTimeout(() => void load(), Math.max(0, lastRead.current + FOCUS_READ_MS - Date.now()));
    };
    window.addEventListener('focus', again);
    return () => {
      clearTimeout(due);
      window.removeEventListener('focus', again);
    };
  }, [load]);

  // A link or a search result can lead to one part. That is there once it is known who can open the library.
  const settled = facts !== null || failure !== null;
  useEffect(() => {
    if (!section || !settled || !ACCESS_SECTIONS.includes(section)) return;
    const part = document.getElementById(section);
    if (part) {
      const still = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      part.scrollIntoView?.({behavior: still ? 'auto' : 'smooth', block: 'start'});
      part.tabIndex = -1;
      giveFocus(part);
    }
    setHud((draft) => {
      draft.settings.section = null;
      return draft;
    });
  }, [section, settled, setHud]);

  const manage = (tab: SettingsTab) => () => setHud((draft) => {
    draft.settings.tab = tab;
    draft.settings.section = null;
    return draft;
  });

  const here = Boolean(serverControls) && isThisComputersLibrary(client) && !otherLibrary;
  const whole = facts?.is === 'whole' && !failure ? facts.summary : null;
  // What is about this computer works whatever library is open, and whatever became of reading that.
  const computer = (hasWebAddress || (serverControls?.publish && network?.managed !== false)) && (
    <div key="computer" className="flex flex-col gap-2">
      <HereOnly />
      <div className="divide-y divide-border rounded-lg border border-border">
        <WebAddress info={here && !failure ? facts?.info ?? null : null} summary={whole} web={web} again={load} />
        <Network info={network} summary={here ? whole : null} loading={!settled} onChange={setNetwork} again={load} />
      </div>
    </div>
  );

  const screen = (above: ReactNode, below?: ReactNode, belongsTo?: string | null) => (
    <AttemptContext.Provider value={attempt}>
      <SettingsScreen title={t('access.title')} description={belongsTo ? t('visitors.belongs', {owner: belongsTo}) : t('access.description')}>
        {above}
        {computer}
        {below}
      </SettingsScreen>
    </AttemptContext.Provider>
  );
  const hints = (...parts: Array<string | false>) => parts.filter(Boolean).join(locale === 'ja' || locale === 'zh' ? '' : ' ');
  const mineUnseen = tried.count > seen && tried.mine;
  // Rows that were read stay while a later read fails, but never as if they were current.
  if (failure) {
    return screen(
      <div role="alert" className="flex flex-col items-start gap-3">
        <p className="text-sm">
          {failure === 'failed' ? mineUnseen ? t('access.failedAfter') : hints(t('access.failed'), tried.count === 0 && t('access.unchanged'))
            : hints(t(failure === 'signedOut' ? 'access.signedOut' : failure === 'forbidden' ? 'access.adminOnly' : 'access.outdated'), mineUnseen && t('access.changeUnread'))}
        </p>
        {(failure === 'failed' || failure === 'signedOut') && <Button variant="outline" size="sm" onClick={() => void load()}>{t('access.tryAgain')}</Button>}
      </div>,
    );
  }
  if (!facts) {
    return screen(<Loader2 role="status" aria-label={t('access.loading')} className="h-4 w-4 animate-spin text-muted-foreground" />);
  }

  const {summary, is, info} = facts;
  const count = (n: number, one: TKey, many: TKey) => t(n === 1 ? one : many, {n});
  const countPages = (n: number) => count(n, 'access.onePage', 'access.pages');
  const comma = locale === 'ja' || locale === 'zh' ? '、' : ', ';
  const device = t(isMacPlatform ? 'access.mac' : 'access.computer');

  // ── Where the library is, and who is looking at it ────────────────────────
  const accounts = account?.accounts ?? [];
  const using = accounts.find((a) => a.id === account?.activeAccountId);
  const isYou = summary.ownerSubject !== null && info.you.subject === summary.ownerSubject;
  const ownerAccount = accounts.find((a) => a.subject === summary.ownerSubject);
  const ownerName = (ownerAccount && accountPerson(ownerAccount, t).label) ?? (isYou ? info.you.email ?? info.you.name : null);
  const displayName = (isYou && info.you.name) || ownerName || t('access.owner');
  const elsewhere = here && summary.ownerSubject !== null && Boolean(using?.subject) && using?.subject !== summary.ownerSubject;

  // ── What can get in from outside ──────────────────────────────────────────
  /** Null where this app has no say in it. A server it doesn't run itself may listen anywhere. */
  const lan = !here ? null : !network?.managed || network.published === undefined ? 'unknown' : network.published ? 'on' : 'off';
  // The app doesn't open a library without an owner to the network.
  const reachable = lan === null || lan === 'unknown';
  const {people, audiences} = accessRows(summary, reachable);
  /** What other devices on the network can view. */
  const lanAudience = networkAudience(summary);
  const lanText = (some: TKey, none: TKey) =>
    opensNothing(lanAudience) ? t(none) : t(some, {pages: networkPages(t, lanAudience)});
  const open = people.filter(hasAccess);
  const {agents, devices = []} = summary;
  /** Those that can open the library now. */
  const connected = devices.filter((d) => d.refused === null).length;
  const apps = agents.enabled ? agents.tokens : [];
  const online = webOn && status === 'online';
  const signInOnly = siteVisibility !== 'public' && siteVisibility !== 'published';

  /** You, then everyone in the rows below, widest first. Over a web address, only who that lets in. */
  const openTo = (overWeb: boolean): string => {
    // Where everyone signs in, whoever has an account opens what is open to everyone. Only an
    // address for members turns the others away.
    const membersOnly = overWeb && siteVisibility === 'members';
    const shown = membersOnly ? audiences.filter((a) => a.who !== 'link' && a.who !== 'formLink' && a.who !== 'signedIn') : audiences;
    const persons = membersOnly ? open.filter(({library}) => library) : open;
    const reaching = !overWeb ? apps : signInOnly ? [] : apps.filter((token) => worksOverWeb(token, agents));
    const forms = shown.filter((a) => a.level === 'answer').reduce((n, a) => n + a.pages.length, 0);
    const everyone = shown.some((a) => a.who === 'reach');
    const names = shown.map(({who, library, level, pages}) =>
      who === 'reach' ? t(level === 'edit' ? 'access.allReachingEdit' : 'access.allReachingView')
        : who === 'link' && !(overWeb && signInOnly) ? (library ? t('access.everyone') : count(pages.reduce((n, p) => n + 1 + (p.under ?? 0), 0), 'access.oneLink', 'access.links'))
          : (who === 'link' || who === 'signedIn') && t(library === 'all' ? 'access.allSignedInEdit' : 'access.everyoneSignedIn'));
    return [
      !everyone && t('access.you'),
      ...new Set(names),
      forms > 0 && count(forms, 'access.oneForm', 'access.forms'),
      persons.length > 0 && count(persons.length, 'access.onePerson', 'access.people'),
      reaching.length > 0 && count(reaching.length, 'access.oneApp', 'access.apps'),
    ].filter(Boolean).join(comma);
  };

  const strip = ((): {dot: string | null; title: string; hint: string} => {
    const off = 'bg-muted-foreground/40';
    const lanOnly = lan === 'on' ? !opensNothing(lanAudience) && lanText('access.lanToo', 'access.lanNone') : lan === 'unknown' && t('access.lanUnknownHint');
    const lanHint = hints(lanOnly, connected > 0 && t('computers.too'));
    if (browserLocalLibrary) return {dot: off, title: t('access.browser'), hint: t('access.browserHint')};
    if (summary.ownerSubject === null && reachable) {
      return {dot: STATUS_DOT_CLASS.warn, title: t('access.openTo', {who: openTo(false)}), hint: hints(t('access.noOwner'), lan === 'unknown' && t('access.lanUnknownHint'))};
    }
    if (!here) return {dot: null, title: t('access.openTo', {who: openTo(false)}), hint: t('access.elsewhereHint')};
    if (elsewhere) {
      const vars = {me: using ? accountPerson(using, t).label : '', device};
      const dot = online ? STATUS_DOT_CLASS.ok : off;
      // The address can belong to yet another account than the library.
      const address = !ownedByOther && (ownerName ? t('access.addressWith', {owner: ownerName}) : t('access.addressWithOther'));
      return {
        dot,
        title: ownerName ? t('access.belongsTo', {owner: ownerName}) : t('access.belongsToOther'),
        hint: hints(t('access.belongsToHint', vars), address, lanHint),
      };
    }
    const awake = t('access.onlineHint', {device});
    // Whom it lets in is only named once that is known.
    if (online) return {dot: STATUS_DOT_CLASS.ok, title: web.gate === 'unread' ? t('access.onlineUnread') : t('access.online', {who: openTo(true)}), hint: hints(awake, lanHint)};
    if (webOn && (status === 'connecting' || (status === 'idle' && (account?.connected || account?.status === 'connecting')))) {
      return {dot: STATUS_DOT_CLASS.warn, title: t('access.connecting'), hint: hints(awake, lanHint)};
    }
    if (webOn) {
      // Those wait for a person, and Manage leads to what to do.
      const cause = waitsFor || needsTurn ? 'access.offlineStopped'
        : !account?.connected || errorClass === 'auth' ? 'access.offlineSignIn'
          : !retryPending ? 'access.offlineStopped'
            : navigator.onLine === false ? 'access.offlineNoInternet' : 'access.offlineRetry';
      return {dot: STATUS_DOT_CLASS.warn, title: t('access.offline'), hint: hints(t(cause), t('access.stillHere', {device}), lanHint)};
    }
    if (lan === 'on') return {dot: STATUS_DOT_CLASS.ok, title: lanText('access.lanTitlePages', 'access.lanTitleNone'), hint: hints(t('access.webIsOff'), awake)};
    if (lan === 'unknown') return {dot: STATUS_DOT_CLASS.warn, title: t('access.webIsOffTitle'), hint: t('access.lanUnknownHint')};
    return {
      dot: off,
      title: connected > 0 ? t(connected === 1 ? 'computers.withOne' : 'computers.withMany', {device, n: connected}) : t('access.private', {device}),
      hint: hints(
        connected > 0 ? '' : apps.length > 0 ? count(apps.length, 'access.privateOneApp', 'access.privateApps') : t('access.privateNone'),
        open.length + audiences.length > 0 && t('access.privateShared'),
      ),
    };
  })();

  // ── Members ───────────────────────────────────────────────────────────────
  /** Somebody can have several entries. All of them have to follow, or the highest still counts. */
  const change = async (one: () => Promise<unknown>, of: 'people' | 'computers' = 'people') => {
    setChanging(true);
    setRefused(null);
    setAdded(null);
    const problem = await attempt(one).then(() => null, (e: unknown) => cleanError(e, t('visitors.failed')));
    await load();
    setChanging(false);
    setRefused(problem === null ? null : {of, why: problem});
  };
  const setRole = (person: PersonRow, role: MemberRole) => change(async () => {
    for (const member of person.members) if (member.role !== role && member.status !== 'suspended') await client.updateMember(member.id, {role});
  });
  const remove = async (person: PersonRow, name: string) => {
    const sure = await confirm({
      title: t('members.removeTitle', {name}),
      description: hints(t('visitors.removeBody'), person.pages.some((p) => !p.invalid) && t('visitors.removePages')),
      confirmText: t('members.removeConfirm'),
      destructive: true,
    });
    if (!sure) return;
    await change(async () => {
      for (const member of person.members) await client.removeMember(member.id);
    });
    // Their row is gone.
    document.getElementById(SETTINGS_SECTION_PEOPLE)?.focus({preventScroll: true});
  };
  const removeComputer = async ({id, name}: LibraryDevice) => {
    const sure = await confirm({title: t('members.removeTitle', {name}), description: t('computers.removeBody'), confirmText: t('members.removeConfirm'), destructive: true});
    if (!sure) return;
    await change(() => client.removeDevice(id), 'computers');
    (document.getElementById(SETTINGS_SECTION_COMPUTERS) ?? document.getElementById(SETTINGS_SECTION_PEOPLE))?.focus({preventScroll: true});
  };
  /** Where people open this library. */
  const address = here ? publishedHost && `https://${publishedHost}` : browserLocalLibrary ? null : client.connectionBaseUrl || (serverControls ? null : window.location.origin);

  // ── Rows ──────────────────────────────────────────────────────────────────
  const show = (next: PageList) => (from: HTMLElement) => {
    opener.current = from;
    setList(next);
  };
  const dots = (...parts: Array<string | false | null>) => parts.filter(Boolean).join(' · ');
  /** The same with something to press among them. */
  const dotted = (...parts: ReactNode[]) => parts.filter(Boolean).map((part, i) => <Fragment key={i}>{i > 0 && ' · '}{part}</Fragment>);
  const inTrash = (pages: PageEntry[]) => {
    const n = pages.filter((p) => p.page.trashed).length;
    return n > 0 && t('access.someInTrash', {n});
  };
  /** Somebody who has nothing here but a computer is called what the owner called them. */
  const guestName = (person: PersonRow) => devices.find((d) => d.use === 'new' && d.subject === person.subject)?.personName;
  const personName = (person: PersonRow) => guestName(person) ?? (person.emails.length === 0
    ? t(person.library || person.suspended ? 'access.memberNoEmail' : 'access.personNoEmail') : person.emails.join(comma));
  const personRow = (person: PersonRow) => {
    const nameless = person.emails.length === 0 && !guestName(person);
    const name = personName(person);
    const usable = person.pages.some((p) => !p.invalid);
    // An admin already has every page; for the others, name what comes on top.
    const pages = person.library === 'manage' ? [] : person.pages;
    const editable = pages.filter((p) => p.level === 'edit' && !p.invalid).length;
    const level = person.library ?? (usable ? pagesLevel(pages) : null);
    // Even a suspended person can open what is open to everyone.
    const label = level ? t(LEVEL[level]) : t(audiences.length > 0 || is !== 'whole' ? 'access.onlyOpen' : 'access.nothing');
    // Their entries among the members can be changed here, but nobody can lock themselves out.
    const self = person.members.some(({subject, email}) => (subject !== null && subject === info.you.subject) || (!!email && email === info.you.email?.toLowerCase()));
    const mayChange = person.members.length > 0 && !self;
    const role = mayChange && !person.suspended && person.library !== null;
    const nothing = (person.suspended || person.invalid) && !hasAccess(person);
    const extra = pages.length > 0 && (person.suspended ? count(pages.length, 'access.stillOnePage', 'access.stillPages')
      : person.library && editable > 0 ? count(editable, 'access.canEditOnePage', 'access.canEditPages') : countPages(pages.length));
    const showPages = show({title: name, pages});
    return (
      <Row
        key={person.key}
        icon={nameless ? <Glyph><UserRound /></Glyph> : <Monogram name={name} round />}
        name={nameless ? <span title={person.subject ?? undefined}>{name}</span> : name}
        dim={nothing}
        detail={dotted(
          self && t('access.youLabel'),
          person.library && t(person.library === 'manage' ? 'access.wholeLibrary' : 'access.memberPages'),
          person.suspended && t(nothing ? 'access.suspended' : 'access.suspendedMember'),
          // Beside the role there is no room for them.
          role && extra ? <PagesLink name={name} label={extra} onClick={showPages} /> : extra,
          // Not how many: shares of a page and of one under it count the same pages twice.
          pages.some((p) => p.under) && t(pages.length === 1 ? 'sharePages.grantUnder' : 'sharePages.grantUnderMany'),
          inTrash(pages),
          person.invalid ? t('access.inviteInvalid') : person.waiting && t('sharePage.waiting'),
        )}
        action={(
          <span className="flex flex-wrap items-center gap-x-1 gap-y-1">
            {!role && (pages.length > 0
              ? <PagesButton name={`${name}, ${countPages(pages.length)}`} label={label} onClick={showPages} />
              : <Level>{label}</Level>)}
            {role && (
              <RoleSelect
                name={t('members.changeRole', {name})}
                value={person.library === 'manage' ? 'admin' : 'viewer'}
                disabled={changing}
                onChange={(next) => void setRole(person, next)}
              />
            )}
            {mayChange && (
              <IconButton size="sm" aria-label={t('members.remove', {name})} title={t('members.remove', {name})} disabled={changing} onClick={() => void remove(person, name)}>
                <Trash2 className="h-4 w-4" />
              </IconButton>
            )}
          </span>
        )}
      />
    );
  };
  const computerRow = (computer: LibraryDevice) => {
    const {id, name, use, subject, email, refused: away} = computer;
    const person = people.find((p) => p.subject === subject || (email !== null && p.emails.includes(email.toLowerCase())));
    const pages = person && person.library !== 'manage' ? person.pages.filter((p) => !p.invalid) : [];
    const editable = pages.filter((p) => p.level === 'edit').length;
    const may = use === 'me' ? [t('computers.yours'), t('computers.every')] : [
      use === 'new' ? computer.personName : person && personName(person),
      person?.library && t(person.library === 'manage' ? 'access.wholeLibrary' : 'access.memberPages'),
      pages.length > 0 && (editable > 0 ? count(editable, 'access.canEditOnePage', 'access.canEditPages') : countPages(pages.length)),
      use === 'new' && pages.length === 0 && t('computers.publicOnly'),
    ];
    return (
      <Row
        key={id}
        icon={<Glyph><Laptop /></Glyph>}
        name={name}
        dim={away !== null}
        detail={dots(
          ...may.map((part) => part || null),
          away === 'device-owner-signed-out' ? t('computers.ownerAway') : computer.active ? t('computers.active')
            : computer.lastSeenAt ? t('computers.last', {when: timeAgo(computer.lastSeenAt, locale, t('access.justNow'))}) : t('computers.never'),
        )}
        action={(
          <IconButton size="sm" aria-label={t('members.remove', {name})} title={t('members.remove', {name})} disabled={changing} onClick={() => void removeComputer(computer)}>
            <Trash2 className="h-4 w-4" />
          </IconButton>
        )}
      />
    );
  };
  const ownSignIn = summary.trustedIssuers.some(isOpenBook);
  const otherSignIns = summary.trustedIssuers.filter((issuer) => !isOpenBook(issuer)).map(providerName).join(comma);
  const audienceRow = ({who, level, library, pages}: AudienceRow) => {
    const name = t(AUDIENCE[who].name);
    const closed = pages.filter((p) => p.form && !p.form.accepting).length;
    const rows = pages.reduce((sum, p) => sum + (p.rows ?? 0), 0);
    const total = level === 'answer' ? count(pages.length, 'access.oneForm', 'access.forms') : countPages(pages.reduce((sum, p) => sum + 1 + (p.under ?? 0), 0));
    const label = t(closed > 0 && closed === pages.length ? 'access.formClosed' : LEVEL[level]);
    const note = who === 'link' && level === 'view' && t('access.commentSignedIn');
    return (
      <Row
        key={who}
        icon={<Glyph>{AUDIENCE[who].icon}</Glyph>}
        name={name}
        detail={dots(
          library && t(library === 'all' ? 'access.wholeLibrary' : 'access.defaultPages'),
          pages.length > 0 && total,
          rows > 0 && databaseRows(t, rows),
          inTrash(pages),
          closed > 0 && closed < pages.length && t('access.someClosed', {n: closed}),
          pages.length === 0 && note,
          who === 'signedIn' && (ownSignIn ? t('access.withAccount') : otherSignIns !== '' && t('access.through', {list: otherSignIns})),
        )}
        action={pages.length > 0
          ? <PagesButton name={`${name}, ${total}`} label={label} onClick={show({title: name, pages, note: note || undefined})} />
          : <Level>{label}</Level>}
      />
    );
  };
  const appRow = (token: AgentTokenMeta) => (
    <Row
      key={token.id}
      icon={<Monogram name={token.name} />}
      name={token.name}
      dim={!agents.enabled}
      detail={dots(
        t(token.scope === 'write' ? 'access.readWrite' : 'access.readOnly'),
        worksOverWeb(token, agents) && t(webOn || !here ? 'access.alsoWeb' : 'access.webLater'),
        token.lastUsedAt ? t('access.lastUsed', {when: timeAgo(token.lastUsedAt, locale, t('access.justNow'))}) : t('access.neverUsed'),
      )}
    />
  );

  const folded = <T,>(rows: T[], all: boolean): T[] => (all || rows.length <= FOLD_AT ? rows : rows.slice(0, FOLD_AT));
  const shownPeople = folded(people, allPeople);
  const shownApps = folded(agents.tokens, allApps);
  const writes = agents.tokens.some((token) => token.scope === 'write');
  const directPages: PageEntry[] = agents.directPages.map((page) => ({key: page.id, page}));
  const openListed = (id: string) => {
    setList(null);
    setHud((draft) => {
      draft.settings.open = false;
      return draft;
    });
    selectPage(id);
  };

  return screen(
    <>
      {is === 'roster' ? <p role="status" className="text-sm text-muted-foreground">{t('access.outdated')}</p> : <div role="status" className="flex items-start gap-3 rounded-lg border border-border bg-muted/40 px-3.5 py-3">
        {strip.dot && <span aria-hidden="true" className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', strip.dot)} />}
        <div className="min-w-0">
          <p className="text-sm font-medium wrap-anywhere">{strip.title}</p>
          <p className="text-xs text-muted-foreground wrap-anywhere">{strip.hint}</p>
        </div>
      </div>}
      {/* Nobody gets as far as a library that is kept in this browser. */}
      {!browserLocalLibrary && <Visitors key={client.connectionBaseUrl} info={info} summary={whole} web={web} host={host} network={lan} again={load} />}
    </>,
    <>
      <Group
        id={SETTINGS_SECTION_PEOPLE}
        title={t('access.peopleTitle')}
        action={is !== 'partial' && !adding && (
          <Button variant="outline" size="sm" onClick={() => {setAdded(null); setAdding(true);}}><UserPlus className="h-4 w-4" />{t('visitors.addMember')}</Button>
        )}
        above={(
          <>
            {adding && (
              <AddMember
                onCancel={() => setAdding(false)}
                onAdded={(who) => {
                  setAdding(false);
                  setAdded(who);
                  setRefused(null);
                  void load();
                }}
              />
            )}
            {browserLocalLibrary && (adding || added || people.length > 0) && <p className="text-xs text-muted-foreground">{t('members.browserLocalNotice')}</p>}
            <div role="status">
              {added && !browserLocalLibrary && (
                <div className="flex flex-col items-start gap-2 rounded-md bg-muted px-3 py-2.5 text-sm">
                  <p className="w-full break-words">
                    <strong className="font-medium">{t('sharePage.noEmail')}</strong>{locale === 'ja' || locale === 'zh' ? '' : ' '}
                    {t(address ? 'visitors.memberSend' : 'visitors.memberSendLater', {who: added})}
                  </p>
                  {address && <CopyButton text={address} label={t('visitors.copyAddress')} />}
                </div>
              )}
            </div>
            {refused?.of === 'people' && <p role="alert" className="text-sm">{t('members.actionError', {error: refused.why})}</p>}
          </>
        )}
      >
        {summary.ownerSubject === null ? (
          <Row icon={<Glyph><Laptop /></Glyph>} name={here ? t('access.youHere', {device}) : t('access.youLabel')}
            detail={t(here || browserLocalLibrary ? 'access.noAccount' : 'access.noOwner')} />
        ) : (
          <Row
            icon={<Monogram name={displayName} round />}
            name={displayName}
            detail={[isYou && !elsewhere && t('access.youLabel'), displayName !== t('access.owner') && t('access.owner'), ownerName !== displayName && ownerName].filter(Boolean).join(' · ')}
            action={<Level>{t('access.canManage')}</Level>}
          />
        )}
        {shownPeople.map(personRow)}
        {shownPeople.length < people.length && <ShowAll count={people.length} onClick={() => setAllPeople(true)} />}
        {is !== 'roster' && audiences.map(audienceRow)}
        {otherSignIns !== '' && (
          <Row icon={<Glyph><LogIn /></Glyph>} name={t(ownSignIn ? 'access.otherSignIns' : 'access.onlySignIns', {list: otherSignIns})} />
        )}
        {summary.emailAuthority !== null && !isOpenBook(summary.emailAuthority) && (
          <Row icon={<Glyph><Mail /></Glyph>} name={t('access.emailVia', {service: providerName(summary.emailAuthority)})} />
        )}
        {summary.membersFollowLibrary && (
          <Row icon={<Glyph><Library /></Glyph>} name={t('access.linkedLibrary')} detail={t('access.linkedLibraryHint')} />
        )}
      </Group>

      {(devices.length > 0 || refused?.of === 'computers') && (
        <Group
          id={SETTINGS_SECTION_COMPUTERS}
          title={t('computers.title')}
          above={refused?.of === 'computers' && <p role="alert" className="text-sm">{t('members.actionError', {error: refused.why})}</p>}
        >
          {devices.map(computerRow)}
        </Group>
      )}

      {is === 'roster' ? null : is === 'partial' ? <p className="text-xs text-muted-foreground">{t('access.restElsewhere')}</p> : <Group title={t('access.appsTitle')} onManage={browserLocalLibrary ? undefined : manage('agents')}>
        {agents.tokens.length === 0 && <Row name={t('access.noApps')} />}
        {!agents.enabled && agents.tokens.length > 0 && <Row name={t('access.appsOff')} detail={t('access.appsOffHint')} />}
        {shownApps.map(appRow)}
        {shownApps.length < agents.tokens.length && <ShowAll count={agents.tokens.length} onClick={() => setAllApps(true)} />}
        {writes && (
          <Row
            name={t(agents.edits === 'direct' ? 'access.editsDirect' : 'access.editsWait')}
            detail={t(agents.edits === 'direct' ? 'access.editsDirectHint' : 'access.editsWaitHint')}
          />
        )}
        {writes && agents.edits !== 'direct' && directPages.length > 0 && (
          <Row
            name={t('access.directPages')}
            detail={dots(countPages(directPages.length), inTrash(directPages))}
            action={<PagesButton name={t('access.directPages')} label={t('access.showPages')} onClick={show({title: t('access.directPages'), pages: directPages})} />}
          />
        )}
      </Group>}

      <Dialog open={list !== null} onOpenChange={(open) => { if (!open) setList(null); }}>
        <DialogContent
          size="sm"
          {...(!list?.note && {'aria-describedby': undefined})}
          className="grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden"
          // Without a trigger of its own, the dialog doesn't know where to return.
          onCloseAutoFocus={(e) => { e.preventDefault(); opener.current?.focus(); }}
        >
          <DialogHeader>
            <DialogTitle className="pr-6 wrap-anywhere">{list?.title}</DialogTitle>
            {list?.note && <DialogDescription>{list.note}</DialogDescription>}
          </DialogHeader>
          <ul className="ob-ring-inside -mx-2.5 flex min-h-0 flex-col overflow-y-auto p-0.5">
            {list?.pages.map(({key, page, level, form, invalid, rows, under}) => {
              const note = [
                invalid ? t('access.inviteInvalid') : level && t(LEVEL[level]),
                form && t(form.kind === 'database' ? 'access.formLink' : 'access.formPage'),
                form && !form.accepting && t('access.formClosed'),
                !!under && t(under === 1 ? 'sharePages.underOne' : 'sharePages.underMany', {n: under}),
                !!rows && databaseRows(t, rows),
                page.trashed && t('access.inTrash'),
              ].filter(Boolean).join(' · ');
              const text = (
                <span className="min-w-0 flex-1">
                  <span className="block text-sm wrap-anywhere">{page.name?.trim() || t('common.untitled')}</span>
                  {note && <span className="block text-xs text-muted-foreground">{note}</span>}
                </span>
              );
              return (
                <li key={key}>
                  {page.trashed ? <div className="flex min-h-control-lg items-center px-2 py-1.5">{text}</div> : (
                    <button
                      type="button"
                      className="flex min-h-control-lg w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-hover focus-visible:outline-hidden focus-visible:shadow-[var(--ring-control)]"
                      onClick={() => openListed(page.id)}
                    >
                      {text}
                      <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <DialogFooter><Button variant="outline" onClick={() => setList(null)}>{t('access.done')}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </>,
    elsewhere ? null : ownerName,
  );
}

/** "2 minutes ago", localized by Intl. */
function timeAgo(iso: string, locale: string, justNow: string): string {
  const secs = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (secs < 60) return justNow;
  const rtf = new Intl.RelativeTimeFormat(locale, {numeric: 'auto'});
  if (secs < 3600) return rtf.format(-Math.round(secs / 60), 'minute');
  if (secs < 86400) return rtf.format(-Math.round(secs / 3600), 'hour');
  return rtf.format(-Math.round(secs / 86400), 'day');
}
