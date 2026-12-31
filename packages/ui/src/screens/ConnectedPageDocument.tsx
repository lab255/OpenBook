import {decodeUpdate} from 'yjs';
import type * as Y from 'yjs';
import {rememberSnapshotRevision, snapshotRevision} from '@/blockeditor/jsonSeed';
import {ANSWER_EXPECTED_MS, SAVE_FLUSH_TIMEOUT_MS, TRASH_PROBE_MS, waitForSave} from '@/lib/saveDeadline';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {getServerUrlOverride, isNetworkViewOnly, isPageTrashedError, PageTrashedError, PageRevisionConflictError, ICON_PROPERTY_ID, type PageSnapshot, type StoredPage} from '@book.dev/sdk';
import {useData} from '@/data';
import {clearLastPage, useConfirm, useNavigation, usePreferences, useTranslation} from '@/providers';
import {ErrorBoundary, ErrorFallback} from '@/components/ErrorBoundary';
import {HOME_PAGE_ID} from '@/lib/homePage';
import {markPageCrashed} from '@/lib/crashRecovery';
import {hydratePageIcons, usePageIcon, writePageIcon} from '@/lib/pageIcon';
import {conflictedPageIds, keptPageIds} from '@/lib/pageDocActions';
import {isArriving} from '@/lib/newPage';
import {keepUnsaved, offerCopy, unsavedPage} from '@/lib/unsavedPages';
import {isReplaced, mergeUnsaved, sendUnsaved, storeUnsaved} from '@/blockeditor/unsavedText';
import type {UnsavedOnPage} from './pageChrome';
import {isOwnLibrary} from '@/lib/networkAudience';
import {lastPerson, watchPerson} from '@/lib/person';
import {isPageReadOnly, refusedPageWrite} from '@/lib/useCanWrite';
import {isRefused} from '@/components/settings/adminGate';
import {usePlatformCapabilities} from '@/providers/PlatformCapabilitiesProvider';
import {setPageSaveStatus, registerPageSaver, resumePageSaves} from '@/lib/pageSaveStatus';
import {DatabaseView} from '@/components/database/DatabaseView';
import BlockPageDocument from './BlockPageDocument';

export interface ConnectedPageDocumentProps {
  /** Stable page id (UUID) this editor reads from and writes to. */
  pageId: string;
}


/**
 * A {@link PageDocument} wired to the data client + {@link NavigationProvider}.
 * Loads content + name, autosaves edits, renames from the title field, and —
 * for real-time collaboration — subscribes to the server's live page stream and
 * applies snapshots saved by other clients. Server revisions order content;
 * timestamps remain a compatibility fallback for older servers.
 */
export const ConnectedPageDocument: React.FC<ConnectedPageDocumentProps> = ({pageId}) => {
  const client = useData();
  const confirm = useConfirm();
  const {preferences} = usePreferences();
  const {t} = useTranslation();
  const {pages, deletePage, setPageHint, closePage, selectPage} = useNavigation();

  const [title, setTitle] = useState('');
  // The icon lives on page.properties (lib/pageIcon's cache); read it reactively
  // so it updates when the page loads or the user picks a new one.
  const icon = usePageIcon(pageId);
  const [incoming, setIncoming] = useState<{data: PageSnapshot; version: number; replace?: boolean} | undefined>(undefined);
  // The hosted-database id resolved from the page record itself (getPage /
  // subscribePage both join it). This is independent of the nav `pages` list, so
  // it's available right after a database page is created — before the list has
  // re-streamed to include it — which keeps the editor in `compact` layout from
  // the first paint instead of briefly reserving a document's worth of trailing
  // whitespace above the view. `undefined` = not yet known (probe by page id).
  const [resolvedHostedDbId, setResolvedHostedDbId] = useState<string | null | undefined>(undefined);

  const nameRef = useRef<string | null>(null);
  const renameBlocked = useRef(false);
  const renameProbeAt = useRef(0);
  const renameError = useRef<unknown>(undefined);
  const renameFlight = useRef<Promise<void> | null>(null);
  const renameSentAt = useRef(0);
  /** The last try failed. Unlike `renameError`, this stays until one works. */
  const renameFailed = useRef(false);
  /** The library was away: a save failed, or the title came back meanwhile. The page can have a newer
   *  name by now, so until that was looked up nothing that is sent carries the one here. */
  const mustLook = useRef(false);
  const renameStuck = useCallback(() => renameFailed.current || mustLook.current || (!!renameFlight.current && Date.now() - renameSentAt.current >= ANSWER_EXPECTED_MS), []);
  const sentName = useRef<string | null>(null);
  const renameTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // True once this document unmounted or switched pages — gates the rename
  // retry so a late rejection can't re-arm a timer nothing will ever clear.
  const disposedRef = useRef(false);
  // True while the user has typed a title the server hasn't confirmed yet. The
  // `updatedAt` ordering guard below can't protect the title on its own: a
  // concurrent page write (a content save, this page's database-creation echo,
  // or a peer) comes back with a *newer* updatedAt but the *pre-rename* name,
  // which would otherwise overwrite the freshly-typed title and — via
  // `nameRef` — get re-persisted by the pending rename. While this is set,
  // incoming names are not applied (OB-278: "UI renames silently revert").
  const hasPendingRenameRef = useRef(false);
  // Highest server revision (or legacy timestamp) saved or applied. Echo handling (not re-saving content a peer sent us) lives in
  // PageDocument's content-digest check, so this is just an ordering guard.
  const lastUpdatedRef = useRef<string>('');
  const lastRevisionRef = useRef<number | undefined>(undefined);
  const reseedRef = useRef(false);
  const replacementRefetchRef = useRef(false);
  const latestPageRef = useRef<StoredPage | null>(null);
  const lastEpochRef = useRef<number | undefined>(undefined);
  // Title metadata has its own ordering watermark. Content saves advance
  // `lastUpdatedRef`, but an equal-timestamp rename must still be applied.
  const lastTitleUpdatedRef = useRef<string>('');
  const lastTitleRevisionRef = useRef<number | undefined>(undefined);
  const titleActiveRef = useRef(false);
  // A title stays with the person who typed it, like the text. In the library kept on this
  // device it doesn't matter who is signed in.
  const own = isOwnLibrary(client, !!usePlatformCapabilities().serverControls);
  const titleBy = useRef<string | null>(null);
  const mayRename = useCallback(() => own || titleBy.current === null || titleBy.current === lastPerson(), [own]);
  const readOnly = useCallback(() => isNetworkViewOnly(client) || isPageReadOnly(client, pageId), [client, pageId]);
  const versionRef = useRef(0);
  /** What the page was called before the title was typed, and what was sent of it since. */
  const names = useRef(new Set<string | null>());
  const [library] = useState(getServerUrlOverride);
  /** What wasn't saved when this page was left before. `whole`: all of it is on the page again. */
  const back = useRef<{kept: NonNullable<ReturnType<typeof unsavedPage>>; whole: boolean} | null>(null);
  const [unsaved] = useState<UnsavedOnPage>(() => ({
    bringBack(doc: Y.Doc) {
      loadedRef.current = true;
      const {text, page} = back.current?.kept.page ?? {};
      if (!text) return;
      const latest = latestPageRef.current;
      const merged = latest && isReplaced(latest, page ?? null) ? null : mergeUnsaved(doc, text);
      if (!merged || merged.lost.length) back.current!.whole = false; // it offers the rest by itself
    },
    saves() {
      if (!back.current?.whole) return;
      back.current.kept.take();
      back.current = null;
    },
  }));
  const shownRef = useRef<string | null>(null);
  const loadedRef = useRef(false);

  const applyPage = useCallback(
    (page: StoredPage) => {
      rememberSnapshotRevision(page.data, page.rev, page.contentEpoch);
      resumePageSaves(pageId);
      // Don't let an incoming name overwrite the title while the field is
      // focused (the user is typing) or a local rename is still unconfirmed
      // (its echo predates this edit) — OB-278.
      if (
        (page.rev !== undefined ? page.rev >= (lastTitleRevisionRef.current ?? 0) : page.updatedAt >= lastTitleUpdatedRef.current) &&
        !titleActiveRef.current &&
        !hasPendingRenameRef.current
      ) {
        setTitle(page.name ?? '');
        nameRef.current = page.name ?? null;
        setPageHint(pageId, page.name);
        lastTitleUpdatedRef.current = page.updatedAt;
        lastTitleRevisionRef.current = page.rev;
      }
      setResolvedHostedDbId(page.hostedDatabaseId);
      hydratePageIcons([{id: page.id, icon: page.properties[ICON_PROPERTY_ID] as string | null | undefined}]);
      // Revision equality identifies a replay, even when timestamps tie or
      // run backwards. Metadata above retains its pending-title guard.
      if (page.rev !== undefined ? page.rev > (lastRevisionRef.current ?? 0) : page.updatedAt > lastUpdatedRef.current) {
        latestPageRef.current = page;
        lastRevisionRef.current = page.rev;
        lastUpdatedRef.current = page.updatedAt;
        versionRef.current += 1;
        const replacement = page.contentEpoch !== undefined && lastEpochRef.current !== undefined && page.contentEpoch > lastEpochRef.current;
        if (replacement && !(page.data.blockdoc as {update?: string} | undefined)?.update) replacementRefetchRef.current = true;
        setIncoming({data: page.data, version: versionRef.current, replace: replacement});
        lastEpochRef.current = page.contentEpoch;
      }
    },
    [pageId, setPageHint],
  );

  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  // Commit the debounced rename and drop the pending-rename guard once the
  // server confirms it. The guard stays up while the request is in flight so a
  // stale page echo can't revert the title mid-rename (OB-278). Called by the
  // debounce timer and on blur (commit) — clearing any pending timer first so a
  // blur-then-quick-navigate can't strand the rename in an un-fired debounce.
  const commitRename = useCallback((): Promise<void> => {
    if (renameTimer.current) {
      clearTimeout(renameTimer.current);
      renameTimer.current = null;
    }
    if (renameFlight.current) return renameFlight.current;
    // Trying again can't help where the page can only be read; the document keeps the title.
    if (!hasPendingRenameRef.current || disposedRef.current || readOnly() || !mayRename()) return Promise.resolve();
    if (renameBlocked.current) {
      const delay = renameProbeAt.current - Date.now();
      if (delay > 0) {
        renameTimer.current = setTimeout(commitRename, delay);
        return Promise.resolve();
      }
      renameBlocked.current = false;
    }
    renameError.current = undefined;
    renameSentAt.current = Date.now();
    const by = lastPerson();
    const send = () => {
      sentName.current = nameRef.current;
      names.current.add(nameRef.current);
      return client.renamePage(pageId, nameRef.current);
    };
    const mayGoOn = () => !disposedRef.current && hasPendingRenameRef.current && !mustLook.current;
    const flight = (mustLook.current ? nameToSaveRef.current().then(() => mayGoOn() ? send() : null) : send())
      .then((saved) => {
        if (!saved) return;
        renameFailed.current = false;
        lastTitleUpdatedRef.current = saved.updatedAt;
        lastTitleRevisionRef.current = saved.rev;
        // Clear the guard only once the server matches our latest local name; a
        // keystroke that landed mid-flight keeps it pending for its own commit.
        if ((saved.name ?? null) === nameRef.current) {
          hasPendingRenameRef.current = false;
          if (!disposedRef.current) setPageSaveStatus(pageId, 'saved', 'title');
        }
      })
      .catch((error: unknown) => {
        renameError.current = error;
        renameFailed.current = true;
        renameBlocked.current = isPageTrashedError(error);
        mustLook.current ||= !renameBlocked.current;
        if (renameBlocked.current) renameProbeAt.current = Date.now() + TRASH_PROBE_MS;
        // Keep the unconfirmed title while trash blocks edits.
        // Surface it in the save-status pill and retry; the pending guard stays
        // up so the unconfirmed title is never clobbered by a stale echo.
        // Never re-arm after the document unmounted / switched pages — a
        // rejection landing post-cleanup would otherwise start a detached
        // 4s retry loop nothing can cancel (adversarial review, 2026-07-03).
        if (disposedRef.current) return;
        setPageSaveStatus(pageId, renameBlocked.current ? 'trashed' : 'save failed', 'title');
        if (isRefused(error)) refusedPageWrite(client, pageId, by);
        if (!renameBlocked.current && !readOnly()) renameTimer.current = setTimeout(commitRename, 4000);
      }).finally(() => {
        renameFlight.current = null;
        if (!disposedRef.current && !renameError.current && hasPendingRenameRef.current && !renameTimer.current) {
          renameTimer.current = setTimeout(commitRename, 600);
        }
      });
    renameFlight.current = flight;
    return flight;
  }, [client, pageId, mayRename, readOnly]);

  /** The name that a save of this page may carry. The server has no save without one: that would
   *  clear it. If somebody else has given another name, that stays, and the typed one is offered. */
  const nameToSaveRef = useRef<() => Promise<string | null>>(async () => null);
  nameToSaveRef.current = async () => {
    if (!mustLook.current) return nameRef.current;
    const page = await client.getPage(pageId);
    if (!page) throw new Error('The page is gone');
    const now = page.name ?? null, typed = hasPendingRenameRef.current;
    if (disposedRef.current || (typed && !mayRename())) return now; // whoever goes on with the title looks again
    if (!mustLook.current) return nameRef.current; // another save has looked meanwhile
    mustLook.current = false;
    if (typed && (names.current.has(now) || now === nameRef.current)) return nameRef.current;
    if (typed) {
      if (nameRef.current) offerCopy({of: now ?? '', title: nameRef.current, blocks: []}, titleBy.current);
      hasPendingRenameRef.current = renameFailed.current = false;
      setPageSaveStatus(pageId, 'saved', 'title');
    } else if (page.rev !== undefined && page.rev < (lastTitleRevisionRef.current ?? 0)) return nameRef.current; // it has changed since
    nameRef.current = now;
    setTitle(now ?? '');
    applyPage(page);
    return now;
  };

  useEffect(() => watchPerson(() => {
    if (!hasPendingRenameRef.current) return;
    titleBy.current ??= lastPerson(); // who signs in after typing goes on with it
    if (!renameTimer.current && !renameFlight.current) void commitRename(); // they are back
  }), [commitRename]);

  useEffect(() => registerPageSaver(pageId, {
    async flush() {
      if (disposedRef.current) return;
      const deadline = Date.now() + SAVE_FLUSH_TIMEOUT_MS;
      if (renameFlight.current && !await waitForSave(renameFlight.current, deadline)) return;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (disposedRef.current || !hasPendingRenameRef.current || Date.now() >= deadline) return;
        if (renameBlocked.current) throw new PageTrashedError();
        const work = commitRename();
        if (!renameFlight.current) return;
        if (!await waitForSave(work, deadline)) return;
        if (renameError.current) throw renameError.current;
      }
    },
    resume() {
      // Also a title that was refused, once the page can be changed again.
      if (renameBlocked.current || (hasPendingRenameRef.current && !renameTimer.current && !renameFlight.current)) void commitRename();
    },
    leave() {
      if (disposedRef.current || !hasPendingRenameRef.current || renameBlocked.current || mustLook.current || isNetworkViewOnly(client) || !mayRename()) return;
      if (renameFlight.current && sentName.current === nameRef.current) return; // It arrives without us.
      void client.renamePage(pageId, nameRef.current).catch(() => undefined);
    },
    title: true,
    isStuck: renameStuck,
    hasUnsavedEdits: () => hasPendingRenameRef.current,
    settled: () => Promise.resolve(renameFlight.current),
  }), [client, pageId, commitRename, mayRename]);

  // Seed title/icon and reset live state on every page switch.
  useEffect(() => {
    disposedRef.current = false;
    renameBlocked.current = false;
    renameError.current = undefined;
    shownRef.current = pageId;
    const meta = pagesRef.current.find((p) => p.id === pageId);
    setTitle(meta?.name ?? '');
    nameRef.current = meta?.name ?? null;
    hasPendingRenameRef.current = mustLook.current = false;
    setIncoming(undefined);
    // Seed from the nav-list meta when we have it; otherwise leave `undefined`
    // until getPage/subscribePage resolves it (don't carry the prior page's id).
    setResolvedHostedDbId(meta ? meta.hostedDatabaseId : undefined);
    lastUpdatedRef.current = meta?.updatedAt ?? '';
    lastRevisionRef.current = undefined;
    lastEpochRef.current = undefined;
    latestPageRef.current = null;
    reseedRef.current = false;
    replacementRefetchRef.current = false;
    lastTitleUpdatedRef.current = meta?.updatedAt ?? '';
    lastTitleRevisionRef.current = meta?.rev;
    return () => {
      disposedRef.current = true;
      setPageSaveStatus(pageId, null, 'title');
      if (renameTimer.current) clearTimeout(renameTimer.current);
      shownRef.current = null;
      let renamed: Promise<unknown> | null = renameFlight.current;
      // Not after a failure: somebody else can have given a newer one since, and that has to be looked at first.
      if ((renamed || renameBlocked.current || !renameFailed.current) && !mustLook.current && hasPendingRenameRef.current && !isNetworkViewOnly(client) && mayRename()) {
        names.current.add(nameRef.current);
        renamed = Promise.all([renamed, client.renamePage(pageId, nameRef.current).catch(() => undefined)]);
      }
      const left = unsaved.text?.(), stuck = !!left?.stuck || (hasPendingRenameRef.current && renameStuck());
      const title = hasPendingRenameRef.current ? {typed: nameRef.current, names: names.current} : undefined;
      // Until it was on the page again, or while another part looks after it, there is nothing more to keep.
      if (left === null || !(left?.text || title) || back.current?.whole || isArriving(pageId)) return;
      const known = latestPageRef.current, base = left?.base, at = base && snapshotRevision(base);
      const name = (nameRef.current ?? known?.name)?.trim() || t('common.untitled');
      // React can take a part away and put it back at once.
      queueMicrotask(() => {
        if (shownRef.current === pageId) return;
        keepUnsaved({
          pageId, library, name, title, text: left?.text, stuck,
          by: own ? undefined : left?.text ? left.by : titleBy.current,
          page: known && {...known, ...base && {data: base, rev: at?.revision ?? known.rev, contentEpoch: at?.epoch ?? known.contentEpoch}},
          settled: () => Promise.all([left?.settled(), renamed]),
          isStored: () => left?.isStored() ?? true,
          store: storeUnsaved, send: sendUnsaved,
        });
      });
    };
  }, [pageId]);

  const onTitleChangeRef = useRef<(next: string) => void>(() => {});
  const onLoad = useCallback(async (): Promise<PageSnapshot | null> => {
    const kept = unsavedPage(pageId, library);
    let away = false;
    const fetched = await client.getPage(pageId).catch((error: unknown) => {
      if (!kept?.page.page || isRefused(error)) throw error;
      away = true;
      return kept.page.page; // It can't be reached. This is what it had when it was left.
    });
    const latest = latestPageRef.current;
    const page = latest && (!fetched || (latest.rev !== undefined && latest.rev > (fetched.rev ?? 0))) ? latest : fetched;
    if (page) latestPageRef.current = page;
    // A slow load can resolve after the user has already started renaming; the
    // server's pre-rename name must not clobber the in-progress edit (OB-278).
    if (!hasPendingRenameRef.current) {
      nameRef.current = page?.name ?? null;
      setTitle(page?.name ?? '');
      setPageHint(pageId, page?.name ?? null);
    }
    if (kept && page && !back.current && !loadedRef.current && page.access?.edit !== false && unsavedPage(pageId, library)?.page === kept.page) {
      const {title} = kept.page;
      const whole = !title || title.typed === nameRef.current || title.names.has(nameRef.current);
      back.current = {kept, whole};
      if (title && whole && !hasPendingRenameRef.current && title.typed !== nameRef.current) {
        onTitleChangeRef.current(title.typed ?? '');
        names.current = title.names;
        mustLook.current = away;
        titleBy.current = kept.page.by ?? null;
      }
    }
    if (page) {
      lastUpdatedRef.current = page.updatedAt;
      lastRevisionRef.current = page.rev;
      lastEpochRef.current = page.contentEpoch;
      lastTitleUpdatedRef.current = page.updatedAt;
      lastTitleRevisionRef.current = page.rev;
      setResolvedHostedDbId(page.hostedDatabaseId);
      hydratePageIcons([{id: page.id, icon: page.properties[ICON_PROPERTY_ID] as string | null | undefined}]);
    }
    if (page) {
      rememberSnapshotRevision(page.data, page.rev, page.contentEpoch);
      const update = (page.data.blockdoc as {update?: string} | undefined)?.update;
      reseedRef.current = false;
      if (update && page.rev !== undefined) {
        try { decodeUpdate(Uint8Array.from(atob(update), c => c.charCodeAt(0))); }
        catch { reseedRef.current = true; }
      }
    }
    return page ? page.data : null;
  }, [client, pageId, setPageHint]);

  const onSave = useCallback(
    async (snapshot: PageSnapshot, context?: {canSave(): boolean}): Promise<void> => {
      // This token belongs to the projected document, never the event watermark.
      const expectedRev = snapshotRevision(snapshot)?.revision;
      const checkCurrent = () => {
        if (context && !context.canSave()) throw new PageRevisionConflictError(latestPageRef.current!, 'foreign-history');
      };
      checkCurrent();
      if (replacementRefetchRef.current) {
        const fetched = await client.getPage(pageId);
        checkCurrent();
        const latest = latestPageRef.current;
        const current = latest && fetched && (latest.rev ?? 0) > (fetched.rev ?? 0) ? latest : fetched;
        if (!current) throw new Error('Page disappeared before replacement recovery');
        applyPage(current);
        // A newer observation cannot lend its revision to this capture. The
        // server decides whether its original base is still compatible.
        checkCurrent();
        replacementRefetchRef.current = false;
      }
      checkCurrent();
      const name = await nameToSaveRef.current();
      checkCurrent();
      if (hasPendingRenameRef.current && name === nameRef.current) names.current.add(name); // not theirs
      const saved = await client.savePage({id: pageId, name, data: snapshot, revisionAware: true, expectedRev, ...(reseedRef.current ? {replace: true} : {})}).catch((error: unknown) => {
        if (error instanceof PageRevisionConflictError) {
          const update = (error.page.data.blockdoc as {update?:string} | undefined)?.update;
          if (update) try { decodeUpdate(Uint8Array.from(atob(update), c=>c.charCodeAt(0))); reseedRef.current = false; } catch { /* still requires repair */ }
          applyPage(error.page);
        } else mustLook.current ||= !isPageTrashedError(error);
        throw error;
      });
      reseedRef.current = false;
      rememberSnapshotRevision(snapshot, saved.rev, saved.contentEpoch);
      if (saved.rev !== undefined) {
        // A union response can contain peer edits absent from our capture. Apply
        // it before suppressing the identical event by revision.
        applyPage(saved);
      } else {
        lastUpdatedRef.current = saved.updatedAt;
      }
    },
    [client, pageId, applyPage],
  );

  const onTitleChange = useCallback(
    (next: string) => {
      if (!hasPendingRenameRef.current) names.current = new Set([nameRef.current]);
      setTitle(next);
      nameRef.current = next.trim().length > 0 ? next : null;
      hasPendingRenameRef.current = true;
      titleBy.current = lastPerson();
      setPageHint(pageId, nameRef.current);
      if (renameTimer.current) clearTimeout(renameTimer.current);
      renameTimer.current = setTimeout(commitRename, renameBlocked.current ? Math.max(0, renameProbeAt.current - Date.now()) : 600);
    },
    [pageId, setPageHint, commitRename],
  );
  onTitleChangeRef.current = onTitleChange;

  const onDiscard = useCallback((page: StoredPage | null) => {
    if (renameTimer.current) clearTimeout(renameTimer.current);
    renameTimer.current = null;
    renameError.current = undefined;
    hasPendingRenameRef.current = renameFailed.current = mustLook.current = false; // the library was just asked
    setPageSaveStatus(pageId, 'saved', 'title');
    if (!page) { closePage(pageId); return; }
    nameRef.current = page.name ?? null;
    setTitle(page.name ?? '');
    setPageHint(pageId, page.name);
  }, [pageId, setPageHint, closePage]);

  const onIconChange = useCallback(
    (emoji: string) => {
      writePageIcon(pageId, emoji);
    },
    [pageId],
  );

  const onDelete = useCallback(async () => {
    // Skip the confirm when the user has turned it off in General settings.
    if (preferences.general.confirmOnTrash) {
      const ok = await confirm({
        title: t('confirm.trashTitle'),
        description: t('confirm.trashBody'),
        confirmText: t('confirm.trashConfirm'),
        destructive: true,
      });
      if (!ok) return;
    }
    void deletePage(pageId);
  }, [pageId, deletePage, confirm, preferences.general.confirmOnTrash, t]);

  const onTitleActiveChange = useCallback(
    (active: boolean) => {
      titleActiveRef.current = active;
      // Blur commits the title (Tab, or clicking into the body / another page):
      // persist now instead of waiting out the debounce, so the rename is durable
      // the moment the field is left and a quick navigate can't drop it (OB-278).
      if (!active) commitRename();
    },
    [commitRename],
  );

  // Real-time: apply page snapshots saved by other clients. Our own echoes are
  // harmless now — applying identical content is a no-op patch and the
  // content-digest check in PageDocument stops it being re-saved — so we no
  // longer need to race-guard the echo here.
  useEffect(() => {
    return client.subscribePage(pageId, {
      onPage: (page) => applyPage(page),
      // Close any tab showing this page when it is deleted elsewhere. Top-level
      // pages are also covered by the list stream; this additionally handles
      // subpages (database rows), which never appear in the page list.
      // Not one that holds the only copy of what was typed: it says so, and leaving it asks.
      onDeleted: () => { if (!(isNetworkViewOnly(client) ? conflictedPageIds() : keptPageIds()).includes(pageId)) closePage(pageId); },
    });
  }, [client, pageId, applyPage, closePage]);

  // Whether this page hosts a database. The nav `pages` list knows this for
  // top-level pages, but not for freshly-created pages (not yet re-streamed) or
  // subpages (database rows, never listed). So prefer the list value when present
  // and fall back to the id resolved from the page record itself — keeping both
  // the `compact` editor layout and the hosted view correct from the first paint.
  const meta = pages.find((p) => p.id === pageId);
  const databaseIdHint = meta ? meta.hostedDatabaseId : resolvedHostedDbId;

  // Page-level render-crash containment (STAB-3): a page whose stored content
  // throws while rendering must not blank the whole app — the sidebar, tabs and
  // nav live outside this boundary and stay usable. On catch we quarantine the
  // page (so startup won't auto-reopen it into the same crash) and forget the
  // last-page key, then offer a one-click way Home. Keyed by pageId so navigating
  // to a healthy page mounts a fresh boundary (auto-recovers).
  return (
    <ErrorBoundary
      key={pageId}
      resetKey={pageId}
      onError={(error) => {
        console.error(`OpenBook: page "${pageId}" crashed while rendering:`, error);
        markPageCrashed(pageId);
        clearLastPage();
      }}
      fallback={() => (
        <ErrorFallback
          variant="inline"
          title={t('errorBoundary.pageTitle')}
          message={t('errorBoundary.pageMessage')}
          onHome={() => selectPage(HOME_PAGE_ID)}
        />
      )}
    >
      <BlockPageDocument
        title={title}
        icon={icon}
        incoming={incoming}
        onTitleChange={onTitleChange}
        onDiscard={onDiscard}
        onTitleActiveChange={onTitleActiveChange}
        onIconChange={onIconChange}
        onDelete={onDelete}
        onLoad={onLoad}
        onSave={onSave}
        unsaved={unsaved}
        pageId={pageId}
        hasDatabase={!!databaseIdHint}
        footer={<DatabaseView pageId={pageId} databaseIdHint={databaseIdHint} />}
      />
    </ErrorBoundary>
  );
};

export default ConnectedPageDocument;
