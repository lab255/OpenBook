import {
  visitorPlan, visitorsInLibrary, type AccessSummary, type EffectiveVisibility, type VisitorChoice, type VisitorLibrary, type VisitorSetting,
} from '@book.dev/sdk';
import type {TKey} from '@/i18n';
import {accessRows, hasAccess, worksOverWeb} from '@/lib/accessRows';
import {countPages, type Pages} from '@/lib/addressOpens';

/**
 * What a change to who can open the library does, for whom, and to how many pages. All of it is
 * said before the change is made. Without numbers (`summary: null`, or an older server) the
 * lines say the same without them.
 */

type Say = (key: TKey, vars?: Record<string, string | number>) => string;

export interface Facts extends VisitorSetting {
  summary: AccessSummary | null;
}

export const isOwned = ({claimed, ownerSubject}: VisitorLibrary): boolean => claimed ?? ownerSubject !== null;
const some = (pages: Pages | null): boolean => pages === null || pages.pages + pages.rows > 0;

/** "the 14 pages that follow the library", or that without a number. */
function phrase(t: Say, what: 'link' | 'follow' | 'signedIn', pages: Pages | null): string {
  if (!pages) return t(`visitors.${what}Any`);
  return pages.pages === 1 && pages.rows === 0 ? t(`visitors.${what}One`) : t(`visitors.${what}Many`, {pages: countPages(t, pages)});
}

const by = ({summary}: Facts, which: 'usual' | EffectiveVisibility): Pages | null => summary?.pagesBy?.[which] ?? null;
const usualOf = ({library}: Facts): EffectiveVisibility => library.defaultVisibility ?? 'members';

/** Everything that visitors can open, where that is every page without a stricter setting. */
function everyPage(t: Say, facts: Facts): string {
  const all = facts.summary?.pagesBy;
  if (!all) return t('visitors.everyAny');
  const open = {pages: all.usual.pages + all.public.pages, rows: all.usual.rows + all.public.rows};
  const rest = [all.restricted, all.members, all.authenticated].some(some);
  return t(rest || open.pages < 2 ? 'visitors.everySome' : 'visitors.everyAll', {pages: countPages(t, open)});
}

/** What people can do at the web address once it asks nobody to sign in, beyond what visitors can. */
function gateOpens(t: Say, facts: Facts, usual: EffectiveVisibility): string[] {
  const {summary, address} = facts;
  // Whoever signs in gets through any other closed gate.
  const members = address === 'members';
  const people = summary && accessRows(summary, true).people.filter(hasAccess);
  const added = people?.filter(({library}) => !library).length ?? null;
  const apps = summary?.agents.tokens.filter((token) => worksOverWeb(token, summary.agents)).length ?? null;
  const signedIn = by(facts, 'authenticated');
  const follow = by(facts, 'usual');
  return [
    members && added !== 0 && (added === null ? t('visitors.addedAny') : t(added === 1 ? 'visitors.addedOne' : 'visitors.addedMany', {n: added})),
    members && !summary?.membersFollowLibrary && people?.some(({library}) => library) !== false && t('visitors.membersReach'),
    apps !== 0 && t('visitors.appsReach'),
    members && some(signedIn) && t('visitors.accountsOpen', {pages: phrase(t, 'signedIn', signedIn)}),
    members && usual === 'authenticated' && some(follow) && t('visitors.accountsOpen', {pages: phrase(t, 'follow', follow)}),
  ].filter((line) => line !== false);
}

/** What opening the web address does, while the library itself stays as it is. */
export function opensAddress(t: Say, facts: Facts): string[] {
  const {access} = visitorsInLibrary(facts.library);
  const link = by(facts, 'public');
  return [
    ...(access === 'every' ? [everyPage(t, facts)] : access === 'shared' && some(link) ? [t('visitors.linkOpen', {pages: phrase(t, 'link', link)})] : []),
    ...gateOpens(t, facts, usualOf(facts)),
  ];
}

export interface Effect {opens: string[]; closes: string[]; address: boolean}

/** What a choice for people who aren't signed in does. Null if it can't be made. */
export function visitorEffect(t: Say, facts: Facts, choice: VisitorChoice): Effect | null {
  const plan = visitorPlan(choice, facts);
  if (!plan) return null;
  const before = visitorsInLibrary(facts.library);
  const effect: Effect = {opens: [], closes: [], address: plan.opensAddress};
  if (!plan.policy) return effect;
  const after = {...facts, library: {...facts.library, ...plan.policy}};
  if (!isOwned(facts.library)) {
    // No page has a setting that counts.
    if (choice.access === 'nothing') effect.closes.push(t('visitors.allLose'));
    else if (before.access === 'nothing') effect.opens.push(t(choice.write ? 'visitors.allChange' : 'visitors.allOpen'));
    return effect;
  }
  if (plan.opensAddress) effect.opens.push(...opensAddress(t, after));
  const follow = by(facts, 'usual');
  const link = by(facts, 'public');
  const nobody = before.access === 'nothing' || before.access === 'accounts';
  if (!plan.opensAddress) {
    if (choice.access === 'every' && before.access !== 'every' && (some(follow) || (nobody && some(link)))) effect.opens.push(everyPage(t, facts));
    if (choice.access === 'shared' && nobody && some(link)) effect.opens.push(t('visitors.linkOpen', {pages: phrase(t, 'link', link)}));
  }
  const usual = usualOf(facts);
  const then = plan.policy.defaultVisibility;
  const losesFollow = before.access === 'every' && choice.access !== 'every' && some(follow);
  const losesLink = !nobody && choice.access === 'nothing' && some(link);
  if (losesFollow) effect.closes.push(t('visitors.lose', {pages: phrase(t, 'follow', follow)}));
  if (losesLink) effect.closes.push(t(losesFollow ? 'visitors.loseToo' : 'visitors.lose', {pages: phrase(t, 'link', link)}));
  if (before.write && !choice.write && !nobody && choice.access !== 'nothing') effect.closes.push(t('visitors.loseComments'));
  if (some(follow)) effect.closes.push(...usualLoses(t, facts, usual, then, losesFollow));
  if ((losesFollow || losesLink) && usual !== 'authenticated') effect.closes.push(t('visitors.back'));
  return effect;
}

/** Who no longer opens pages without a setting of their own, apart from visitors. */
function usualLoses(t: Say, facts: Facts, usual: EffectiveVisibility, then: EffectiveVisibility, those: boolean): string[] {
  const wide = (one: EffectiveVisibility) => one === 'public' || one === 'authenticated';
  const pages = those ? t('visitors.thosePages') : phrase(t, 'follow', by(facts, 'usual'));
  if (wide(usual) && then === 'restricted') return [t('visitors.everybodyLoses', {pages})];
  if (wide(usual) && !wide(then)) return [t(those ? 'visitors.accountsLoseToo' : 'visitors.accountsLose', {pages})];
  return usual === 'members' && then === 'restricted' ? [t('visitors.membersLose', {pages})] : [];
}

/** What another usual access does to pages without a setting of their own. */
export function usualEffect(t: Say, facts: Facts, to: 'members' | 'restricted'): string[] {
  const follow = by(facts, 'usual');
  if (!some(follow)) return [];
  const usual = usualOf(facts);
  return usual === 'restricted' && to === 'members' ? [t('visitors.membersOpen', {pages: phrase(t, 'follow', follow)})] : usualLoses(t, facts, usual, to, false);
}
