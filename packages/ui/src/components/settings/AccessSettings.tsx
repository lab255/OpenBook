import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react';
import {ChevronRight, FileInput, Globe, Laptop, Library, Link2, Loader2, LogIn, Mail, UserCheck, UserRound, Wifi} from 'lucide-react';
import {DEFAULT_ACCOUNT_URL, type AccessSummary, type AgentTokenMeta, type InstanceInfo, type ServerInfo} from '@book.dev/sdk';
import {useData} from '@/data';
import {useForwarding, useHud, useNavigation, useOptionalAccount, usePlatformCapabilities, useTranslation} from '@/providers';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {initialsOf, monogramHue} from '@/components/ProfileAvatar';
import {accountPerson} from '@/components/account/accountPerson';
import {SettingsScreen} from '@/components/settings/primitives';
import {isForbidden, isSignedOut} from '@/components/settings/adminGate';
import {accessRows, hasAccess, pagesLevel, worksOverWeb, type AccessLevel, type AudienceRow, type PageEntry, type PersonRow} from '@/lib/accessRows';
import {databaseRows, isThisComputersLibrary, networkAudience, networkPages, opensNothing} from '@/lib/networkAudience';
import {SETTINGS_SECTION_PEOPLE, type SettingsTab} from '@/lib/hud';
import {copyText} from '@/lib/pageActions';
import {SETTINGS_SECTION_NETWORK} from '@/lib/settingsIndex';
import {isMacPlatform} from '@/lib/shortcuts';
import {STATUS_DOT_CLASS} from '@/lib/statusStyles';
import {cn} from '@/lib/utils';
import type {TKey} from '@/i18n';

/**
 * Settings → Access: everyone and everything that can open this library. It only
 * reads; "Manage" leads to the screens that change things. Who holds a grant comes
 * from the library (`GET /api/access`), whether they can reach it from this app.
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

function Group({title, onManage, children}: {title: string; onManage?: () => void; children: ReactNode}) {
  const {t} = useTranslation();
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <div className="flex min-h-control-sm items-center justify-between gap-3">
        <h4 className="text-sm font-semibold">{title}</h4>
        {onManage && (
          <Button variant="outline" size="sm" aria-label={t('access.manageGroup', {group: title})} onClick={onManage}>
            {t('access.manage')}
          </Button>
        )}
      </div>
      <ul className="divide-y divide-border rounded-lg border border-border">{children}</ul>
    </section>
  );
}

const ICON = 'flex h-7 w-7 shrink-0 items-center justify-center';

function CopyButton({text}: {text: string}) {
  const {t} = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!(await copyText(text))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return <Button variant="outline" size="sm" className="text-foreground" onClick={() => void copy()}>{t(copied ? 'access.copied' : 'access.copy')}</Button>;
}

function Row({icon, name, detail, action, inline, dim}: {
  icon?: ReactNode;
  name: ReactNode;
  detail?: string;
  action?: ReactNode;
  /** Keep the action beside the text in a narrow window: it is short. */
  inline?: boolean;
  /** What the row shows doesn't work at the moment. */
  dim?: boolean;
}) {
  return (
    <li className={cn('flex min-h-14 items-center gap-x-3 gap-y-1 px-3.5 py-2.5', !inline && 'max-sm:flex-wrap')}>
      <span className={cn(ICON, dim && 'opacity-50')} aria-hidden="true">{icon}</span>
      <div className="min-w-0 flex-1 max-sm:basis-[60%]">
        <p className={cn('text-sm font-medium wrap-anywhere', dim && 'text-muted-foreground')}>{name}</p>
        {detail && <p className="text-xs text-muted-foreground wrap-anywhere">{detail}</p>}
      </div>
      {action && (
        <div className={cn('flex shrink-0 items-center justify-end text-xs text-muted-foreground', !inline && 'max-sm:w-full max-sm:justify-start max-sm:pl-10')}>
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

export default function AccessSettings() {
  const client = useData();
  const {t, locale} = useTranslation();
  const {setHud} = useHud();
  const {selectPage} = useNavigation();
  const {serverControls, browserLocalLibrary} = usePlatformCapabilities();
  const account = useOptionalAccount();
  const {supported: hasWebAddress, enabled: webOn, status, host, errorClass, siteVisibility, retryPending, ownedByOther, waitsFor, needsTurn} = useForwarding();

  const [facts, setFacts] = useState<{summary: AccessSummary; partial: boolean; info: InstanceInfo; network: ServerInfo | null} | null>(null);
  const [failure, setFailure] = useState<'signedOut' | 'forbidden' | 'outdated' | 'failed' | null>(null);
  const [allPeople, setAllPeople] = useState(false);
  const [allApps, setAllApps] = useState(false);
  const [list, setList] = useState<PageList | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const reads = useRef(0);
  const lastRead = useRef(0);

  const load = useCallback(async () => {
    const read = ++reads.current;
    const [summary, info, network] = await Promise.allSettled([client.getAccessSummary(), client.getInstanceInfo(), serverControls?.info()]);
    if (read !== reads.current) return;
    lastRead.current = Date.now();
    // Nobody may read the summary over a server until someone owns the library. That everyone can
    // get in is the most important thing to know then, and the library says so to anyone.
    const unowned = info.status === 'fulfilled' && info.value.claimed === false;
    if (info.status === 'rejected' || (summary.status === 'rejected' && !(unowned && isForbidden(summary.reason)))) {
      const reason: unknown = summary.status === 'rejected' ? summary.reason : info.status === 'rejected' ? info.reason : null;
      setFailure(isSignedOut(reason) ? 'signedOut' : isForbidden(reason) ? 'forbidden' : /\(404\b/.test(String(reason)) ? 'outdated' : 'failed');
      return;
    }
    setFacts({
      summary: summary.status === 'fulfilled' ? summary.value : unownedSummary(info.value),
      partial: summary.status === 'rejected',
      info: info.value,
      network: network.status === 'fulfilled' ? network.value ?? null : null,
    });
    setFailure(null);
  }, [client, serverControls]);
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

  const manage = (tab: SettingsTab, section: string | null = null) => () => setHud((draft) => {
    draft.settings.tab = tab;
    draft.settings.section = section;
    return draft;
  });

  const screen = (children: ReactNode) => (
    <SettingsScreen title={t('access.title')} description={t('access.description')}>{children}</SettingsScreen>
  );
  // Rows that were read stay while a later read fails, but never as if they were current.
  if (failure) {
    return screen(
      <div role="alert" className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">
          {t(failure === 'signedOut' ? 'access.signedOut' : failure === 'forbidden' ? 'access.adminOnly' : failure === 'outdated' ? 'access.outdated' : 'access.failed')}
        </p>
        {(failure === 'failed' || failure === 'signedOut') && <Button variant="outline" size="sm" onClick={() => void load()}>{t('access.tryAgain')}</Button>}
      </div>,
    );
  }
  if (!facts) {
    return screen(<Loader2 role="status" aria-label={t('access.loading')} className="h-4 w-4 animate-spin text-muted-foreground" />);
  }

  const {summary, partial, info, network} = facts;
  const count = (n: number, one: TKey, many: TKey) => t(n === 1 ? one : many, {n});
  const countPages = (n: number) => count(n, 'access.onePage', 'access.pages');
  const comma = locale === 'ja' || locale === 'zh' ? '、' : ', ';
  const hints = (...parts: Array<string | false>) => parts.filter(Boolean).join(locale === 'ja' || locale === 'zh' ? '' : ' ');
  const device = t(isMacPlatform ? 'access.mac' : 'access.computer');

  // ── Where the library is, and who is looking at it ────────────────────────
  const here = Boolean(serverControls) && isThisComputersLibrary(client);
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
  const {agents} = summary;
  const apps = agents.enabled ? agents.tokens : [];
  const online = webOn && status === 'online';
  // Unread counts as open: better to name someone who can't get in than to leave someone out.
  const signInOnly = siteVisibility !== null && siteVisibility !== 'public' && siteVisibility !== 'published';

  /** You, then everyone in the rows below, widest first. Over a web address, only who that lets in. */
  const openTo = (overWeb: boolean): string => {
    // An address for anyone signed in opens to them what is open to everyone.
    const membersOnly = overWeb && signInOnly && siteVisibility !== 'authenticated';
    const shown = membersOnly ? audiences.filter((a) => a.who !== 'link' && a.who !== 'formLink') : audiences;
    const reaching = !overWeb ? apps : signInOnly ? [] : apps.filter((token) => worksOverWeb(token, agents));
    const forms = shown.filter((a) => a.level === 'answer').reduce((n, a) => n + a.pages.length, 0);
    const everyone = shown.some((a) => a.who === 'reach');
    const names = shown.map(({who, library, level, pages}) =>
      who === 'reach' ? t(level === 'edit' ? 'access.allReachingEdit' : 'access.allReachingView')
        : who === 'link' && !(overWeb && signInOnly) ? (library ? t('access.everyone') : count(pages.length, 'access.oneLink', 'access.links'))
          : (who === 'link' || who === 'signedIn') && t(library === 'all' ? 'access.allSignedInEdit' : 'access.everyoneSignedIn'));
    return [
      !everyone && t('access.you'),
      ...new Set(names),
      forms > 0 && count(forms, 'access.oneForm', 'access.forms'),
      open.length > 0 && count(open.length, 'access.onePerson', 'access.people'),
      reaching.length > 0 && count(reaching.length, 'access.oneApp', 'access.apps'),
    ].filter(Boolean).join(comma);
  };

  const strip = ((): {dot: string | null; title: string; hint: string} => {
    const off = 'bg-muted-foreground/40';
    const lanHint = lan === 'on' ? !opensNothing(lanAudience) && lanText('access.lanToo', 'access.lanNone') : lan === 'unknown' && t('access.lanUnknownHint');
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
    if (online) return {dot: STATUS_DOT_CLASS.ok, title: t('access.online', {who: openTo(true)}), hint: hints(awake, lanHint)};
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
      title: t('access.private', {device}),
      hint: hints(
        apps.length > 0 ? count(apps.length, 'access.privateOneApp', 'access.privateApps') : t('access.privateNone'),
        open.length + audiences.length > 0 && t('access.privateShared'),
      ),
    };
  })();

  // ── Rows ──────────────────────────────────────────────────────────────────
  const show = (next: PageList) => (from: HTMLElement) => {
    opener.current = from;
    setList(next);
  };
  const dots = (...parts: Array<string | false | null>) => parts.filter(Boolean).join(' · ');
  const inTrash = (pages: PageEntry[]) => {
    const n = pages.filter((p) => p.page.trashed).length;
    return n > 0 && t('access.someInTrash', {n});
  };
  const personRow = (person: PersonRow) => {
    const nameless = person.emails.length === 0;
    const name = nameless ? t(person.library || person.suspended ? 'access.memberNoEmail' : 'access.personNoEmail') : person.emails.join(comma);
    const usable = person.pages.some((p) => !p.invalid);
    // An admin already has every page; for the others, name what comes on top.
    const pages = person.library === 'manage' ? [] : person.pages;
    const editable = pages.filter((p) => p.level === 'edit' && !p.invalid).length;
    const level = person.library ?? (usable ? pagesLevel(pages) : null);
    // Even a suspended person can open what is open to everyone.
    const label = level ? t(LEVEL[level]) : t(audiences.length > 0 ? 'access.onlyOpen' : 'access.nothing');
    const nothing = (person.suspended || person.invalid) && !hasAccess(person);
    return (
      <Row
        key={person.key}
        icon={nameless ? <Glyph><UserRound /></Glyph> : <Monogram name={name} round />}
        name={nameless ? <span title={person.subject ?? undefined}>{name}</span> : name}
        dim={nothing}
        detail={dots(
          person.library && t(person.library === 'manage' ? 'access.wholeLibrary' : 'access.memberPages'),
          person.suspended && t(nothing ? 'access.suspended' : 'access.suspendedMember'),
          pages.length > 0 && (person.suspended ? count(pages.length, 'access.stillOnePage', 'access.stillPages')
            : person.library && editable > 0 ? count(editable, 'access.canEditOnePage', 'access.canEditPages') : countPages(pages.length)),
          // Not how many: shares of a page and of one under it count the same pages twice.
          pages.some((p) => p.under) && t(pages.length === 1 ? 'sharePages.grantUnder' : 'sharePages.grantUnderMany'),
          inTrash(pages),
          person.invalid ? t('access.inviteInvalid') : person.waiting && t('access.waiting'),
        )}
        action={pages.length > 0
          ? <PagesButton name={`${name}, ${countPages(pages.length)}`} label={label} onClick={show({title: name, pages})} />
          : <Level>{label}</Level>}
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
  const address = host ? `https://${host}` : null;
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
      <div role="status" className="flex items-start gap-3 rounded-lg border border-border bg-muted/40 px-3.5 py-3">
        {strip.dot && <span aria-hidden="true" className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', strip.dot)} />}
        <div className="min-w-0">
          <p className="text-sm font-medium wrap-anywhere">{strip.title}</p>
          <p className="text-xs text-muted-foreground wrap-anywhere">{strip.hint}</p>
        </div>
      </div>

      <Group title={t('access.peopleTitle')} onManage={manage('sharing', SETTINGS_SECTION_PEOPLE)}>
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
        {audiences.map(audienceRow)}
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

      {partial ? <p className="text-xs text-muted-foreground">{t('access.restElsewhere')}</p> : <Group title={t('access.appsTitle')} onManage={browserLocalLibrary ? undefined : manage('agents')}>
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

      {hasWebAddress && here && (
        <Group title={t('access.webTitle')} onManage={manage('sharing')}>
          <Row
            inline
            icon={<Glyph><Globe /></Glyph>}
            name={webOn ? host ?? t('access.connecting') : t('access.off')}
            detail={t(!webOn ? 'access.webOff' : online ? (signInOnly ? 'access.webSignIn' : 'access.webOn') : status === 'connecting' ? 'access.connecting' : 'access.offline')}
            action={webOn && address && <CopyButton text={address} />}
          />
        </Group>
      )}

      {lan && serverControls?.publish && (
        <Group title={t('access.lanTitle')} onManage={manage('sharing', SETTINGS_SECTION_NETWORK)}>
          <Row
            inline
            icon={<Glyph><Wifi /></Glyph>}
            name={(lan === 'on' && network?.lanAddress) || t('access.lanDevices')}
            detail={lan === 'on'
              ? lanText('access.lanOpen', 'access.lanNone')
              : t(lan === 'unknown' ? 'access.lanUnknown' : 'access.off')}
            action={lan === 'unknown' ? (
              <Button variant="outline" size="sm" className="text-foreground" onClick={() => void load()}>{t('access.tryAgain')}</Button>
            ) : lan === 'on' && network?.lanAddress && <CopyButton text={network.lanAddress} />}
          />
        </Group>
      )}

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
          <ul className="-mx-2.5 flex min-h-0 flex-col overflow-y-auto p-0.5">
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
