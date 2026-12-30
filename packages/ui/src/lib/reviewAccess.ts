import {useCallback, useSyncExternalStore} from 'react';
import type {DataClient} from '@book.dev/sdk';
import {useData} from '@/data';
import {lastPerson, watchPerson} from '@/lib/person';

/**
 * Whether the server shows somebody the comments and suggestions of a page, as it said when the
 * page asked for them. It keeps them from the public of a page: visitors, and whoever is signed
 * in without a part in the library or the page.
 */
const said = new WeakMap<DataClient, Map<string, boolean>>();
const listeners = new Set<() => void>();
const keyOf = (pageId: string, who: string | null): string => `${pageId} ${who ?? ''}`;

export function noteReviewShown(client: DataClient, pageId: string, who: string | null, shown: boolean): void {
  let pages = said.get(client);
  if (!pages) said.set(client, pages = new Map());
  const key = keyOf(pageId, who);
  if (pages.get(key) === shown) return;
  pages.set(key, shown);
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  const stop = watchPerson(listener);
  return () => { listeners.delete(listener); stop(); };
};

/** Undefined until the server has said. */
export function useReviewShown(pageId: string | null): boolean | undefined {
  const client = useData();
  const read = useCallback(() => pageId === null ? undefined : said.get(client)?.get(keyOf(pageId, lastPerson())), [client, pageId]);
  return useSyncExternalStore(subscribe, read, () => undefined);
}
