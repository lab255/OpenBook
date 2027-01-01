import {getServerUrlOverride, setServerUrlOverride, type DataClient, type StoredPage} from '@book.dev/sdk';
import type {NewBlock} from '@/blockeditor/model';
import type {UnsavedText} from '@/blockeditor/unsavedText';
import {dismissToast, showToast} from '@/components/ui/toast';
import {t} from '@/i18n';
import {isAway, lastPerson, watchPerson} from './person';
import {openPageIds, registerPageSaver, setPageSaveStatus} from './pageSaveStatus';
import {ANSWER_EXPECTED_MS, waitForSave} from './saveDeadline';

/**
 * Pages that were left before the library had stored everything typed in them. It stays here, in
 * memory only, and is tried again until the library has it. Opening the page takes it back.
 */

/** What a page can't take any more, for a page of its own. */
export interface PageCopy {
  /** The page it is from. */
  of: string;
  title: string;
  blocks: NewBlock[];
}
/** `again`: not yet. A copy: the rest is stored, and this can't be. */
export type Stored = 'stored' | 'again' | PageCopy;

export interface UnsavedPage {
  pageId: string;
  library: string | null;
  /** Who typed it: only they can store it or see it. Null: nobody was signed in, so it goes to who
   *  signs in next. Undefined: a library kept on this device, where that doesn't matter. */
  by: string | null | undefined;
  /** Empty: what the library's list says. */
  name: string;
  /** The page that shows it, if that is another one: a row is shown in its table. */
  on?: string;
  text?: UnsavedText;
  /** `names`: what the page was called before, and what was sent since. Any other name was given by
   *  somebody else, and stays. */
  title?: {typed: string | null; names: Set<string | null>};
  /** It is about properties. An open page goes on showing them without taking them back. */
  properties?: true;
  /** A save had failed already, or had no answer. */
  stuck: boolean;
  /** The page as the library had it last. */
  page: StoredPage | null;
  /** When what was on its way as it was left has arrived or failed. */
  settled(): Promise<unknown>;
  /** The library has confirmed the text since. */
  isStored(): boolean;
  /** Stores it. `goesOn` says whether that is still wanted, and has to be asked after every answer. */
  store(client: DataClient, page: UnsavedPage, goesOn: () => boolean): Promise<Stored>;
  /** Sends it without waiting: the browser is about to drop this window. */
  send(client: DataClient, page: UnsavedPage): void;
}

/** The library in this window. */
interface Here {
  library: string | null;
  client: DataClient;
  /** False while there is no window to show it in yet. */
  show(pageId: string): boolean;
  name(pageId: string): string;
  offer(copy: PageCopy, by: string | null): void;
}

/** What settles by itself within this time isn't worth a word. */
const MOMENT_MS = 3000;
const ANSWER_MS = 15_000;
const RETRY_MAX_MS = 30_000;
const PREFIX = 'unsaved:';

interface Waiting {
  page: UnsavedPage;
  /** It takes longer than a moment. */
  late: boolean;
  tries: number;
  work?: Promise<void>;
  retry?: ReturnType<typeof setTimeout>;
  end(): void;
}
const pages: Waiting[] = [];
let made = 0;
let here: Here | null = null;
let wanted: Pick<UnsavedPage, 'pageId' | 'library'> | null = null;
let message: {text: string; shown: boolean; id: number} | undefined;

/** Whether it belongs to who is here. */
export const isTheirs = (page: Pick<UnsavedPage, 'by'>): boolean => {
  if (page.by === undefined) return true;
  page.by ??= lastPerson();
  return page.by === lastPerson();
};
const canStore = (one: Waiting): boolean => pages.includes(one) && here?.library === one.page.library && isTheirs(one.page) && (one.page.by === undefined || !isAway());

/** One message for all of them. */
function tell(): void {
  const late = pages.filter((one) => one.late && isTheirs(one.page));
  const last = late[late.length - 1], count = new Set(late.map(({page}) => `${page.library} ${page.pageId}`)).size;
  // Closing asks about text of somebody who isn't here now, too. So it says why, and no more.
  const text = !here ? undefined : !last ? pages.some((one) => one.late) ? t('unsaved.others') : undefined
    : count > 1 ? t('unsaved.pages', {count})
      : last.page.library === here.library ? t('unsaved.page', {name: last.page.name || pageName(last.page.pageId)}) : t('unsaved.aPage');
  const shown = count === 1 && last.page.library === here?.library && openPageIds().includes(last.page.on ?? last.page.pageId);
  if (text === message?.text && shown === message?.shown) return;
  if (message) dismissToast(message.id);
  message = text === undefined ? undefined : {text, shown, id: showToast(!last || shown ? {message: text, durationMs: Infinity, keep: shown} : {message: text, actionLabel: t('unsaved.showNewPage'), durationMs: Infinity, keep: true, onAction: () => {
    const page = pages.map((one) => one.page).filter(isTheirs).pop();
    wanted = page ? {pageId: page.on ?? page.pageId, library: page.library} : null;
    if (wanted && wanted.library !== here?.library) setServerUrlOverride(wanted.library);
    else showWanted();
  }})};
}

/** Another page is shown. If somebody asked for one, it comes as soon as its library is open. */
export function showWanted(): void {
  tell();
  if (wanted && wanted.library === here?.library && here.show(wanted.pageId)) wanted = null;
}

function store(one: Waiting): Promise<void> {
  if (one.work || !canStore(one)) return one.work ?? Promise.resolve(); // it goes on when they are back
  clearTimeout(one.retry);
  const {client} = here!;
  let result: Stored = 'again';
  one.work = waitForSave(one.page.store(client, one.page, () => canStore(one)).then((answer) => { result = answer; }, () => undefined), Date.now() + ANSWER_MS).then(() => {
    one.work = undefined;
    if (!pages.includes(one)) return;
    if (result === 'again' || (typeof result === 'object' && !canStore(one))) {
      one.retry = setTimeout(() => void store(one), Math.min(1000 * 2 ** one.tries++, RETRY_MAX_MS));
      return;
    }
    one.end();
    if (typeof result === 'object') here!.offer(result, one.page.by ?? null);
  });
  return one.work;
}

const again = (): void => { tell(); for (const one of [...pages]) void store(one); };

/** Keeps what a page still has to store. Returns what tries it at once. */
export function keepUnsaved(page: UnsavedPage): () => void {
  const id = PREFIX + ++made;
  const unregister = registerPageSaver(id, {
    flush: () => store(one),
    resume: () => {},
    leave: () => { if (canStore(one)) page.send(here!.client, page); },
    hasUnsavedEdits: () => true,
    isStuck: () => page.stuck || one.tries > 0 || Date.now() - since >= ANSWER_EXPECTED_MS,
  });
  const since = Date.now();
  const one: Waiting = {page, late: false, tries: 0, end: () => {
    if (!pages.includes(one)) return;
    pages.splice(pages.indexOf(one), 1);
    clearTimeout(one.retry);
    clearTimeout(moment);
    unregister();
    setPageSaveStatus(id, null);
    tell();
  }};
  pages.push(one);
  setPageSaveStatus(id, 'save failed');
  const moment = setTimeout(() => { one.late = true; tell(); }, MOMENT_MS);
  const now = (): void => void store(one);
  now();
  return now;
}

/** What is still to be stored of a page that opens again, if it is theirs who is here. `take` ends
 *  the waiting, once the open page has it. */
export function unsavedPage(pageId: string, library = getServerUrlOverride()): {page: UnsavedPage; take(): void} | undefined {
  const one = pages.find((one) => one.page.pageId === pageId && one.page.library === library && !one.page.properties && isTheirs(one.page));
  return one && {page: one.page, take: () => one.end()};
}

/** What a page is called in the library that is open. */
export const pageName = (pageId: string): string => here?.name(pageId) ?? t('common.untitled');

/** Offers a copy, for a page that finds out by itself that it can't take something. */
export const offerCopy = (copy: PageCopy, by: string | null): void => here?.offer(copy, by);

/** The window shows this library. Returns what to call when it doesn't any more. */
export function openForUnsaved(library: Here): () => void {
  here = library;
  const stops = [watchPerson(again), () => window.removeEventListener('online', again)];
  window.addEventListener('online', again);
  again();
  showWanted();
  return () => { stops.forEach((stop) => stop()); if (here === library) here = null; };
}

/** Whether a request stores something that waits here: it is judged by what comes of it. */
export const isStoringUnsaved = (pageId: string): boolean => pages.some(({page, work}) => work && page.pageId === pageId);
