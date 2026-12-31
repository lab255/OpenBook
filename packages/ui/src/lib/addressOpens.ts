import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {opensWhenOwned, type AccessSummary, type InstanceInfo} from '@book.dev/sdk';
import {useData} from '@/data';
import type {TKey} from '@/i18n';
import {isForbidden} from '@/components/settings/adminGate';
import {showToast} from '@/components/ui/toast';
import {databaseRows} from '@/lib/networkAudience';

type Say = (key: TKey, vars?: Record<string, string | number>) => string;
export interface Pages {pages: number; rows: number}

const some = ({pages, rows}: Pages): boolean => pages + rows > 0;
const both = (...all: Pages[]): Pages => all.reduce((a, b) => ({pages: a.pages + b.pages, rows: a.rows + b.rows}), {pages: 0, rows: 0});

/** "14 pages and 40 database rows": to go into a sentence. */
export function countPages(t: Say, {pages, rows}: Pages): string {
  const text = t(pages === 1 ? 'access.onePage' : 'access.pages', {n: pages});
  return rows === 0 ? text : pages === 0 ? databaseRows(t, rows) : t('networkView.withRows', {pages: text, rows: databaseRows(t, rows)});
}

/** What else people who aren't signed in can do at an address that lets them through. */
export const visitorsAlso = (t: Say, comment: boolean, summary: Partial<Pick<AccessSummary, 'forms'>> | null): string[] => [
  ...(comment ? [t('visitors.opensComments')] : []),
  ...(!summary || summary.forms?.some(({kind, accepting}) => kind === 'database' && accepting) ? [t('visitors.opensForms')] : []),
];

/** What a library that has an owner lets others open as soon as it has a web address. */
export function opensAtAddress(t: Say, {guestAccess, defaultVisibility: usual, pagesBy, forms}: Pick<AccessSummary, 'guestAccess' | 'defaultVisibility' | 'pagesBy'> & Partial<Pick<AccessSummary, 'forms'>>): string[] {
  if (!pagesBy) throw new Error('This server does not count the pages.');
  const visitors = guestAccess !== 'off';
  const link = pagesBy.public;
  const every = both(link, pagesBy.usual);
  // With visitors turned away, what is open to them still opens for everybody with an account.
  const accounts = both(pagesBy.authenticated, usual === 'authenticated' ? pagesBy.usual : both(), ...(visitors ? [] : [usual === 'public' ? every : link]));
  return [
    visitors && (usual === 'public' ? some(every) && t('sharePage.opensEvery', {pages: countPages(t, every)}) : some(link) && t('sharePage.opensLinks', {pages: countPages(t, link)})),
    ...visitorsAlso(t, guestAccess === 'write' && some(usual === 'public' ? every : link), {forms}),
    some(accounts) && t('sharePage.opensAccountPages', {pages: countPages(t, accounts)}),
  ].filter((line) => line !== false);
}

/**
 * Whether what was said would still be said now. New rows alone, such as entries in a form that
 * is in use, don't count: they open to whoever the pages they are on open to, and would otherwise
 * ask the same question again and again. That nobody shared one of them is up to the server to say.
 */
export function stillSaid<Read extends {summary: AccessSummary | null}>(say: (read: Read) => string[], seen: Read, now: Read): boolean {
  const text = (read: Read) => say(read).join('\n');
  if (text(seen) === text(now)) return true;
  const version = seen.summary?.accessVersion;
  return version !== undefined && version === now.summary?.accessVersion && text(withoutRows(seen)) === text(withoutRows(now));
}

/** The same with rows only where there is nothing else, and then without how many. */
function withoutRows<Read extends {summary: AccessSummary | null}>(read: Read): Read {
  const by = read.summary?.pagesBy;
  if (!by) return read;
  const few = ({pages, rows}: Pages): Pages => ({pages, rows: pages === 0 && rows > 0 ? 1 : 0});
  return {...read, summary: {...read.summary, pagesBy: {usual: few(by.usual), restricted: few(by.restricted), members: few(by.members), authenticated: few(by.authenticated), public: few(by.public)}}};
}

interface Known {info: InstanceInfo; summary: AccessSummary | null}

/** The same before the library has an owner, which it gets with its address. Until then no page
 *  setting counts, so what they say opens by it. */
function opensByOwner(t: Say, {info, summary}: Known): string[] {
  const usual = opensWhenOwned(info);
  return [
    ...(usual ? [t(usual === 'visitors' ? 'sharePage.opensVisitors' : 'sharePage.opensAccounts')] : []),
    // The line above is about the pages without a setting of their own.
    ...(summary?.pagesBy ? opensAtAddress(t, {...summary, defaultVisibility: 'members', guestAccess: summary.guestAccess === 'write' ? 'read' : summary.guestAccess}) : [t('sharePage.opensSet')]),
  ];
}

const isOwned = ({info}: Known): boolean => info.claimed ?? info.ownerSubject !== null;
const linesOf = (t: Say, known: Known): string[] => (isOwned(known) ? opensAtAddress(t, known.summary!) : opensByOwner(t, known));

export type AddressOpens = {is: 'loading'} | {is: 'failed'} | {is: 'ok'; owned: boolean; lines: string[]; changed: boolean};

/**
 * What turning on the web address opens, to be said before it is. While that isn't known, it
 * must not be offered. `check` reads it again right before, and says whether what was shown
 * still holds. If not, the new lines are shown first.
 */
export function useAddressOpens(t: Say): AddressOpens & {again: () => void; check: () => Promise<boolean>} {
  const client = useData();
  const [read, setRead] = useState<{is: 'loading' | 'failed'} | {is: 'ok'; known: Known; changed: boolean}>({is: 'loading'});
  const turn = useRef(0);
  const shown = useRef<Known | null>(null);
  const load = useCallback(async (): Promise<Known> => {
    const info = await client.getInstanceInfo();
    const own = isOwned({info, summary: null});
    // Until the library has an owner, only this computer may read the summary.
    const summary = await client.getAccessSummary().catch((e: unknown) => {
      if (own || !isForbidden(e)) throw e;
      return null;
    });
    if (own && !summary?.pagesBy) throw new Error('older server');
    return {info, summary};
  }, [client]);
  const again = useCallback(() => {
    const mine = ++turn.current;
    shown.current = null;
    setRead({is: 'loading'});
    load().then((known) => ({is: 'ok' as const, known, changed: false}), () => ({is: 'failed' as const}))
      .then((next) => {if (mine === turn.current) setRead(next);});
  }, [load]);
  useEffect(() => {
    again();
    return () => {turn.current = -1;};
  }, [again]);
  const known = read.is === 'ok' ? read.known : null;
  const lines = known && linesOf(t, known);
  useLayoutEffect(() => {if (known) shown.current = known;});
  const check = useCallback(async () => {
    const seen = shown.current;
    const known = await load().catch(() => null);
    const same = known !== null && seen !== null && stillSaid((one: Known) => linesOf(t, one), seen, known);
    if (turn.current === -1) {
      // Signing in took so long that nobody sees the lines any more.
      if (!same) showToast({message: t('sharePage.opensChanged')});
    } else if (!same) setRead(known ? {is: 'ok', known, changed: true} : {is: 'failed'});
    return same;
  }, [load, t]);
  return read.is === 'ok' ? {is: 'ok', owned: isOwned(read.known), lines: lines!, changed: read.changed, again, check} : {is: read.is, again, check};
}
