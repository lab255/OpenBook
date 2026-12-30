import {useCallback, useEffect, useId, useRef, useState} from 'react';
import {Check, Link2, Loader2, Trash2, Users} from 'lucide-react';
import {visitorAccess, type AclLevel, type EffectiveVisibility, type PageAcl, type PageVisibility, type SharingKept} from '@book.dev/sdk';
import {enabledFormBlockId, formBlockReadyForSubmissions} from '@/blockeditor/formBlock';
import {openKitPanel} from '@/blockeditor/kit/kitPanel';
import {isInstanceOwner} from '@/components/settings/adminGate';
import {Button} from '@/components/ui/button';
import {DANGER_OUTLINE} from '@/components/ui/danger-app-classes';
import {DIALOG_EXIT_MS, DialogDescription, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {IconButton} from '@/components/ui/icon-button';
import {InfoTip} from '@/components/ui/info-tip';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Select} from '@/components/ui/select';
import {Switch} from '@/components/ui/switch';
import type {TKey} from '@/i18n';
import {copyPageLink, pageLinkUrl} from '@/lib/pageActions';
import {isBlank, shownName} from '@/lib/shownName';
import {useOpenAddress} from '@/lib/useOpenAddress';
import {cn} from '@/lib/utils';
import {useHud, usePlatformCapabilities, useTranslation} from '@/providers';
import {AddressStep} from './AddressStep';
import {ChoiceList, type Choice} from './ChoiceList';
import {FormLine, type FormReach} from './FormLine';
import {Line} from './Line';
import {KeptAsTheyAre, SharePagesUnder} from './SharePagesUnder';
import {StopSharing} from './StopSharing';
import {usualAccess, useSharing, type Loaded} from './useSharing';
import {personName, whoCanOpen} from './words';

/** For the dialog itself: whatever gets the keyboard stops above the foot. The dialog has the focus
 *  as it opens, without a ring: a ring is for what can be used. */
export const SHARE_DIALOG = 'scroll-pb-32 outline-hidden';

/** A longer list of people folds to this many lines: the question above it stays in sight. */
const PEOPLE = 3;

const LINK = 'self-start text-xs text-muted-foreground underline underline-offset-2 transition-colors hover:text-foreground';

const SECTION = 'flex flex-col gap-4 border-t border-border pt-4';

const SCOPE: Record<EffectiveVisibility, TKey> = {restricted: 'sharePage.onlyAdded', members: 'sharePage.members', authenticated: 'sharePage.accounts', public: 'sharePage.link'};

function CopyLink({pageId, primary = false}: {pageId: string; primary?: boolean}) {
  const {t} = useTranslation();
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const Icon = copied ? Check : Link2;
  return (
    <Button
      variant={primary ? 'default' : 'outline'}
      size="sm"
      className="shrink-0"
      onClick={() => void copyPageLink(pageId).then((done) => {
        if (!done) return;
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1500);
      })}
    >
      <Icon className="h-4 w-4" />
      <span aria-live="polite">{t(copied ? 'share.copied' : 'share.copyLink')}</span>
    </Button>
  );
}

/** Everything in the Share dialog. It lives as long as the dialog is open. */
export function SharePanel({pageId, canManage, onClose}: {pageId: string; canManage: boolean; onClose: () => void}) {
  const {t, locale} = useTranslation();
  const {setHud} = useHud();
  const {supported: hasAddress, publishedHost, siteVisibility: gate, siteVisibilityUnread} = useOpenAddress();
  const siteVisibility = siteVisibilityUnread ? null : gate;
  const {now, busy, page, load, ...change} = useSharing(pageId, canManage, publishedHost);
  const browserLocal = usePlatformCapabilities().browserLocalLibrary === true;
  const onlyHere = !browserLocal && hasAddress && !publishedHost;

  const [view, setView] = useState<'page' | 'stop' | 'address'>('page');
  const [later, setLater] = useState(false);
  const [everyone, setEveryone] = useState(false);
  const [error, setError] = useState<{at: 'who' | 'under' | 'add' | 'people' | 'listing' | 'stop'; text: TKey} | null>(null);
  // Whether to take in the pages under it, while the page isn't shared yet.
  const [wantUnder, setWantUnder] = useState(true);
  const [asked, setAsked] = useState<EffectiveVisibility | null>(null);
  const [invitee, setInvitee] = useState('');
  const [level, setLevel] = useState<AclLevel>('read');
  const [added, setAdded] = useState<{who: string; email: boolean} | null>(null);
  /** What came of stopping. The answer can get lost, and so can your own access. */
  const [stopped, setStopped] = useState<{is: 'done'; people: boolean} | {is: 'not' | 'unknown'} | null>(null);
  const inviteeField = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();

  const state = now?.is === 'ok' ? now.state : null;
  const info = state?.info ?? null;
  const settings = state?.settings ?? null;
  const sharing = state?.sharing ?? null;
  const grants = state?.grants ?? [];
  const scope: PageVisibility = settings?.visibility ?? 'inherit';
  const above = settings?.above;
  const usual = state && usualAccess(state);
  const value = scope === 'inherit' ? usual : scope;
  const reached = !!settings && !settings.ownAccess && scope !== 'restricted';
  const abovePeople = reached ? sharing?.above ?? [] : [];
  const moreAbove = reached ? sharing?.moreAbove ?? 0 : 0;
  const people = new Set([...grants, ...abovePeople].map(personName)).size + moreAbove;
  const owned = !!info && (info.claimed ?? !!info.ownerSubject);
  const comma = locale === 'ja' || locale === 'zh' ? '、' : ', ';
  const nameOf = (one: {name: string | null} | null | undefined) => shownName(one?.name && !isBlank(one.name) ? one.name : t('common.untitled'));
  const peopleCount = (n: number) => t(n === 1 ? 'access.onePerson' : 'access.people', {n});

  const active = state?.members?.filter(({status, subject}) => status === 'active' && subject !== info?.ownerSubject) ?? null;
  const admins = active && active.some(({role}) => role === 'admin');
  const address = publishedHost ? siteVisibility ?? 'unread' : hasAddress ? null : 'elsewhere';
  const library = info && owned ? visitorAccess({library: info, address}).access : null;
  const visitors = address === 'unread' && (library === 'shared' || library === 'every') ? 'unread' : library;
  const closed = visitors === 'nothing' || visitors === 'accounts' ? 'sharePage.visitorsOff' : visitors === 'nothingAtAddress' ? 'sharePage.visitorsOffAt' : null;

  // One choice for the whole page. An older share counts as this page only, until the pages
  // under it are included for everybody.
  const shares = [...(scope === 'inherit' ? [] : [!!settings?.under]), ...grants.map((grant) => !!grant.under)];
  const mayInclude = !!sharing && sharing.people.allowed && sharing.visibility.allowed;
  const include = !!sharing && (shares.length > 0 ? shares.every(Boolean) : wantUnder && mayInclude);
  const stillUnder = settings?.underVisibility ?? (settings?.under && !include && scope !== 'inherit' ? scope : undefined);

  // Nothing is shared and nobody could get there: the address comes first.
  const first = canManage && onlyHere && !later && !!state && shares.length === 0;
  const shown = view === 'stop' && sharing?.stop ? 'stop' : canManage && onlyHere && (first || view === 'address') ? 'address' : 'page';
  const was = useRef(shown);
  useEffect(() => {
    if (was.current === shown) return;
    was.current = shown;
    // What had the focus is gone. The question about stopping puts it on its safe answer.
    if (shown !== 'stop') root.current?.closest<HTMLElement>('[role=dialog]')?.focus();
  }, [shown]);

  // A question is about what was shown when it was asked.
  useEffect(() => setAsked(null), [state]);

  const run = async (at: NonNullable<typeof error>['at'], made: Promise<{error: TKey | null; now: Loaded}>): Promise<boolean> => {
    setError(null);
    setStopped(null);
    setAsked(null);
    const {error: text} = await made;
    if (text) setError({at, text});
    return !text;
  };
  /** Says what is known about stopping, whatever came of the request. */
  const stop = async () => {
    const people = grants.length > 0;
    setError(null);
    const {error: text, now: after} = await change.stop();
    const left = after.is === 'ok' ? after.state.sharing : null;
    if (left?.stop && text) return setError({at: 'stop', text});
    setView('page');
    setAdded(null);
    // After an error it counts as stopped only if the server says that nothing is left.
    return setStopped(left?.stop ? null : text && !left ? {is: 'unknown'} : {is: 'done', people});
  };
  const loadAgain = async () => {
    const after = await load();
    if (stopped?.is === 'unknown' && after.is === 'ok' && after.state.sharing) setStopped(after.state.sharing.stop ? {is: 'not'} : {is: 'done', people: false});
  };
  const problem = (at: NonNullable<typeof error>['at']) => error?.at === at && <p role="alert" className="text-xs text-destructive">{t(error.text)}</p>;

  /** The usual access is kept as such, so that the page goes on following it. */
  const toScope = (next: EffectiveVisibility): PageVisibility => (next === usual ? 'inherit' : next);
  const keptBy = (next: EffectiveVisibility | null): (SharingKept | null) => (next && !include ? sharing?.keeps?.[toScope(next)] ?? null : null);
  const lostBy = (next: EffectiveVisibility | null) => (next && !include ? sharing?.othersLose?.[toScope(next)] ?? null : null);
  const setScope = (next: EffectiveVisibility) => void run('who', change.setScope(toScope(next), include, usual!));
  const chooseScope = (next: EffectiveVisibility) => {
    if (next === value) return setAsked(null);
    if (keptBy(next) || lostBy(next)) return setAsked(next);
    return setScope(next);
  };
  const setPages = (update: {underForAll: boolean} | {ownAccess: true}) => void run('underForAll' in update ? 'under' : 'people', change.setPages(update));
  const add = async () => {
    const who = invitee.trim();
    if (!who || busy) return;
    if (!await run('add', change.addPerson(who, level, sharing ? include : undefined))) return;
    setInvitee('');
    setAdded({who, email: /^[^@\s]+@[^@\s]+$/.test(who)});
    setEveryone(true);
    // For the next one. The button it was sent with is off again.
    window.setTimeout(() => inviteeField.current?.focus());
  };
  const setPerson = (grant: PageAcl, to: string) => {
    if (to === grant.level) return;
    if (to === 'remove') {
      if (added && personName(grant) === added.who.toLowerCase()) setAdded(null);
      void run('people', change.removePerson(grant));
    } else void run('people', change.addPerson(personName(grant), to as AclLevel, grant.under && mayInclude ? true : undefined));
  };

  const openAccess = useCallback(() => {
    onClose();
    setHud((draft) => {
      draft.settings.open = true;
      draft.settings.tab = 'access';
      draft.settings.section = null;
      return draft;
    });
  }, [onClose, setHud]);

  const title = t(shown === 'stop' ? 'sharePage.stopTitle' : 'sharePage.title', {page: nameOf(page)});
  const say = locale === 'ja' || locale === 'zh' ? '' : ' ';
  const line = shown === 'address' ? t('sharePage.noAddress')
    : !state || !value ? now ? '' : t('sharePage.loading')
      : browserLocal ? t('sharePage.isNobody')
        : whoCanOpen(t, {value, usual: scope === 'inherit' && !above, people: canManage ? people : null, visitors: visitors ?? 'unread', admins, you: isInstanceOwner(state.info), owned});
  const header = (
    <DialogHeader>
      <DialogTitle className="break-words leading-snug">{title}</DialogTitle>
      <DialogDescription className={cn('break-words', shown === 'stop' && 'sr-only')}>{shown === 'stop' ? t('sharePage.ends') : line}</DialogDescription>
    </DialogHeader>
  );

  if (now && !state) {
    const lost = now.is === 'lost';
    return (
      <div ref={root} className="contents">
        {header}
        <div className="flex flex-col gap-1.5 text-sm">
          {stopped?.is === 'done' && <p role="status">{t('sharePage.stopped')}</p>}
          {stopped?.is === 'unknown' && <p role="alert">{t('sharePage.stopUnknown')}</p>}
          <p role={stopped?.is === 'unknown' ? undefined : 'alert'}>{t(lost ? 'sharePage.lost' : 'sharePage.failed')}</p>
        </div>
        <div className="flex justify-end">
          {lost ? <Button variant="outline" size="sm" onClick={onClose}>{t('common.close')}</Button>
            : <Button variant="outline" size="sm" onClick={() => void loadAgain()}>{t('access.tryAgain')}</Button>}
        </div>
      </div>
    );
  }
  if (shown === 'stop') {
    return (
      <div ref={root} className="contents">
        {header}
        <StopSharing
          stop={sharing!.stop!}
          owned={owned}
          grants={grants}
          form={!!page && !!enabledFormBlockId(page.data)}
          busy={busy}
          error={error?.at === 'stop' ? [t(error.text), t('sharePage.stillShared')].join(say) : null}
          onCancel={() => {setError(null); setView('page');}}
          onGo={() => void stop()}
        />
      </div>
    );
  }
  if (shown === 'address') {
    return (
      <div ref={root} className="contents">
        {header}
        <AddressStep onNotNow={() => {setLater(true); setView('page');}} />
      </div>
    );
  }

  const linkWorks = !browserLocal && !onlyHere;
  const separates = !!above && !settings?.ownAccess;
  const mark = separates
    ? above.page ? t(above.differs ? 'sharePages.from' : 'sharePages.same', {page: nameOf(above.page)}) : t(above.differs ? 'sharePages.fromAbove' : 'sharePages.sameAbove')
    : t('sharePage.usual');
  const choice = (one: EffectiveVisibility, hint?: string): Choice<EffectiveVisibility> => ({value: one, label: t(SCOPE[one]), hint, ...(one === usual && {mark})});
  const choices = [
    // What a choice lets people do isn't true before the library has an owner.
    choice('restricted', !owned ? undefined : t(admins === false ? 'sharePage.onlyAddedHint' : 'sharePage.onlyAddedAdmins')),
    choice('members', owned && active ? active.length === 0 ? t('sharePage.noMembers') : t(active.length === 1 ? 'sharePage.onePerson' : 'sharePage.manyPeople', {n: active.length}) : undefined),
    // Pages that have it keep it. It isn't offered any more.
    ...(value === 'authenticated' ? [choice('authenticated', scope === 'authenticated' ? t('sharePage.accountsHint') : undefined)] : []),
    choice('public', !owned ? undefined : t(info?.guestAccess === 'write' ? 'sharePage.linkComment' : 'sharePage.linkHint')),
  ];
  const kept = keptBy(asked);
  const lost = lostBy(asked);

  const unclaimed = !!info && !owned && !browserLocal;
  const who = value && (canManage || (value === 'public' && closed) || unclaimed) && (
    <div className="flex flex-col gap-2">
      {canManage && <ChoiceList label={t('sharePage.who')} choices={choices} value={value} busy={busy} onChoose={chooseScope} />}
      {asked && (kept || lost) && (
        <KeptAsTheyAre key={asked} kept={kept} lost={lost} to={t(SCOPE[asked])} busy={busy} onCancel={() => setAsked(null)} onGo={() => setScope(asked)} />
      )}
      {value === 'public' && closed && (
        <p className="text-xs text-muted-foreground">
          {t(closed, {host: publishedHost ?? ''})}
          {canManage && <> <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={openAccess}>{t('sharePage.changeThere')}</button></>}
        </p>
      )}
      {unclaimed && <p aria-live="polite" className="text-xs text-muted-foreground">{[t('sharePage.unowned'), t(`sharePage.unowned_${info.guestAccess}`)].join(say)}</p>}
      {problem('who')}
    </div>
  );

  const under = canManage && sharing && (
    <SharePagesUnder
      sharing={sharing}
      scope={scope}
      include={include}
      shared={shares.length > 0}
      still={stillUnder === 'restricted' ? null : stillUnder && t(SCOPE[stillUnder])}
      people={grants.some((grant) => grant.under)}
      problem={problem('under')}
      onEnd={() => setPages({underForAll: false})}
      busy={busy}
      onChoose={() => setAsked(null)}
      onChange={(next) => {
        if (shares.length === 0) setWantUnder(next);
        else setPages({underForAll: next});
      }}
    />
  );

  const adding = canManage && (
    <div className="flex flex-col gap-2">
      <Label htmlFor={`${id}-who`} className="text-sm font-medium">{t('sharePage.add')}</Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          ref={inviteeField}
          id={`${id}-who`}
          type="email"
          autoComplete="off"
          inputSize="sm"
          className="min-w-32 flex-1 max-[30rem]:basis-full"
          placeholder={t('sharePage.email')}
          value={invitee}
          onChange={(e) => setInvitee(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            void add();
          }}
        />
        <Select aria-label={t('share.levelLabel')} value={level} inputSize="sm" wrapperClassName="w-auto max-[30rem]:flex-1" onChange={(e) => setLevel(e.target.value as AclLevel)}>
          <option value="read">{t('share.levelRead')}</option>
          <option value="write">{t('share.levelWrite')}</option>
        </Select>
        <Button
          size="sm"
          className={cn(!invitee.trim() && 'bg-muted text-muted-foreground shadow-none disabled:opacity-100')}
          disabled={busy || !invitee.trim()}
          onClick={() => void add()}
        >
          {t('common.add')}
        </Button>
      </div>
      {problem('add')}
      {added && linkWorks && (
        <div role="status" className="flex flex-col items-start gap-2 rounded-md bg-muted px-3 py-2.5 text-sm">
          <p className="w-full break-words">
            <strong className="font-medium">{t('sharePage.noEmail')}</strong>{locale === 'ja' || locale === 'zh' ? '' : ' '}
            {added.email && value !== 'public' ? t('sharePage.sendIt', {who: added.who}) : t('sharePage.sendLink', {who: added.who})}
          </p>
          <CopyLink pageId={pageId} primary />
        </div>
      )}
    </div>
  );

  const levelName = (one: AclLevel) => t(one === 'write' ? 'share.levelWrite' : 'share.levelRead');
  const memberNames = active?.map(({email, subject}) => active && (email ?? subject ?? '')) ?? [];
  const lines = [
    ...grants.map((grant) => {
      const name = personName(grant);
      const notes = [
        grant.email && !grant.subject && t('sharePage.waiting'),
        grant.underLevel ? t('sharePages.grantUnderRead') : grant.under && !include && t('sharePages.grantUnder'),
      ].filter(Boolean).join(' · ');
      return (
        <Line key={name} name={name} note={notes}>
          {canManage ? (
            <span className="flex items-center gap-1">
              <Select aria-label={t('sharePage.levelOf', {name})} value={grant.level} inputSize="sm" align="end" wrapperClassName="w-auto" disabled={busy} onChange={(e) => setPerson(grant, e.target.value)}>
                <option value="read">{t('share.levelRead')}</option>
                <option value="write">{t('share.levelWrite')}</option>
              </Select>
              <IconButton size="sm" aria-label={t('share.remove', {name})} title={t('share.remove', {name})} disabled={busy} onClick={() => setPerson(grant, 'remove')}>
                <Trash2 className="h-4 w-4" />
              </IconButton>
            </span>
          ) : levelName(grant.level)}
        </Line>
      );
    }),
    ...abovePeople.map(({subject, email, level: can, page: from}) => (
      <Line key={`${from.id} ${subject ?? email}`} name={personName({subject, email})} note={t('sharePages.from', {page: nameOf(from)})}>{levelName(can)}</Line>
    )),
    ...(moreAbove > 0 ? [<Line key="more" mark={`+${moreAbove}`} name={peopleCount(moreAbove)} note={t('sharePages.fromAbove')} />] : []),
    ...(value === 'members' || value === 'authenticated' ? [
      <Line
        key="scope"
        mark={value === 'members' && active ? active.length : <Users className="h-4 w-4" />}
        name={t(SCOPE[value])}
        note={value === 'members' && memberNames.length > 0 ? [...memberNames.slice(0, 3), ...(memberNames.length > 3 ? [t(memberNames.length === 4 ? 'sharePage.andOne' : 'sharePage.andMore', {n: memberNames.length - 3})] : [])].join(comma) : undefined}
      >
        {value === 'members' && admins ? t('sharePage.viewOrEdit') : t('share.levelRead')}
      </Line>,
    ] : []),
  ];
  const folds = lines.length > PEOPLE + 1;
  const rows = (grants.length > 0 || abovePeople.length > 0 || moreAbove > 0) && (
    <div className="flex flex-col gap-1">
      <ul aria-label={t('share.peopleLabel')} className="flex flex-col">{folds && !everyone ? lines.slice(0, PEOPLE) : lines}</ul>
      {folds && <button type="button" aria-expanded={everyone} className={LINK} onClick={() => setEveryone(!everyone)}>{t(everyone ? 'sharePage.fewerPeople' : 'sharePage.allPeople')}</button>}
    </div>
  );

  const apartFrom = sharing?.apartFrom;
  const place = canManage && (
    <>
      {problem('people')}
      {sharing && (abovePeople.length + moreAbove > 0 || (separates && scope === 'inherit')) && (
        <button type="button" disabled={busy} className={LINK} onClick={() => setPages({ownAccess: true})}>{t('sharePages.separate')}</button>
      )}
      {sharing && settings?.ownAccess && (apartFrom || above) && (
        <div data-share-stack className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
          <span className="min-w-0 break-words">
            {t('sharePages.apart', {who: [...(apartFrom?.names ?? []), ...(apartFrom?.more ? [peopleCount(apartFrom.more)] : []), ...(above ? [t(SCOPE[above.visibility])] : [])].join(comma)})}
            {sharing.people.pages + sharing.people.rows + sharing.people.leftOut.length > 0 && ` ${t('sharePages.joinUnder')}`}
          </span>
          <Button variant="outline" size="xs" className="shrink-0" disabled={busy} onClick={() => void run('people', change.join(state!))}>{t('sharePages.join')}</Button>
        </div>
      )}
    </>
  );

  const formId = page && enabledFormBlockId(page.data);
  const open = siteVisibility === 'public' || siteVisibility === 'published';
  const reach: FormReach = browserLocal ? 'browserLocal'
    : !value ? 'checking'
      : value !== 'public' ? 'pageLimited'
        : onlyHere ? 'unpublished'
          : publishedHost && siteVisibility === null ? 'checking'
            : publishedHost && !open ? 'addressLimited'
              : info?.guestAccess === 'off' ? 'guestBlocked'
                : publishedHost ? 'liveAt' : 'live';
  const form = formId && (
    <FormLine
      ready={formBlockReadyForSubmissions(page.data, formId)}
      reach={reach}
      host={publishedHost}
      onOpenSettings={canManage ? () => {
        onClose();
        window.setTimeout(() => openKitPanel(formId, t('formBlock.label')), DIALOG_EXIT_MS);
      } : undefined}
      onOpenAccess={canManage ? openAccess : undefined}
    />
  );

  const listed = settings?.listed ?? true;
  const listing = canManage && settings && (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-1.5 text-sm">
          {t('share.listing.label')}
          <InfoTip text={t(scope === 'inherit' ? 'share.listing.inheritHint' : scope === 'restricted' ? 'share.listing.restrictedHint' : 'share.listing.hint')} />
        </span>
        <Switch checked={!listed} disabled={busy || scope === 'restricted'} aria-label={t('share.listing.label')} onCheckedChange={(hidden) => void run('listing', change.setListed(!hidden))} />
      </div>
      {problem('listing')}
    </div>
  );

  const outcome = stopped?.is === 'not' ? t('sharePage.stillShared') : stopped?.is === 'unknown' ? t('sharePage.stopUnknown')
    : stopped?.is !== 'done' ? null
      : value === 'public' && owned ? [t(stopped.people ? 'sharePage.stoppedPeople' : 'sharePage.stoppedFollows'), t('sharePage.stoppedOpen')].join(say)
        : value === 'authenticated' && owned ? [t('sharePage.stopped'), t('sharePage.afterAccounts')].join(say) : t('sharePage.stopped');
  const seen = stopped?.is === 'not' || stopped?.is === 'unknown' || (owned && (value === 'public' || value === 'authenticated'));
  const url = value === 'public' && linkWorks ? pageLinkUrl(pageId) : null;
  const all = canManage && <button type="button" className={LINK} onClick={openAccess}>{t('access.fromShare')}</button>;
  return (
    <div ref={root} className="contents">
      {header}
      <div data-testid="share-dialog-body" aria-busy={!now || busy} className="flex min-w-0 flex-col gap-4">
        <p role="status" className={outcome && seen ? 'rounded-md bg-muted px-3 py-2.5 text-sm' : 'sr-only'}>{outcome}</p>
        {!now && <Loader2 aria-hidden className="h-4 w-4 animate-spin text-muted-foreground" />}
        {browserLocal && <p className="rounded-md bg-muted px-3 py-2.5 text-sm">{t('share.browserLocalNotice')}</p>}
        {/* Always in this order, whatever the page is set to. */}
        {state && <>{who}{under}</>}
        {state && (adding ? <div className={SECTION}>{adding}{rows}{place}</div> : rows)}
        {state && (form || listing || all) && <div className={SECTION}>{form}{listing}{all}</div>}
        {/* Stays in sight when the rest is higher than the window. */}
        {state && (
          <div className="sticky -bottom-6 -mx-6 -mb-6 flex flex-col gap-3 border-t border-border bg-background px-6 pt-4 pb-6 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-[calc(100%+1px)] before:h-4 before:bg-linear-to-t before:from-background before:to-transparent">
            {url && <Input readOnly inputSize="sm" aria-label={t('sharePage.address')} value={url.replace(/^https?:\/\//, '')} onFocus={(e) => e.target.select()} />}
            {(browserLocal || onlyHere) && <p className="text-xs text-muted-foreground">{t(browserLocal ? 'share.linkHints.browserLocal' : 'share.linkHints.localOnly')}</p>}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {canManage && sharing?.stop && <Button variant="ghost" size="sm" className={cn('mr-auto -ml-3', DANGER_OUTLINE)} disabled={busy} onClick={() => {setError(null); setView('stop');}}>{t('sharePage.stop')}</Button>}
              {canManage && onlyHere ? <Button variant="outline" size="sm" onClick={() => setView('address')}>{t('sharePage.turnOn')}</Button>
                : !(added && linkWorks) && <CopyLink pageId={pageId} primary={value === 'public' && !closed && visitors !== 'unread'} />}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
