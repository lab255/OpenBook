import {useCallback, useEffect, useRef, useState, type RefObject} from 'react';
import {suggestionKind, SUGGESTION_SCOPE, type DataClient, type StoredSuggestion} from '@book.dev/sdk';
import {subscribeSchema} from '@/components/database/saveDatabaseSchema';
import {useData} from '@/data';
import {getBlockEditorDoc, subscribeBlockEditorDocs} from '@/lib/aiBridge';
import {subscribeReviewData} from '@/lib/reviewPane';
import {previewRound, previewSuggestion, type PreviewRound, type SuggestionPreview} from '@/lib/suggestionPreview';
import {useTranslation} from '@/providers';

/** Typing in the page settles before the cards beside it are worked out again. */
const SETTLES_MS = 250;
/** Cards this near to the view are worked out before they come into it. */
const NEAR = '300px 0px';
/** How long the other cards wait for one whose reads don't answer. */
const WAITS_MS = 3000;

export type PreviewState = SuggestionPreview | {state: 'loading'} | {state: 'failed'};

type Translate = ReturnType<typeof useTranslation>['t'];

/** The cards beside one page. They read it once, together, and hear together that it changed. */
interface Watch {
  cards: Set<() => void>;
  round: PreviewRound | null;
  t: Translate | null;
  /** Something changed: soon, everyone looks again. */
  changed: () => void;
  stop: () => void;
}
const watches = new WeakMap<DataClient, Map<string, Watch>>();

function watchPage(pageId: string): Watch {
  const cards: Watch['cards'] = new Set();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const changed = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => { watch.round = null; cards.forEach((card) => card()); }, SETTLES_MS);
  };
  let doc = getBlockEditorDoc(pageId);
  doc?.on('update', changed);
  const unsubscribe = [
    subscribeReviewData(changed),
    // The page can be opened, or closed, while its cards are shown.
    subscribeBlockEditorDocs(() => {
      const next = getBlockEditorDoc(pageId);
      if (next === doc) return;
      doc?.off('update', changed);
      doc = next;
      doc?.on('update', changed);
      changed();
    }),
  ];
  const watch: Watch = {cards, round: null, t: null, changed, stop: () => { clearTimeout(timer); doc?.off('update', changed); unsubscribe.forEach((stop) => stop()); }};
  return watch;
}

function join(client: DataClient, pageId: string, card: () => void): {watch: Watch; leave: () => void} {
  const pages = watches.get(client) ?? new Map<string, Watch>();
  watches.set(client, pages);
  const watch = pages.get(pageId) ?? watchPage(pageId);
  pages.set(pageId, watch);
  watch.cards.add(card);
  return {watch, leave: () => {
    watch.cards.delete(card);
    if (watch.cards.size) return;
    watch.stop();
    if (pages.get(pageId) === watch) pages.delete(pageId);
  }};
}

/** One card at a time, with room between them for whoever is typing. One that takes too long
 *  goes on by itself, and the next has its turn. */
let queue: Promise<void> = Promise.resolve();
const inTurn = (work: () => Promise<void>, late: () => void): void => {
  queue = queue.then(() => new Promise((next) => {
    setTimeout(() => {
      const timer = setTimeout(() => { late(); next(); }, WAITS_MS);
      const done = (): void => { clearTimeout(timer); next(); };
      work().then(done, done);
    });
  }));
};

/** Whether the card is in view, or about to be. */
function useNear(card: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !card.current) return;
    const observer = new IntersectionObserver((entries) => setNear(entries[entries.length - 1].isIntersecting), {rootMargin: NEAR});
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [card]);
  return near;
}

/** What accepting an open suggestion would do, kept up with the page while its card is in view. */
export function useSuggestionPreview(s: StoredSuggestion, card: RefObject<HTMLElement | null>): {
  preview: PreviewState;
  retry: () => void;
  /** Reads everything again. False if accepting would now do something else, which is then shown. */
  stillSo: () => Promise<boolean>;
} {
  const client = useData();
  const {t} = useTranslation();
  const [preview, setPreview] = useState<PreviewState>({state: 'loading'});
  const [asked, setAsked] = useState(0);
  const watch = useRef<Watch | null>(null);
  const open = s.status === 'open';
  const near = useNear(card);

  useEffect(() => {
    if (!open) return;
    const joined = join(client, s.pageId, () => setAsked((n) => n + 1));
    watch.current = joined.watch;
    return () => { watch.current = null; joined.leave(); };
  }, [client, s.pageId, open]);

  // What it is about may be in a database, which changes without the page.
  const kind = suggestionKind(s.payload);
  const databaseId = kind && ['database', 'row'].includes(SUGGESTION_SCOPE[kind]) && typeof s.payload.databaseId === 'string' ? s.payload.databaseId : null;
  useEffect(() => {
    if (!open || !databaseId) return;
    const changed = (): void => watch.current?.changed();
    const rows = client.subscribeRows(databaseId, changed);
    const schema = subscribeSchema(client, (_database, id) => { if (id === databaseId) changed(); });
    return () => { rows(); schema(); };
  }, [client, databaseId, open]);

  useEffect(() => {
    const shared = watch.current;
    if (!open || !near || !shared) return;
    let current = true;
    let round: PreviewRound | null = null;
    inTurn(async () => {
      if (!current) return;
      if (shared.t !== t) { shared.round = null; shared.t = t; }
      const next = await previewSuggestion(round = shared.round ??= previewRound(client, t), s, t).catch(() => ({state: 'failed'} as const));
      if (current) setPreview(next);
    }, () => {
      // The others don't wait for the same answer, they ask again.
      if (shared.round === round) shared.round = null;
    });
    return () => { current = false; };
  }, [client, s, t, open, near, asked]);

  const retry = useCallback(() => {
    if (watch.current) watch.current.round = null;
    setAsked((n) => n + 1);
  }, []);

  const stillSo = useCallback(async () => {
    const next = await previewSuggestion(previewRound(client, t), s, t).catch(() => ({state: 'failed'} as const));
    if (JSON.stringify(next) === JSON.stringify(preview)) return true;
    setPreview(next);
    return false;
  }, [client, s, t, preview]);

  return {preview, retry, stillSo};
}
