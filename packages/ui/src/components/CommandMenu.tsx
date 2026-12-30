import {
  CommandDialog,
  CommandDialogClose,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/components/ui/command';
import React from 'react';
import {flushSync} from 'react-dom';
import './command-menu.css';
import './command-palette-polish.css';
import type {AiSearchResult, PageMeta} from '@book.dev/sdk';
import {FilePlus2, FileText} from 'lucide-react';
import {EnterCap} from '@/components/ui/key-cap';
import {useData} from '@/data';
import {useHud, useNavigation, useTranslation} from '@/providers';
import {useAppCommands, type AppCommand, type CommandGroup as CmdGroup} from '@/components/useAppCommands';
import {useLibraryClosed} from '@/lib/libraryClosed';
import {useLibraryRights} from '@/lib/rights';
import {readPageIcon} from '@/lib/pageIcon';
import {PageIcon} from '@/components/PageIcon';
import type {PageLinkResult} from '@/lib/pageLinks';
import {readFavorites, subscribeFavorites} from '@/lib/favorites';
import {readRecents, subscribeRecents} from '@/lib/recents';
import {pagePathLabel} from '@/lib/pagePath';
import {featureShown, isAiFeature, readFeatureVisibility} from '@/lib/aiFeatures';
import {ariaShortcut} from '@/lib/shortcuts';
import {t} from '@/i18n';
import {suppressContextMenu} from '@/lib/suppressContextMenu';

const WORD_BREAK = /[\s,:/&–—-]/;

/** Whether some word in the text starts with the token. */
const startsWord = (text: string, token: string): boolean => {
  for (let at = text.indexOf(token); at >= 0; at = text.indexOf(token, at + 1)) {
    if (at === 0 || WORD_BREAK.test(text[at - 1])) return true;
  }
  return false;
};

/**
 * How well a row answers the query: 0 the title starts with it, 1 a word in the
 * title does, 2 the title contains it, 3 only the keywords or path do. Every word
 * typed must appear somewhere, so a row never surfaces on scattered letters.
 * Keywords are never shown, so they count only from the start of a word: "np" must
 * not find Add to favorites through "unpin". A path is on screen, so any part will do.
 */
const rank = (tokens: string[], query: string, title: string, {keywords = '', path = ''}: {keywords?: string; path?: string}): number => {
  const name = title.toLowerCase();
  const shown = `${name} ${path.toLowerCase()}`;
  const hidden = keywords.toLowerCase();
  if (!tokens.every((token) => shown.includes(token) || startsWord(hidden, token))) return -1;
  if (name.startsWith(query)) return 0;
  if (tokens.every((token) => startsWord(name, token))) return 1;
  return tokens.every((token) => name.includes(token)) ? 2 : 3;
};

/** Matching rows, best first; ties keep the order they came in. */
const ranked = <T,>(items: T[], score: (item: T) => number): {items: T[]; best: number} => {
  const hits = items.map((item) => ({item, at: score(item)})).filter((hit) => hit.at >= 0).sort((a, b) => a.at - b.at);
  return {items: hits.map((hit) => hit.item), best: hits[0]?.at ?? 9};
};

const displayName = (name: string | null): string =>
  name && name.trim().length > 0 ? name : t('common.untitled');

/** Command groups in display order, with their localised headings. */
const GROUP_ORDER: CmdGroup[] = ['create', 'view', 'navigation', 'app'];

// The palette is a unified search surface (IA-1): page titles are matched
// client-side ({@link rank}), while database ROWS and content SNIPPETS come from async
// searches. Fire those only once the query has some substance, so a single
// keystroke doesn't list every table or hit the note index.
const MIN_ASYNC_QUERY = 2;

const ROW_ICON = 'mr-2 inline-flex h-4 w-4 shrink-0 items-center justify-center text-center text-sm leading-none';

/** Async search results, tagged with the query they answer so the palette can tell
 *  a settled answer from one still loading. */
interface AsyncResults {
  query: string;
  rows: PageLinkResult[];
  notes: AiSearchResult[];
}

/** Whether the rows and notes on hand still answer an earlier query. */
const isPending = (query: string, answer: AsyncResults) =>
  query.length >= MIN_ASYNC_QUERY && answer.query.toLowerCase() !== query;

export function CommandMenu() {
  const {hud, setHud} = useHud();
  const {pages, currentPageId, selectPage, selectPageAtBlock, searchRows, setPageHint, createPage} = useNavigation();
  const {change} = useLibraryRights();
  const {refusal} = useLibraryClosed();
  const {t} = useTranslation();
  const client = useData();
  const commands = useAppCommands();
  const open = hud.commandPalette.open;

  // Controlled query so AI features set to "enabled" surface only while the
  // user is searching (disabled ones never; recommended ones always).
  const [search, setSearch] = React.useState('');
  const listRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (open) return;
    setSearch('');
    setMoved(false);
  }, [open]);
  const searching = search.trim().length > 0;
  const query = search.trim().toLowerCase();
  const searchTokens = React.useMemo(() => query.split(/\s+/).filter(Boolean), [query]);
  // The palette ranks its own rows (cmdk's `shouldFilter` is off). cmdk's fuzzy
  // scorer matches letters scattered across a command's keyword blob, which put
  // unrelated commands above, and selected before, the note that held the words.
  const foundCommands = React.useMemo(
    () =>
      ranked(
        commands.filter(
          (c) =>
            (!isAiFeature(c.id) || featureShown(readFeatureVisibility(c.id), searching)) && (searching || !c.searchOnly),
        ),
        (c) => (searching ? rank(searchTokens, query, c.title, {keywords: c.keywords}) : 0),
      ),
    [commands, searching, searchTokens, query],
  );

  // ── Unified search: database rows + content snippets ────────────────────────
  // Rows (searchRows) work on every transport. Content snippets (client.aiSearch,
  // the engine-independent BM25 index — never gated by AI-feature visibility, so
  // lexical search is always available) return block-anchored hits on BOTH
  // transports: the hosted server and the in-webview local client, which runs the
  // same BM25 index over its embedded PGlite (Epic 3.1) — so the pure-web build
  // gets content search too, not just page/row matches.
  const [async_, setAsync] = React.useState<AsyncResults>({query: '', rows: [], notes: []});
  const reqRef = React.useRef(0);
  React.useEffect(() => {
    const q = search.trim();
    if (!open || q.length < MIN_ASYNC_QUERY) {
      setAsync({query: '', rows: [], notes: []});
      return;
    }
    const seq = ++reqRef.current;
    const timer = setTimeout(() => {
      void Promise.allSettled([searchRows(q, 6), client.aiSearch(q, 6)]).then(([rowsRes, notesRes]) => {
        if (seq !== reqRef.current) return; // a newer keystroke superseded this
        setAsync({
          query: q,
          rows: rowsRes.status === 'fulfilled' ? rowsRes.value : [],
          notes: notesRes.status === 'fulfilled' ? notesRes.value.results : [],
        });
      });
    }, 180);
    return () => clearTimeout(timer);
  }, [search, open, searchRows, client]);

  // Results land after the query, and can land above the lit row. Until the person
  // moves it, the fill belongs on the first row: Enter must never act on something
  // further down than the best match. Home goes through cmdk's own selection, so
  // `aria-activedescendant` follows.
  const [moved, setMoved] = React.useState(false);
  const homing = React.useRef(false);
  React.useLayoutEffect(() => {
    const list = listRef.current;
    const first = list?.querySelector('[cmdk-item]:not([aria-disabled="true"])');
    if (moved || !first || first.getAttribute('aria-selected') === 'true') return;
    homing.current = true;
    list?.dispatchEvent(new KeyboardEvent('keydown', {key: 'Home', bubbles: true}));
    homing.current = false;
    // Only an answer moves the fill; `moved` is read as it stood when it landed.
  }, [async_]);
  const trackMove = (event: React.KeyboardEvent) => {
    const step = event.ctrlKey ? /^[npjk]$/ : /^(Arrow(Up|Down)|Home|End)$/;
    // Flushed, so cmdk's own handler finds the held rows selectable on this press.
    if (!homing.current && step.test(event.key)) flushSync(() => setMoved(true));
  };
  // Browsers can report a move when a row arrives under a resting pointer. That is
  // not a choice, so compare positions (`movementX` differs between engines).
  const travelled = React.useRef(false);
  React.useEffect(() => {
    if (!open) return;
    let last = '';
    travelled.current = false;
    const track = (event: PointerEvent) => {
      const at = `${event.screenX},${event.screenY}`;
      travelled.current = last !== '' && at !== last;
      last = at;
    };
    window.addEventListener('pointermove', track, true);
    return () => window.removeEventListener('pointermove', track, true);
  }, [open]);
  const trackPointer = (event: React.PointerEvent) => {
    if (moved || !travelled.current) return;
    flushSync(() => setMoved(true));
    // The row under the pointer was not selectable when this move reached it.
    (event.target as Element).closest('[cmdk-item]')
      ?.dispatchEvent(new PointerEvent('pointermove', {bubbles: true, screenX: event.screenX, screenY: event.screenY}));
  };

  // cmdk can retain a scroll offset while restoring/reordering filtered groups.
  // Reconcile after its layout effects, including async result arrival, so the
  // selected row and its glide return to the visible portion of this list.
  React.useLayoutEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      listRef.current?.querySelector<HTMLElement>('[cmdk-item][aria-selected="true"]')
        ?.scrollIntoView({block: 'nearest'});
    });
    return () => cancelAnimationFrame(frame);
  }, [open, search, async_]);

  // Favourites + recents live in localStorage; bump on change so the palette
  // reflects a pin/visit made while it's open.
  const [version, setVersion] = React.useState(0);
  React.useEffect(() => subscribeFavorites(() => setVersion((v) => v + 1)), []);
  React.useEffect(() => subscribeRecents(() => setVersion((v) => v + 1)), []);

  // The list keeps its height while a search is out, so it moves once per answer
  // instead of collapsing to the "Searching…" line and growing back.
  const [held, setHeld] = React.useState<string>();
  const changeSearch = (next: string) => {
    if (!isPending(query, async_)) {
      const rows = listRef.current?.style.getPropertyValue('--cmdk-list-height');
      setHeld(rows ? `calc(${rows} + 16px)` : undefined);
    }
    setMoved(false);
    setSearch(next);
  };

  const setOpen = React.useCallback(
    (open: boolean) => {
      setHud((draft) => {
        draft.commandPalette.open = open;
        return draft;
      });
    },
    [setHud],
  );

  const run = React.useCallback(
    (action: () => void) => {
      action();
      setOpen(false);
    },
    [setOpen],
  );

  const byId = React.useMemo(() => new Map(pages.map((p) => [p.id, p] as const)), [pages]);
  // Resolve stored id lists to live pages (dropping any since deleted).
  const resolve = React.useCallback(
    (ids: string[]): PageMeta[] => ids.map((id) => byId.get(id)).filter((p): p is PageMeta => !!p),
    [byId],
  );
  // `version` participates so a pin/visit re-derives these lists.
  const favorites = React.useMemo(() => {
    void version;
    return resolve(readFavorites());
  }, [resolve, version]);
  const recents = React.useMemo(() => {
    void version;
    return resolve(readRecents())
      .filter((p) => p.id !== currentPageId)
      .slice(0, 6);
  }, [resolve, version, currentPageId]);

  const groupHeading: Record<CmdGroup, string> = {
    create: t('command.groupCreate'),
    view: t('command.groupView'),
    navigation: t('command.groupNavigation'),
    app: t('command.groupApp'),
  };

  // Names aren't unique: the ancestor path disambiguates same-named rows (and
  // joins the cmdk value so typing a parent's name finds the right child).
  const pageItem = (page: PageMeta, scope: string) => {
    const path = pagePathLabel(page, byId);
    return (
      <CommandItem
        key={`${scope}:${page.id}`}
        className="group/row"
        aria-current={page.id === currentPageId ? 'page' : undefined}
        value={`${displayName(page.name)} ${path} ${page.id} ${scope}`}
        onSelect={() => run(() => selectPage(page.id))}
      >
        <PageIcon
          value={readPageIcon(page.id)}
          className={ROW_ICON}
        />
        <span className="truncate">{displayName(page.name)}</span>
        {path && <span className="ml-2 min-w-0 truncate text-xs text-muted-foreground">{path}</span>}
        {page.id === currentPageId && (
          <span className="ml-3 shrink-0 text-xs font-normal text-muted-foreground">{t('command.current')}</span>
        )}
        <EnterCap />
      </CommandItem>
    );
  };

  // The last async answer stays up while the next one loads, narrowed to the
  // rows that still hold every typed word, so results never blink out and back.
  const pending = isPending(query, async_);
  const holds = (text: string) => !pending || searchTokens.every((token) => text.toLowerCase().includes(token));
  // Those rows answer the previous search, so none is lit and Enter leaves them
  // alone until this answer lands, or the person picks one out themselves.
  const unlit = 'group/row data-[disabled=true]:pointer-events-auto data-[disabled=true]:opacity-100';
  const heldRow = {disabled: pending && !moved, className: unlit};
  const showAsync = query.length >= MIN_ASYNC_QUERY;
  const rows = showAsync ? async_.rows.filter((row) => holds(`${row.label} ${row.path ?? ''}`)) : [];
  const notes = showAsync ? async_.notes.filter((note) => holds(`${note.title} ${note.snippet}`)) : [];

  // At rest a page appears once: a favorite is not repeated under Recent, and
  // the full list comes last so the commands stay within reach.
  const favoriteIds = new Set(favorites.map((page) => page.id));
  const freshRecents = recents.filter((page) => !favoriteIds.has(page.id));
  const listed = new Set([...favoriteIds, ...freshRecents.map((page) => page.id)]);
  const foundPages = ranked(searching ? pages : pages.filter((page) => !listed.has(page.id)), (page) =>
    searching ? rank(searchTokens, query, displayName(page.name), {path: pagePathLabel(page, byId)}) : 0,
  );
  const commandsLead = !searching || foundCommands.best < Math.min(foundPages.best, 3);
  const keywordsOnly = foundCommands.best === 3;
  // Commands that match on hidden keywords alone wait for the notes that will sit
  // above them; shown early, one would hold the fill and Enter would run it.
  const commandsReady = !(keywordsOnly && pending);
  const found = foundPages.items.length + (commandsReady ? foundCommands.items.length : 0) + rows.length + notes.length;
  const nothing = searching && found === 0;
  // The offer to create a page is shown but not lit: a typo and Enter must not make
  // one. Only a move made while it is showing lights it, so earlier moves are dropped.
  const offering = nothing && !pending && change;
  const [offered, setOffered] = React.useState(offering);
  if (offering !== offered) {
    setOffered(offering);
    if (offering) setMoved(false);
  }
  // Only leftovers are showing, so no row is lit: say what the list is waiting for.
  const waiting = pending && !moved && !nothing && found === rows.length + notes.length;

  const commandItem = (cmd: AppCommand) => {
    const Icon = cmd.icon;
    return (
      <CommandItem key={cmd.id} className="group/row" value={`command ${cmd.id}`} disabled={cmd.disabled} aria-keyshortcuts={cmd.shortcut && ariaShortcut(cmd.shortcut)} onSelect={() => run(cmd.run)}>
        <Icon className="mr-2 h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{cmd.title}</span>
        {cmd.shortcut ? <CommandShortcut combo={cmd.shortcut} /> : <EnterCap />}
      </CommandItem>
    );
  };

  const pageGroup = foundPages.items.length > 0 && (
    <CommandGroup key="pages" heading={t('command.pages')}>
      {foundPages.items.map((page) => pageItem(page, 'page'))}
    </CommandGroup>
  );
  const commandGroups = searching
    ? foundCommands.items.length > 0 && (
      <CommandGroup key="commands" heading={t('command.groupCommands')}>{foundCommands.items.map(commandItem)}</CommandGroup>
    )
    : GROUP_ORDER.map((group) => {
      const items = foundCommands.items.filter((c) => c.group === group);
      return items.length > 0 && (
        <CommandGroup key={group} heading={groupHeading[group]}>{items.map(commandItem)}</CommandGroup>
      );
    });

  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      title={t('command.title')}
      description={t('command.placeholder')}
      commandProps={{shouldFilter: false, onKeyDown: trackMove}}
    >
      {/* App-owned entry policy; the installed CommandDialog stays untouched. */}
      <CommandInput
        data-command-palette-input=""
        placeholder={t('command.placeholder')}
        value={search}
        onValueChange={changeSearch}
        trailing={
          <>
            {/* Always mounted, so a screen reader hears its text change. */}
            <span role="status" className="shrink-0 text-xs text-muted-foreground">
              {waiting && <span data-command-palette-wait="" className="ml-2">{t('command.searching')}</span>}
            </span>
            <CommandDialogClose label={t('command.close')} />
          </>
        }
      />
      <CommandList
        ref={listRef}
        data-command-palette-list=""
        style={pending ? {height: held} : undefined}
        onPointerMove={trackPointer}
        onPointerDown={() => setMoved(true)}
        onContextMenu={suppressContextMenu}
      >
        {!searching && favorites.length > 0 && (
          <CommandGroup heading={t('command.groupFavorites')}>
            {favorites.map((page) => pageItem(page, 'favorite'))}
          </CommandGroup>
        )}
        {!searching && freshRecents.length > 0 && (
          <CommandGroup heading={t('command.groupRecent')}>
            {freshRecents.map((page) => pageItem(page, 'recent'))}
          </CommandGroup>
        )}
        {/* Commands lead at rest, and while searching whenever their titles fit the
            words better. A match on hidden keywords alone goes below every real hit. */}
        {commandsLead && commandGroups}
        {pageGroup}
        {!commandsLead && !keywordsOnly && commandGroups}
        {pages.length === 0 && !searching && !refusal && (
          <CommandGroup heading={t('command.pages')}>
            <CommandItem disabled value="__no_pages__">
              <FileText className="mr-2 h-4 w-4 text-muted-foreground" />
              <span className="text-muted-foreground">{t('command.noPages')}</span>
            </CommandItem>
          </CommandGroup>
        )}
        {rows.length > 0 && (
          <CommandGroup heading={t('command.rows')}>
            {rows.map((row) => (
              <CommandItem
                key={`row:${row.id}`}
                {...heldRow}
                value={`row ${row.id}`}
                data-search-row
                onSelect={() =>
                  run(() => {
                    setPageHint(row.id, row.label);
                    selectPage(row.id);
                  })
                }
              >
                <PageIcon value={row.icon || readPageIcon(row.id)} className={ROW_ICON} />
                <span className="truncate">{row.label}</span>
                {row.path && (
                  <span className="ml-2 min-w-0 truncate text-xs text-muted-foreground">{row.path}</span>
                )}
                <EnterCap />
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {notes.length > 0 && (
          <CommandGroup heading={t('command.notes')}>
            {notes.map((note) => (
              <CommandItem
                key={`note:${note.pageId}:${note.blockId ?? note.title}`}
                {...heldRow}
                value={`note ${note.pageId} ${note.blockId ?? ''}`}
                data-search-snippet
                onSelect={() =>
                  run(() =>
                    // Land on the matched block when the hit carries one (block-native
                    // pages); otherwise just open the page (legacy / title-only hits).
                    note.blockId ? selectPageAtBlock(note.pageId, note.blockId) : selectPage(note.pageId),
                  )
                }
              >
                <PageIcon value={readPageIcon(note.pageId)} className={ROW_ICON} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate">{note.title}</span>
                  {note.snippet && <span className="line-clamp-1 text-xs text-muted-foreground">{note.snippet}</span>}
                </span>
                <EnterCap />
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {!commandsLead && keywordsOnly && commandsReady && commandGroups}
        {nothing && (
          <>
            <div role="status" className="px-2 pb-2 pt-1.5 text-sm text-muted-foreground">
              {pending ? t('command.searching') : t('command.noResultsFor', {query: search.trim()})}
            </div>
            {offering && (
              <CommandItem disabled={!moved} className={unlit} value="__create_named__" onSelect={() => run(() => void createPage(search.trim()))}>
                <FilePlus2 className="mr-2 h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="truncate">{t('command.createNamed', {name: search.trim()})}</span>
                <EnterCap />
              </CommandItem>
            )}
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
