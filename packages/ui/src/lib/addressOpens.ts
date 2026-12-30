import {useCallback, useEffect, useRef, useState} from 'react';
import {opensWhenOwned, type AccessSummary, type InstanceInfo} from '@book.dev/sdk';
import {useData} from '@/data';
import type {TKey} from '@/i18n';
import {databaseRows} from '@/lib/networkAudience';

type Say = (key: TKey, vars?: Record<string, string | number>) => string;
interface Pages {pages: number; rows: number}

const some = ({pages, rows}: Pages): boolean => pages + rows > 0;
const both = (...all: Pages[]): Pages => all.reduce((a, b) => ({pages: a.pages + b.pages, rows: a.rows + b.rows}), {pages: 0, rows: 0});

/** "14 pages and 40 database rows": to go into a sentence. */
function count(t: Say, {pages, rows}: Pages): string {
  const text = t(pages === 1 ? 'access.onePage' : 'access.pages', {n: pages});
  return rows === 0 ? text : pages === 0 ? databaseRows(t, rows) : t('networkView.withRows', {pages: text, rows: databaseRows(t, rows)});
}

/** What a library that has an owner lets others open as soon as it has a web address. */
export function opensAtAddress(t: Say, {guestAccess, defaultVisibility: usual, pagesBy}: Pick<AccessSummary, 'guestAccess' | 'defaultVisibility' | 'pagesBy'>): string[] {
  if (!pagesBy) throw new Error('This server does not count the pages.');
  const visitors = guestAccess !== 'off';
  const link = pagesBy.public;
  const every = both(link, pagesBy.usual);
  // With visitors turned away, what is open to them still opens for everybody with an account.
  const accounts = both(pagesBy.authenticated, usual === 'authenticated' ? pagesBy.usual : both(), ...(visitors ? [] : [usual === 'public' ? every : link]));
  return [
    visitors && (usual === 'public' ? some(every) && t('sharePage.opensEvery', {pages: count(t, every)}) : some(link) && t('sharePage.opensLinks', {pages: count(t, link)})),
    some(accounts) && t('sharePage.opensAccountPages', {pages: count(t, accounts)}),
  ].filter((line) => line !== false);
}

export type AddressOpens = {is: 'loading'} | {is: 'failed'} | {is: 'ok'; owned: boolean; lines: string[]};

/** What turning on the web address opens, to be said before it is. While that isn't known, it
 *  must not be offered. */
export function useAddressOpens(t: Say): AddressOpens & {again: () => void} {
  const client = useData();
  const [read, setRead] = useState<{is: 'loading' | 'failed'} | {is: 'ok'; info: InstanceInfo; summary: AccessSummary | null}>({is: 'loading'});
  const turn = useRef(0);
  const again = useCallback(() => {
    const mine = ++turn.current;
    setRead({is: 'loading'});
    void (async () => {
      const info = await client.getInstanceInfo();
      // Nobody may read the summary before the library has an owner, and page settings don't count yet.
      const summary = info.claimed ?? info.ownerSubject !== null ? await client.getAccessSummary() : null;
      if (summary && !summary.pagesBy) throw new Error('older server');
      return {is: 'ok' as const, info, summary};
    })().catch(() => ({is: 'failed' as const})).then((next) => {if (mine === turn.current) setRead(next);});
  }, [client]);
  useEffect(() => {
    again();
    return () => {turn.current += 1;};
  }, [again]);
  if (read.is !== 'ok') return {is: read.is, again};
  const opens = read.summary ? null : opensWhenOwned(read.info);
  return {
    is: 'ok', again, owned: !!read.summary,
    lines: read.summary ? opensAtAddress(t, read.summary) : opens ? [t(opens === 'visitors' ? 'sharePage.opensVisitors' : 'sharePage.opensAccounts')] : [],
  };
}
