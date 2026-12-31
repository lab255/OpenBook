import {useId, useState} from 'react';
import {Loader2} from 'lucide-react';
import {
  chooseUsualAccess, chooseVisitorAccess, endVisitorWrites, visitorAccess, visitorChoices, visitorPlan, visitorsInLibrary,
  type AccessSummary, type DataClient, type InstanceInfo, type VisitorAccess, type VisitorChoice, type VisitorShown,
} from '@book.dev/sdk';
import {isInstanceOwner} from '@/components/settings/adminGate';
import {SettingsToggle} from '@/components/settings/primitives';
import {ChoiceList, type Choice} from '@/components/share/ChoiceList';
import {Question} from '@/components/share/Question';
import {Button} from '@/components/ui/button';
import {Select} from '@/components/ui/select';
import {useData} from '@/data';
import type {TKey} from '@/i18n';
import {opensGate, type WebGate} from '@/lib/addressGate';
import {countPages, stillSaid, type Pages} from '@/lib/addressOpens';
import {useTranslation} from '@/providers';
import {isOwned, usualEffect, visitorEffect, type Facts} from './lines';
import {Said} from './Said';
import {Gone, Stale, Unread, useAccessChange, useAttempt} from './useAccessChange';

const NAME: Record<VisitorShown['access'], TKey> = {
  nothing: 'visitors.nothing', shared: 'visitors.shared', every: 'visitors.every', nothingAtAddress: 'visitors.nothingAtAddress', accounts: 'visitors.accounts',
};

type Asked = {about: 'visitors'; to: VisitorChoice} | {about: 'usual'; to: 'members' | 'restricted'};

/**
 * What people can open who aren't signed in, in one question for the whole library, and who
 * opens pages without a setting of their own. A choice that opens or closes anything, or the web
 * address itself, is asked about first, with what it does for whom. The old choice stays marked
 * until then. Only comments are turned on and off at once: their switch says all of it.
 */
export function Visitors({info, summary, web, host, network, again}: {
  info: InstanceInfo;
  /** Null where the library can't say it. Then nothing is counted. */
  summary: AccessSummary | null;
  web: WebGate;
  host: string | null;
  /** Whether other devices on this network get in. Null where this app has no say in it. */
  network: 'on' | 'off' | 'unknown' | null;
  again: () => Promise<void>;
}) {
  const {t, locale} = useTranslation();
  const client = useData();
  const attempt = useAttempt();
  const {busy, said, run, clear} = useAccessChange(again);
  const [asked, setAsked] = useState<Asked | null>(null);
  const usualId = useId();

  const facts: Facts = {library: info, address: web.gate, summary};
  const owned = isOwned(info);
  const shown = visitorAccess(facts);
  const known = web.gate !== 'unread';
  // What opening the web address would do can't be said while that can't be read.
  const waits = (access: VisitorAccess) => web.cantOpen && !!visitorPlan({access, write: false}, facts)?.opensAddress;
  const offered = visitorChoices(facts).filter((access) => !waits(access));
  const mayChange = isInstanceOwner(info);
  const space = locale === 'ja' || locale === 'zh' ? '' : ' ';
  const say = (...lines: Array<string | false | null | undefined>) => lines.filter(Boolean).join(space);

  const effect = (now: Facts, one: Asked): {opens: string[]; closes: string[]; address: boolean} =>
    one.about === 'usual' ? {opens: usualEffect(t, now, one.to), closes: [], address: false} : visitorEffect(t, now, one.to) ?? {opens: [], closes: [], address: false};
  const canBe = (now: Facts, one: Asked) => one.about === 'usual' || visitorEffect(t, now, one.to) !== null;
  const linesOf = (now: Facts, one: Asked): string[] => {
    const {opens, closes} = effect(now, one);
    return [...opens, ...closes];
  };
  /** All of it as it is now. Refuses if it would do something else than what was said. */
  const readFor = (one: Asked) => {
    const seen = facts;
    const {address: opens} = effect(facts, one);
    return async () => {
      const [library, address, counted] = await Promise.all([client.getInstanceInfo(), web.read(opens), summary && client.getAccessSummary()]);
      if (opens && address === 'unread') throw new Unread();
      const now = {library, address, summary: counted};
      if (!canBe(now, one)) throw new Gone();
      if (!stillSaid((read: Facts) => linesOf(read, one), seen, now)) throw new Stale();
      return {library, address};
    };
  };
  const save: DataClient['setInstancePolicy'] = (policy) => attempt(() => client.setInstancePolicy(policy));
  const make = async (one: Asked) => {
    const read = readFor(one);
    const done = await run(() => (one.about === 'usual' ? chooseUsualAccess(one.to, facts, {read, save})
      : chooseVisitorAccess(one.to, facts, {read, save, openAddress: opensGate(web)})));
    // Otherwise it can still be asked about, with what holds now.
    if (done) setAsked(null);
  };
  const choose = (one: Asked) => {
    clear();
    setAsked(null);
    if (one.about === 'visitors' && one.to.access === shown.access && one.to.write === shown.write) return;
    if (linesOf(facts, one).length > 0 || effect(facts, one).address) setAsked(one);
    else void make(one);
  };
  const endWrites = () => {
    setAsked(null);
    void run(() => endVisitorWrites(facts, {read: async () => ({library: await client.getInstanceInfo(), address: await web.read()}), save}));
  };

  const by = summary?.pagesBy;
  const add = (...all: Pages[]): Pages => all.reduce((a, b) => ({pages: a.pages + b.pages, rows: a.rows + b.rows}), {pages: 0, rows: 0});
  const none = (pages: Pages) => pages.pages + pages.rows === 0;
  // What they can do there belongs to the choice that holds, or that is being asked about.
  const reads = (access: VisitorAccess) => ((known && access === shown.access) || (asked?.about === 'visitors' && asked.to.access === access)) && t('visitors.canRead');
  const accounts = by && add(by.authenticated, by.public);
  const formLinks = !!summary?.forms.some(({kind, accepting}) => kind === 'database' && accepting);
  const inside = visitorsInLibrary(info).access;
  const hint: Record<VisitorShown['access'], string> = {
    nothing: owned ? say(t('visitors.nothingHint'), !!accounts && !none(accounts) && t('visitors.nothingAccounts', {pages: countPages(t, accounts)}), formLinks && t('sharePage.formLinks')) : t('visitors.nothingUnowned'),
    shared: by && none(by.public) ? t('visitors.noLinks') : say(by && t('visitors.now', {pages: countPages(t, by.public)}), reads('shared')),
    every: say(owned && (by ? t('visitors.nowExcept', {pages: countPages(t, add(by.usual, by.public))}) : t('visitors.everyHint')), reads('every')),
    nothingAtAddress: say(t('visitors.signInAt', {host: host ?? ''}), network === 'on' && t(inside === 'every' ? 'visitors.networkEvery' : 'visitors.networkShared'), network === 'unknown' && t('access.lanUnknownHint')),
    accounts: t('visitors.accountsHint'),
  };
  // An older setting for comments is still there where everyone signs in, but nobody can use it.
  const still = shown.access === 'nothingAtAddress';
  const writes = t(still ? 'visitors.commentStill' : owned ? 'visitors.comment' : 'visitors.edit');
  const writesHint = still ? t('visitors.commentStillHint') : owned && t('visitors.commentHint');
  const askedHere = asked?.about === 'visitors' && asked.to.access === shown.access;
  const mayWrite = known && (shown.access === 'every' || shown.write) && (asked?.about !== 'visitors' || askedHere);
  const row = (access: VisitorShown['access'], disabled = false): Choice<VisitorShown['access']> => ({
    value: access, label: t(NAME[access]), hint: hint[access], disabled,
    more: mayWrite && access === shown.access && (
      <SettingsToggle
        plain
        label={writes}
        hint={writesHint || undefined}
        checked={shown.write}
        disabled={busy || askedHere}
        onCheckedChange={(on) => (on ? choose({about: 'visitors', to: {access: 'every', write: true}}) : endWrites())}
      />
    ),
  });
  const all: VisitorAccess[] = ['nothing', ...(owned ? ['shared'] as const : []), 'every'];
  const choices = [
    // What isn't offered is shown for as long as it holds.
    ...(known && (shown.access === 'nothingAtAddress' || shown.access === 'accounts') ? [row(shown.access)] : []),
    ...all.map((access) => row(access, !offered.includes(access))),
  ];

  const usual = info.defaultVisibility ?? 'members';
  const mayPickUsual = owned && inside !== 'every';
  const question = asked && canBe(facts, asked) && (() => {
    const {opens, closes, address} = effect(facts, asked);
    const closing = asked.about === 'visitors' && asked.to.access === 'nothing';
    const name = t(asked.about === 'usual' ? asked.to === 'members' ? 'sharePage.members' : 'sharePage.onlyAdded' : NAME[asked.to.access]);
    return (
      <Question
        key={JSON.stringify(asked)}
        title={address ? t('visitors.openTitle', {host: host ?? ''}) : closing ? t('visitors.closeTitle') : askedHere ? t('visitors.changeTitle') : t('sharePage.changeTo', {choice: name})}
        lines={[...opens, ...closes]}
        action={t(address ? 'visitors.openAddress' : closing ? 'visitors.closeLibrary' : askedHere ? 'visitors.letChange' : 'sharePage.change')}
        busy={busy}
        onCancel={() => {clear(); setAsked(null);}}
        onGo={() => void make(asked)}
      />
    );
  })();

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2" data-testid="visitors">
        {mayChange ? (
          <ChoiceList
            label={t('visitors.question')}
            choices={choices}
            value={known ? shown.access : null}
            busy={busy}
            onChoose={(access) => {if (access === 'nothing' || access === 'shared' || access === 'every') choose({about: 'visitors', to: {access, write: access === shown.access && shown.write}});}}
          />
        ) : (
          <div className="flex flex-col gap-1 text-sm">
            <p className="font-medium">{t('visitors.question')}</p>
            {known && <p>{t(NAME[shown.access])}</p>}
            {known && <p className="text-xs text-muted-foreground">{say(hint[shown.access], shown.write && `${writes}${locale === 'ja' || locale === 'zh' ? '。' : '.'}`, shown.write && still && writesHint)}</p>}
            <p className="text-xs text-muted-foreground">{t('visitors.ownerOnly')}</p>
          </div>
        )}
        {asked?.about === 'visitors' && question}
        {!known && (web.loading ? (
          <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />{t('visitors.checking')}</p>
        ) : (
          <div className="flex flex-col items-start gap-2 text-sm">
            <p role="alert">{t('visitors.unread')}</p>
            <Button variant="outline" size="sm" onClick={() => void web.read()}>{t('access.tryAgain')}</Button>
          </div>
        ))}
        {mayChange && visitorChoices(facts).some(waits) && <p role="status" className="text-xs text-muted-foreground">{t('visitors.openLater')}</p>}
        {web.gate === 'elsewhere' && owned && inside !== 'nothing' && inside !== 'accounts' && <p className="text-xs text-muted-foreground">{t('visitors.elsewhere')}</p>}
        {!asked || asked.about === 'visitors' ? <Said said={said} /> : null}
      </div>
      {mayPickUsual && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <div className="min-w-0 flex-1 basis-48">
              <label htmlFor={usualId} className="text-sm font-medium">{t('visitors.usual')}</label>
              <p id={`${usualId}-hint`} className="text-xs text-muted-foreground">{t('visitors.usualHint')}</p>
            </div>
            <Select
              id={usualId}
              inputSize="sm"
              aria-label={t('visitors.usual')}
              aria-describedby={`${usualId}-hint`}
              wrapperClassName="w-auto max-w-full"
              value={usual === 'public' ? 'authenticated' : usual}
              disabled={busy || !mayChange || !known}
              onChange={({target: {value}}) => {if ((value === 'members' || value === 'restricted') && value !== usual) choose({about: 'usual', to: value});}}
            >
              <option value="members">{t('sharePage.members')}</option>
              <option value="restricted">{t('sharePage.onlyAdded')}</option>
              {(usual === 'authenticated' || usual === 'public') && <option value="authenticated">{t('sharePage.accounts')}</option>}
            </Select>
          </div>
          {asked?.about === 'usual' && <>{question}<Said said={said} /></>}
        </div>
      )}
    </div>
  );
}
