import {getServerUrlOverride, isNetworkViewOnly, RowLinksError, type DataClient} from '@book.dev/sdk';
import {dismissToast, showToast} from '@/components/ui/toast';
import {t} from '@/i18n';
import {appearanceValue, showAppearance} from './pageAppearance';
import {lastPerson, watchPerson} from './person';
import {ANSWER_EXPECTED_MS, SAVE_FLUSH_TIMEOUT_MS, waitForSave} from './saveDeadline';
import {isTheirs, keepUnsaved, pageName, type Stored, type UnsavedPage} from './unsavedPages';

/**
 * Page properties that the library hasn't confirmed yet: the owner, the cover and so on. One is sent
 * as soon as it is chosen. If that fails, it waits with the pages that weren't saved.
 * The values of a database's rows are kept here too. A row is a page, but has its own way to save.
 */

/** How the values of a row are saved. */
export interface RowWay {
  /** The page they were changed on, which is the one to show. */
  on: string;
  /** What the row is called. */
  name: string;
  /** Those that hold links, whose order means nothing. */
  links: string[];
  /** `has`: all values that the row has without these. */
  save(client: DataClient, values: Record<string, unknown>, has: Record<string, unknown>): Promise<unknown>;
  /** The library said no to values that had been kept. */
  refused(client: DataClient, values: Record<string, unknown>, has: Record<string, unknown>, error: unknown): void;
}

interface Change {
  value: unknown;
  /** What it replaces: the value before, and those that were chosen on the way here. Any other
   *  value was chosen by somebody else, and stays. */
  were: string[];
  /** Those that were changed in one go, like both ends of a bar, are saved together or not at all. */
  together: object;
}
interface Unsaved extends UnsavedPage {
  changes: Map<string, Change>;
  /** The same values, to be laid over those of the library. */
  values: Record<string, unknown> | undefined;
  /** Requests on their way. The last one to arrive wins, which needn't be the last one sent. */
  sent: Set<{values: Record<string, unknown>; done: Promise<unknown>}>;
  /** Tries again now. Only while it waits. */
  tryNow?: () => void;
  /** The library couldn't be reached for one of them. It didn't just say no. */
  unreached?: boolean;
  /** Only for a row, with what it had last. */
  row?: RowWay;
  has: Record<string, unknown>;
}
/** Couldn't be saved, and isn't tried again unless the person says so. */
interface Offer extends Pick<Unsaved, 'pageId' | 'library' | 'by' | 'row'> {
  /** With what the library has instead. */
  changes: Map<string, {value: unknown; was: unknown}>;
  has: Record<string, unknown>;
  canTry: boolean;
  message?: number;
}

const pages: Unsaved[] = [];
const offers: Offer[] = [];
let here: {client: DataClient; own: boolean} | null = null;

/** Where a change belongs: the library it was made in, and who made it. It is noted as the change is
 *  made. By the time an answer comes, another library can be open, or somebody else be signed in. */
export type Origin = Pick<UnsavedPage, 'library' | 'by'>;
const libraries = new WeakMap<object, {library: string | null; own: boolean}>();
export const originOf = (client: object): Origin => {
  const {library, own} = libraries.get(client) ?? {library: getServerUrlOverride(), own: false};
  return {library, by: own ? undefined : lastPerson()};
};
/** Whether that library is open, for that person. Only then is the change sent, or shown. */
export const isHere = (one: Origin): boolean => one.library === getServerUrlOverride() && isTheirs(one);

/** Trying again won't change the answer: not allowed, not valid or too large. */
export const isAnswer = (error: unknown): boolean => error instanceof RowLinksError || /\((400|403|413|422)\b/.test(error instanceof Error ? error.message : String(error));
/** The row isn't in its table any more, or the table is gone. */
const isGone = (error: unknown): boolean => /\(404\b/.test(error instanceof Error ? error.message : String(error));

/** The database may give the parts of a value back in another order. */
const same = (key: string, value: unknown): string => JSON.stringify(appearanceValue(key, value) ?? null, (_, part: unknown) =>
  part && typeof part === 'object' && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a < b ? -1 : 1)) : part);

/** The same for one of these pages. */
const read = ({row}: Pick<Unsaved, 'row'>, key: string, value: unknown): string =>
  same(key, row?.links.includes(key) ? (Array.isArray(value) ? [...value as string[]].sort() : value ?? []) : value);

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
  // A row of another library can have the same id.
  [...listeners].forEach((listener) => listener(page.pageId, page.library === getServerUrlOverride() ? confirmed : undefined));
}

/** Saving has failed, or takes too long. */
function fail(page: Unsaved): void {
  if (page.stuck) return;
  page.stuck = true;
  if (page.changes.size) changed(page);
}

/** What the person here has chosen for a page, and the library doesn't have yet. */
export const unsavedProperties = (pageId: string): Record<string, unknown> | undefined => find(pageId, false)?.values;
const find = (pageId: string, row: boolean, from?: Origin): Unsaved | undefined => pages.find((page) => !!page.row === row && page.pageId === pageId
  && (!from || isHere(from) ? isHere(page) : page.library === from.library && page.by === from.by));

/** The same for a row. */
export const unsavedValues = (rowId: string, from?: Origin): Record<string, unknown> | undefined => find(rowId, true, from)?.values;
/** Whether saving one of them has failed, or takes too long. */
export const isValueStuck = (rowId: string, key?: string): boolean => {
  const row = find(rowId, true);
  return !!row?.stuck && (key === undefined || row.changes.has(key));
};
/** Somebody asks to try again. */
export const tryValuesAgain = (rowId: string): void => find(rowId, true)?.tryNow?.();

function tellOffers(): void {
  for (const offer of offers) {
    const shown = !!here && isHere(offer);
    if (shown === (offer.message !== undefined)) continue;
    if (!shown) { dismissToast(offer.message!); offer.message = undefined; continue; }
    const drop = (): void => { if (offers.includes(offer)) offers.splice(offers.indexOf(offer), 1); };
    offer.message = showToast({message: t('unsaved.change', {name: offer.row?.name || pageName(offer.pageId)}), durationMs: Infinity, onClose: drop, ...offer.canTry && {
      actionLabel: t('unsaved.tryAgain'),
      onAction: () => {
        drop();
        if (!here || !isHere(offer)) return;
        const {client} = here;
        if (offer.row) {
          const pick = (which: 'value' | 'was') => Object.fromEntries([...offer.changes].map(([key, change]) => [key, change[which]]));
          void saveValues(client, {rowId: offer.pageId, values: pick('value'), was: pick('was'), has: offer.has, row: offer.row}).then((answer) => {
            if (typeof answer === 'object') offer.row!.refused(client, pick('value'), {...offer.has, ...pick('was')}, answer.error);
          });
          return;
        }
        for (const [key, {value, was}] of offer.changes) {
          showAppearance(offer.pageId, key, value);
          saveProperty(client, {pageId: offer.pageId, own: here.own, key, value, was});
        }
      },
    }});
  }
}
/** There is one offer for each page. Without `keys` it goes, or loses the one that was chosen anew. */
function dropOffer(page: Pick<Unsaved, 'pageId' | 'library' | 'by' | 'row'>, key?: string): Offer | undefined {
  const offer = offers.find((one) => one.pageId === page.pageId && one.library === page.library && one.by === page.by && !one.row === !page.row);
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
  offers.push({pageId: page.pageId, library: page.library, by: page.by, row: page.row, has: has ?? {}, changes, canTry});
  changed(page, theirs);
  tellOffers();
}

/** Follows a request until it is answered. */
function follow(page: Unsaved, values: Record<string, unknown>, answer: Promise<unknown>): Promise<unknown> {
  const request = {values, done: answer.then(() => {
    page.sent.delete(request);
    if (page.changes.size) page.tryNow?.(); // the library is there, and nothing changes this one any more
  }, () => { page.sent.delete(request); })};
  page.sent.add(request);
  return answer;
}
const send = (client: DataClient, page: Unsaved, values: Record<string, unknown>): Promise<unknown> =>
  follow(page, values, page.row ? page.row.save(client, values, page.has) : client.setPageProperties(page.pageId, values));
/** An older value can still arrive, and replace this one. */
const canChange = (page: Unsaved, key: string, value: unknown): boolean =>
  [...page.sent].some(({values}) => key in values && read(page, key, values[key]) !== read(page, key, value));

const valuesOf = (changes: [string, Change][]): Record<string, unknown> => Object.fromEntries(changes.map(([key, {value}]) => [key, value]));
/** What goes in one request. The values of a row can be refused one by one. */
const inRequests = (page: Unsaved, changes: [string, Change][]): [string, Change][][] =>
  page.row ? [...new Set(changes.map(([, {together}]) => together))].map((one) => changes.filter(([, {together}]) => together === one)) : [changes];

/** One try. What the library has by now decides what is sent. */
async function store(client: DataClient, page: Unsaved, goesOn: () => boolean): Promise<Stored> {
  const {pageId, changes} = page;
  const refused = (what: [string, Change][], has: Record<string, unknown> | undefined, error: unknown): void => {
    const still = what.filter(([key, change]) => changes.get(key) === change);
    giveUp(page, still, has, true);
    if (still.length) page.row?.refused(client, valuesOf(still), has ?? page.has, error);
  };
  // What the library can only show for now waits, unless its cell can say so right away.
  const waits = (): boolean => !goesOn() || (isNetworkViewOnly(client) && (!page.row || !!page.unreached));
  if (!await waitForSave(page.settled(), Date.now() + SAVE_FLUSH_TIMEOUT_MS)) fail(page);
  let has: Record<string, unknown> | undefined;
  try {
    for (let wait = false; changes.size;) {
      if (wait || !goesOn()) return 'again';
      const now = await client.getPage(pageId);
      if (waits()) return 'again';
      has = now ? now.properties ?? {} : undefined;
      if (!now || now.deletedAt) { giveUp(page, [...changes], has, false); break; }
      page.has = has!;
      let theirs: [string, Change][] = [], ours: [string, Change][] = [];
      for (const [key, change] of [...changes]) {
        const value = read(page, key, has![key]);
        // A row that can't be changed says so itself, and its cells show it.
        if (value !== read(page, key, change.value)) ((page.row || now.access?.edit !== false) && change.were.includes(value) ? ours : theirs).push([key, change]);
        else if (canChange(page, key, change.value)) wait = true;
        else confirm(page, key, change);
      }
      const apart = new Set(theirs.map(([, {together}]) => together));
      theirs = [...theirs, ...ours.filter(([, {together}]) => apart.has(together))];
      ours = ours.filter(([, {together}]) => !apart.has(together));
      giveUp(page, theirs, has, true);
      if (!ours.length) continue;
      for (const part of inRequests(page, ours)) {
        try {
          await send(client, page, valuesOf(part));
        } catch (error) {
          if (!page.row || !(isAnswer(error) || isGone(error)) || waits()) throw error;
          if (isGone(error)) { giveUp(page, [...changes], has, false); break; }
          refused(part, has, error);
          continue;
        }
        page.has = {...page.has, ...valuesOf(part)};
        for (const [key, change] of part) {
          if (canChange(page, key, change.value)) wait = true;
          else confirm(page, key, change);
        }
        if (!goesOn()) return 'again';
      }
    }
  } catch (error) {
    fail(page);
    page.unreached ||= !isAnswer(error);
    if (!isAnswer(error) || waits()) return 'again';
    refused([...changes], has, error);
  }
  return 'stored';
}

function add(pageId: string, {library, by}: Origin): Unsaved {
  const added: Unsaved = {
    pageId, library, by, name: '', properties: true, stuck: false, page: null,
    changes: new Map(), values: undefined, sent: new Set(), has: {},
    settled: () => Promise.all([...added.sent].map(({done}) => done)),
    isStored: () => !added.changes.size,
    store: (library, _, goesOn) => store(library, added, goesOn),
    // After a failure it could replace a newer one of somebody else.
    send: (library) => {
      if (!added.stuck) for (const part of inRequests(added, [...added.changes])) void send(library, added, valuesOf(part)).catch(() => undefined);
    },
  };
  pages.push(added);
  return added;
}

/** Sends what was just chosen, and keeps it if that fails. With `sent`, it is on its way already. */
async function choose(client: DataClient, page: Unsaved, values: Record<string, unknown>, was: Record<string, unknown>, sent?: Promise<unknown>): Promise<'saved' | 'kept' | {error: unknown}> {
  const together = {};
  const mine = Object.entries(values).map(([key, value]): [string, Change] => {
    const before = page.changes.get(key);
    const change: Change = {value, were: [...before?.were ?? [], read(page, key, before ? before.value : was[key])], together};
    page.changes.set(key, change);
    dropOffer(page, key);
    return [key, change];
  });
  changed(page);
  const keep = (): 'kept' => { page.tryNow ??= keepUnsaved(page); return 'kept'; };
  if (sent) { follow(page, values, sent).catch(() => undefined); fail(page); page.unreached = true; }
  if (page.tryNow) { page.tryNow(); return 'kept'; }
  // Without a connection it is asked about at once, and an older value has to be answered first.
  if (sent || !navigator.onLine || !isHere(page) || mine.some(([key, {value}]) => canChange(page, key, value))) return keep();
  let failure: {error: unknown} | undefined;
  await waitForSave(send(client, page, values).then(() => mine.forEach(([key, change]) => confirm(page, key, change)), (error: unknown) => { failure = {error}; }), Date.now() + ANSWER_EXPECTED_MS);
  const left = mine.filter(([key, change]) => page.changes.get(key) === change);
  if (failure && left.length && page.row && isHere(page) && (isAnswer(failure.error) || isNetworkViewOnly(client))) {
    for (const [key] of left) page.changes.delete(key);
    changed(page);
    return failure;
  }
  if (failure || left.length) fail(page);
  page.unreached ||= !failure ? !!left.length : !isAnswer(failure.error);
  return left.length ? keep() : failure ? 'kept' : 'saved';
}

/** Saves a property that was just chosen. `was` is the value that the person saw before. */
export function saveProperty(client: DataClient, {pageId, own, key, value, was}: {pageId: string; own: boolean; key: string; value: unknown; was: unknown}): void {
  void choose(client, find(pageId, false) ?? add(pageId, {library: getServerUrlOverride(), by: own ? undefined : lastPerson()}), {[key]: value}, {[key]: was});
}

/** Saves values of a row that were changed in one go. `was`: what the library had. The answer is
 *  the error if it doesn't take them. Then they aren't kept. `from`: for those of an earlier change. */
export function saveValues(client: DataClient, {rowId, values, was, has, row, sent, from = originOf(client)}: {rowId: string; values: Record<string, unknown>; was: Record<string, unknown>; has: Record<string, unknown>; row: RowWay; sent?: Promise<unknown>; from?: Origin}): Promise<'saved' | 'kept' | {error: unknown}> {
  const page = find(rowId, true, from) ?? add(rowId, from);
  Object.assign(page, {row, has, name: row.name, on: row.on});
  return choose(client, page, values, was, sent);
}

/** The window shows this library, to this person. Returns what to call when it doesn't any more. */
export function openForProperties(client: DataClient, own: boolean): () => void {
  const now = here = {client, own};
  libraries.set(client, {library: libraries.has(client) ? libraries.get(client)!.library : getServerUrlOverride(), own});
  // Somebody else sees what the library had.
  for (const page of pages) if (page.library === getServerUrlOverride()) {
    for (const [key, {value, were}] of page.changes) showAppearance(page.pageId, key, isTheirs(page) ? value : JSON.parse(were[0]));
  }
  tellOffers();
  const stop = watchPerson(() => { tellOffers(); [...pages].forEach((page) => changed(page)); });
  return () => { stop(); if (here === now) here = null; tellOffers(); };
}
