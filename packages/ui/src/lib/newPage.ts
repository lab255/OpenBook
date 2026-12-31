import {useSyncExternalStore} from 'react';
import type * as Y from 'yjs';
import type {DataClient} from '@book.dev/sdk';
import {createDoc, docToJSON} from '@/blockeditor/model';
import {lastPerson} from './person';
import {DEFAULT_PAGE_ICON, isIconStored} from './pageIcon';

/**
 * A new page is there at once, before the library has it: a title and an editor with a document
 * of their own. In the window it is a place like Home, so going back, tabs and panes need no
 * rules for it. Once the page in the library has loaded, title, text and cursor move there, and
 * the page takes this one's place.
 */
export interface NewPage {
  id: string;
  /** The address of its library. Null: the one that opens without. */
  library: string | null;
  /** The page in the library, once it can be opened. */
  pageId?: string;
  /** The name it is made with. */
  name: string;
  title: string;
  icon: string;
  doc: Y.Doc;
  database: boolean;
  /** Who writes it. It is nobody else's to see. */
  by: string | null;
  /** `arrived`: the page in the library shows everything. This stays until that has stored it, too. */
  state: 'making' | 'open' | 'storing' | 'arrived' | 'failed';
  /** What was sent to its page in the library without an answer. It can be there already. */
  sent?: {blocks: string[]; names: string[]};
  /** What its page in the library had already when it was left. It isn't this one's to store. */
  had?: {icon: string; title?: string};
  /** The page that couldn't take what is in this one, which isn't in the library itself yet. */
  copyOf?: string;
  /** Who wrote in `doc` here, by their Yjs ids, if it holds text of others too. */
  writers?: number[];
  /** Makes it, or tries again. */
  make(): void;
  /** Its page in the library shows everything. `kept` tells what that is, if it can't be stored there. */
  arrive(kept: () => KeptPage): void;
  /** Its page in the library can't be opened. */
  fail(error: unknown): void;
  /** It is on screen. */
  seen(): void;
  /** It isn't on screen any more. `store` puts what is in it in its page. */
  leave(store: StoreNewPage): void;
  /** Gives up what is in it. `trash` puts away its page in the library, if there is one. */
  discard(trash: TrashNewPage): void;
}

export type KeptPage = Pick<NewPage, 'doc' | 'title' | 'sent' | 'writers'>;
export type StoreNewPage = (client: DataClient, page: NewPage) => Promise<void>;
export type TrashNewPage = (client: DataClient, page: NewPage, pageId: string) => Promise<void>;

const PREFIX = 'new:';
export const isNewPage = (id: string | null | undefined): boolean => !!id?.startsWith(PREFIX);

const pages = new Map<string, NewPage>();
const listeners = new Set<() => void>();
const tell = (): void => [...listeners].forEach((listener) => listener());
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** This page still looks after what was typed before its page in the library was there. */
export const isArriving = (pageId: string): boolean => [...pages.values()].some((page) => page.pageId === pageId && page.state === 'arrived');
export const newPage = (id: string): NewPage | undefined => pages.get(id);
export const useNewPage = (id: string | null | undefined): NewPage | undefined => useSyncExternalStore(subscribe, () => pages.get(id ?? ''), () => undefined);

export function addNewPage(given: Pick<NewPage, 'name' | 'library' | 'database' | 'make' | 'arrive' | 'fail' | 'seen' | 'leave' | 'discard'>): NewPage {
  const id = PREFIX + crypto.randomUUID();
  const page: NewPage = {...given, id, title: given.name, icon: DEFAULT_PAGE_ICON, doc: createDoc(), by: lastPerson(), state: 'making'};
  pages.set(id, page);
  return page;
}

export function changeNewPage(id: string, change: Partial<NewPage>): void {
  const page = pages.get(id);
  if (!page) return;
  pages.set(id, {...page, ...change});
  tell();
}

export function dropNewPage(id: string): void {
  if (pages.delete(id)) tell();
}

/** Whether somebody put something in that the page in the library doesn't have. */
export function hasContent({title, name, icon, doc, sent}: NewPage): boolean {
  if (sent || title !== name || icon !== DEFAULT_PAGE_ICON) return true;
  const blocks = docToJSON(doc);
  return blocks.length > 1 || blocks.some((block) => block.type !== 'paragraph' || !!block.text?.length);
}

/** Where its title goes, `now` being the one that the page in the library has. Without `name` that
 *  keeps its own, which somebody else gave it, and a title it never had goes in the text: `lead`. */
export function placeTitle({title, name, sent, had}: Pick<NewPage, 'title' | 'name' | 'sent' | 'had'>, now: string): {name?: string; lead: string} {
  if (title === had?.title) return {lead: ''};
  return [title, name, ...sent?.names ?? []].includes(now) ? {name: title, lead: ''} : {lead: title};
}

/** The icon that was chosen in it, if one was and its page doesn't have it yet. */
export const chosenIcon = ({icon, had, pageId}: Pick<NewPage, 'icon' | 'had' | 'pageId'>): string | undefined =>
  icon === (had?.icon ?? DEFAULT_PAGE_ICON) && (!pageId || isIconStored(pageId, icon)) ? undefined : icon;

/** The id of its page in the library, as soon as there is one. */
export const whenMade = (id: string): Promise<string> => new Promise((resolve, reject) => {
  const look = (): void => {
    const page = pages.get(id);
    if (page?.pageId) resolve(page.pageId);
    else if (!page || page.state === 'failed') reject(new Error('The page could not be made'));
    else return;
    listeners.delete(look);
  };
  listeners.add(look);
  look();
});

// ── Where it is open ──────────────────────────────────────────────────────────

const shown: string[] = [];
export const isShown = (id: string): boolean => shown.includes(id);
/** `store` comes from the screen, so that the exported viewer, which has none, stays without it. */
export function showNewPage(id: string, store: StoreNewPage): () => void {
  shown.push(id);
  pages.get(id)?.seen();
  return () => {
    shown.splice(shown.indexOf(id), 1);
    // React can take a part away and put it back at once.
    queueMicrotask(() => { if (!isShown(id)) pages.get(id)?.leave(store); });
  };
}
