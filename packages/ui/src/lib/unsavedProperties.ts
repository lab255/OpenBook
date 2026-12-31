import {getServerUrlOverride, isNetworkViewOnly, type DataClient} from '@book.dev/sdk';
import {dismissToast, showToast} from '@/components/ui/toast';
import {t} from '@/i18n';
import {appearanceValue, showAppearance} from './pageAppearance';
import {lastPerson, watchPerson} from './person';
import {ANSWER_EXPECTED_MS, SAVE_FLUSH_TIMEOUT_MS, waitForSave} from './saveDeadline';
import {isTheirs, keepUnsaved, pageName, type Stored, type UnsavedPage} from './unsavedPages';

/**
 * Page properties that the library hasn't confirmed yet: the owner, the cover and so on. One is sent
 * as soon as it is chosen. If that fails, it waits with the pages that weren't saved.
 */

interface Change {
  value: unknown;
  /** What it replaces: the value before, and those that were chosen on the way here. Any other
   *  value was chosen by somebody else, and stays. */
  were: string[];
}
interface Unsaved extends UnsavedPage {
  changes: Map<string, Change>;
  /** The same values, to be laid over those of the library. */
  values: Record<string, unknown> | undefined;
  /** Requests on their way. The last one to arrive wins, which needn't be the last one sent. */
  sent: Set<{values: Record<string, unknown>; done: Promise<unknown>}>;
  /** Tries again now. Only while it waits. */
  tryNow?: () => void;
}
/** Couldn't be saved, and isn't tried again unless the person says so. */
interface Offer extends Pick<UnsavedPage, 'pageId' | 'library' | 'by'> {
  /** With what the library has instead. */
  changes: Map<string, {value: unknown; was: unknown}>;
  canTry: boolean;
  message?: number;
}

const pages: Unsaved[] = [];
const offers: Offer[] = [];
let here: {client: DataClient; own: boolean} | null = null;
const isHere = (one: Pick<UnsavedPage, 'pageId' | 'library' | 'by'>, pageId = one.pageId): boolean =>
  one.pageId === pageId && one.library === getServerUrlOverride() && isTheirs(one);

/** Trying again won't change the answer: not allowed, not valid or too large. */
const isFinal = (error: unknown): boolean => /\((400|403|413|422)\b/.test(error instanceof Error ? error.message : String(error));

/** The database may give the parts of a value back in another order. */
const same = (key: string, value: unknown): string => JSON.stringify(appearanceValue(key, value) ?? null, (_, part: unknown) =>
  part && typeof part === 'object' && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a < b ? -1 : 1)) : part);

type Listener = (pageId: string, confirmed?: Record<string, unknown>) => void;
const listeners = new Set<Listener>();
/** Hears when `unsavedProperties` changes, with what the library is known to have since. */
export function watchProperties(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function changed(page: Unsaved, confirmed?: Record<string, unknown>): void {
  page.values = page.changes.size ? Object.fromEntries([...page.changes].map(([key, {value}]) => [key, value])) : undefined;
  if (!page.values && pages.includes(page)) pages.splice(pages.indexOf(page), 1);
  [...listeners].forEach((listener) => listener(page.pageId, confirmed));
}

/** What the person here has chosen for a page, and the library doesn't have yet. */
export const unsavedProperties = (pageId: string): Record<string, unknown> | undefined => pages.find((page) => isHere(page, pageId))?.values;

function tellOffers(): void {
  for (const offer of offers) {
    const shown = !!here && isHere(offer);
    if (shown === (offer.message !== undefined)) continue;
    if (!shown) { dismissToast(offer.message!); offer.message = undefined; continue; }
    const drop = (): void => { if (offers.includes(offer)) offers.splice(offers.indexOf(offer), 1); };
    offer.message = showToast({message: t('unsaved.change', {name: pageName(offer.pageId)}), durationMs: Infinity, onClose: drop, ...offer.canTry && {
      actionLabel: t('unsaved.tryAgain'),
      onAction: () => {
        drop();
        if (!here || !isHere(offer)) return;
        for (const [key, {value, was}] of offer.changes) {
          showAppearance(offer.pageId, key, value);
          saveProperty(here.client, {pageId: offer.pageId, own: here.own, key, value, was});
        }
      },
    }});
  }
}
/** There is one offer for each page. Without `keys` it goes, or loses the one that was chosen anew. */
function dropOffer(page: Pick<UnsavedPage, 'pageId' | 'library' | 'by'>, key?: string): Offer | undefined {
  const offer = offers.find((one) => one.pageId === page.pageId && one.library === page.library && one.by === page.by);
  if (!offer) return undefined;
  if (key !== undefined && (!offer.changes.delete(key) || offer.changes.size)) return offer;
  offers.splice(offers.indexOf(offer), 1);
  if (offer.message !== undefined) dismissToast(offer.message);
  return offer;
}

function confirm(page: Unsaved, key: string, change: Change): void {
  if (page.changes.get(key) !== change) return; // another was chosen since
  page.changes.delete(key);
  changed(page, {[key]: change.value});
  page.tryNow?.(); // the library is there again, or nothing is left to wait for
}

/** The library's own values are shown again, and these are offered. */
function giveUp(page: Unsaved, refused: [string, Change][], has: Record<string, unknown> | undefined, canTry: boolean): void {
  if (!refused.length) return;
  const old = dropOffer(page);
  const changes = new Map(old?.changes);
  // If it can't be read, what was there before.
  const theirs = Object.fromEntries(refused.map(([key, {were}]) => [key, has ? has[key] : JSON.parse(were[0]) as unknown]));
  for (const [key, {value}] of refused) {
    changes.set(key, {value, was: theirs[key]});
    page.changes.delete(key);
    showAppearance(page.pageId, key, theirs[key]);
  }
  offers.push({pageId: page.pageId, library: page.library, by: page.by, changes, canTry});
  changed(page, theirs);
  tellOffers();
}

function send(client: DataClient, page: Unsaved, values: Record<string, unknown>): Promise<unknown> {
  const answer = client.setPageProperties(page.pageId, values);
  const request = {values, done: answer.then(() => {
    page.sent.delete(request);
    if (page.changes.size) page.tryNow?.(); // the library is there, and nothing changes this one any more
  }, () => { page.sent.delete(request); })};
  page.sent.add(request);
  return answer;
}
/** An older value can still arrive, and replace this one. */
const canChange = (page: Unsaved, key: string, value: unknown): boolean =>
  [...page.sent].some(({values}) => key in values && same(key, values[key]) !== same(key, value));

/** One try. What the library has by now decides what is sent. */
async function store(client: DataClient, page: Unsaved, goesOn: () => boolean): Promise<Stored> {
  const {pageId, changes} = page;
  if (!await waitForSave(page.settled(), Date.now() + SAVE_FLUSH_TIMEOUT_MS)) page.stuck = true;
  let has: Record<string, unknown> | undefined;
  try {
    for (let wait = false; changes.size;) {
      if (wait || !goesOn()) return 'again';
      const now = await client.getPage(pageId);
      if (!goesOn() || isNetworkViewOnly(client)) return 'again';
      has = now ? now.properties ?? {} : undefined;
      if (!now || now.deletedAt) { giveUp(page, [...changes], has, false); break; }
      const theirs: [string, Change][] = [], ours: [string, Change][] = [];
      for (const [key, change] of [...changes]) {
        const value = same(key, has![key]);
        if (value !== same(key, change.value)) (now.access?.edit !== false && change.were.includes(value) ? ours : theirs).push([key, change]);
        else if (canChange(page, key, change.value)) wait = true;
        else confirm(page, key, change);
      }
      giveUp(page, theirs, has, true);
      if (!ours.length) continue;
      await send(client, page, Object.fromEntries(ours.map(([key, {value}]) => [key, value])));
      for (const [key, change] of ours) {
        if (canChange(page, key, change.value)) wait = true;
        else confirm(page, key, change);
      }
    }
  } catch (error) {
    page.stuck = true;
    if (!isFinal(error) || !goesOn() || isNetworkViewOnly(client)) return 'again';
    giveUp(page, [...changes], has, true);
  }
  return 'stored';
}

/** Saves a property that was just chosen. `was` is the value that the person saw before. */
export function saveProperty(client: DataClient, {pageId, own, key, value, was}: {pageId: string; own: boolean; key: string; value: unknown; was: unknown}): void {
  let page = pages.find((one) => isHere(one, pageId));
  if (!page) {
    const added: Unsaved = {
      pageId, library: getServerUrlOverride(), by: own ? undefined : lastPerson(), name: '', properties: true, stuck: false, page: null,
      changes: new Map(), values: undefined, sent: new Set(),
      settled: () => Promise.all([...added.sent].map(({done}) => done)),
      isStored: () => !added.changes.size,
      store: (library, _, goesOn) => store(library, added, goesOn),
      // After a failure it could replace a newer one of somebody else.
      send: (library) => { if (!added.stuck && added.values) void send(library, added, added.values).catch(() => undefined); },
    };
    pages.push(page = added);
  }
  const kept = page, before = kept.changes.get(key);
  const change: Change = {value, were: [...before?.were ?? [], same(key, before ? before.value : was)]};
  kept.changes.set(key, change);
  dropOffer(kept, key);
  changed(kept);
  if (kept.tryNow) return kept.tryNow();
  const keep = (): void => { kept.tryNow ??= keepUnsaved(kept); };
  if (canChange(kept, key, value)) return keep(); // it is sent once that is answered
  void waitForSave(send(client, kept, {[key]: value}).then(() => confirm(kept, key, change), () => undefined), Date.now() + ANSWER_EXPECTED_MS).then(() => {
    if (kept.changes.get(key) !== change) return;
    kept.stuck = true;
    keep();
  });
}

/** The window shows this library, to this person. Returns what to call when it doesn't any more. */
export function openForProperties(client: DataClient, own: boolean): () => void {
  const now = here = {client, own};
  // Somebody else sees what the library had.
  for (const page of pages) if (page.library === getServerUrlOverride()) {
    for (const [key, {value, were}] of page.changes) showAppearance(page.pageId, key, isTheirs(page) ? value : JSON.parse(were[0]));
  }
  tellOffers();
  const stop = watchPerson(() => { tellOffers(); [...pages].forEach((page) => changed(page)); });
  return () => { stop(); if (here === now) here = null; tellOffers(); };
}
