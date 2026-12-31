import {isNetworkViewOnly, onNetworkView, PageRevisionConflictError} from '@book.dev/sdk';
import {buildsOnOtherHistory, convertLegacyPage, hasOwnConversion, openLegacyPage} from '@/blockeditor/legacyPage';
import {seedJsonPage, sharesHistory, hasForeignRoot, copySnapshotRevision, snapshotRevision, documentSnapshotBase} from '@/blockeditor/jsonSeed';
import {isPageTrashedError} from '@book.dev/sdk';
import {IdentityRepairPermission} from '@/blockeditor/identityRepairHost';
import {SharedGutter} from '@/blockeditor/SharedGutter';
import React, {useCallback, useContext, useEffect, useLayoutEffect, useRef, useState} from 'react';
import * as Y from 'yjs';
import type {PageSnapshot} from '@book.dev/sdk';
import {ICON_PROPERTY_ID, gatherLedgerExportSection} from '@book.dev/sdk';
import {BlockEditor, type BlockEditorHandle, type LocalSelection} from '@/blockeditor/BlockEditor';
import {
  decodeSnapshot,
  encodeSnapshot,
  type BlockDocSnapshot,
} from '@/blockeditor/model';
import {projectSnapshotForExport} from '@/blockeditor/exportBlocks';
import {projectBlockPageSnapshot} from '@/blockeditor/saveProjection';
import {resolveDbChartSeries} from '@/blockeditor/kit/chartData';
import {computeExportCells, prepareSave} from '@/blockeditor/kit/scope';
import {calculationWarning, markMissingCalculations} from '@/export/calculationMarkers';
import {buildDocumentModel} from '@/export/documentModel';
import {toMarkdown} from '@/export/toMarkdown';
import {resolveExportAssets} from '@/export/exportAssets';
import {downloadBlob} from '@/lib/download';
import {useData} from '@/data';
import {refusedPageWrite, usePageAccess} from '@/lib/useCanWrite';
import {ReadOnlyHere} from '@/lib/readOnlyHere';
import {isRefused} from '@/components/settings/adminGate';
import {isAway, lastPerson, useLastPerson} from '@/lib/person';
import {connectBroadcast} from '@/blockeditor/provider';
import {connectPageRelay} from '@/blockeditor/relay';
import {connectPageSaver, SaveRetryLimitError, type SaverConnection} from '@/blockeditor/saver';
import {connectPageAwareness, blockSelection} from '@/blockeditor/awareness';
import {registerOpenAwareness, openAwareness, subscribeOpenAwareness} from '@/lib/openAwareness';
import {PresenceAvatars} from '@/components/presence/PresenceAvatars';
import {RemoteCursors} from '@/components/presence/RemoteCursors';
import {registerReactiveBlocks} from '@/blockeditor/reactiveBlocks';
import {registerArtifactKit} from '@/blockeditor/kit';
import {registerDatabaseBlock} from '@/components/database/InlineDatabaseBlock';
import {registerDatabaseFormBlock} from '@/components/database/DatabaseFormBlock';
import {FormOriginContext, formOriginUrl, registerFormBlock} from '@/blockeditor/FormBlockView';
import {PageContextMenu} from '@/components/PageContextMenu';
import {ExportBooksDialog, type ExportBooksChoice} from '@/components/ExportBooksDialog';
import {loadChoiceControls} from '@/components/ui/choice-controls';
import {OlderTextNotice} from '@/components/OlderTextNotice';
import {PageProperties} from '@/components/PageProperties';
import {PageHeaderControls} from '@/components/PageHeaderControls';
import {PageCoverBanner} from '@/components/PageCover';
import {usePageThemeStyle, usePageHasBackground} from '@/components/appearance/PageCustomiseBody';
import {usePageFullWidth} from '@/lib/pageFullWidth';
import {pageFontStyle, usePageFonts} from '@/lib/pageFont';
import {pageHasUnsavedEdits, resumePageSaves, setPageSaveStatus, registerPageSaver, subscribePageSaveStatus} from '@/lib/pageSaveStatus';
import {showToast} from '@/components/ui/toast';
import {pageHasPluginManifest} from '@/plugins';
import {registerPageDocActions, type ExportKind, type PageDocActions} from '@/lib/pageDocActions';
import {holdDoc, registerOpenDoc} from '@/lib/openDocs';
import {isOwnLibrary} from '@/lib/networkAudience';
import {usePlatformCapabilities} from '@/providers/PlatformCapabilitiesProvider';
import HeldPageCover from '@/components/HeldPageCover';
import {useCover} from './useCover';
import {registerBlockEditorDoc} from '@/lib/aiBridge';
import {discardRecordings, hasRecording} from '@/blockeditor/meetingSessions';
import {SuggestHost} from '@/components/review/SuggestHost';
import {BlockReviewMarkers} from '@/components/review/BlockReviewMarkers';
import {useConfirm, useNavigation, usePreferences, useTheme, useTranslation} from '@/providers';
import {downloadText, safeFilename} from '@/lib/download';
import {ArrivingPage} from './arrivingPage';
import {PageFrame, pageColumnClass} from './PageFrame';
import {cn} from '@/lib/utils';
import {PageHeader, type PageDocumentProps, type PageTitleHandle} from './pageChrome';

/**
 * The CRDT block editor mounted as a page document. Speaks the same contract
 * as the EditorJS-based {@link PageDocument} (onLoad/onSave/incoming/footer),
 * so {@link ConnectedPageDocument} can swap between them per page:
 *
 *  - load: `data.blockdoc` decodes into a Y.Doc; a legacy EditorJS document
 *    migrates deterministically (seed replica keyed off the page id, so two
 *    clients migrating concurrently converge instead of duplicating).
 *  - save: local edits debounce into a full snapshot — the CRDT update plus
 *    its JSON projection — stamped `editor: 'blocks'`.
 *  - collaboration: server pushes (`incoming`) merge via Y.applyUpdate, which
 *    is idempotent and order-tolerant; same-browser tabs additionally sync
 *    instantly over the BroadcastChannel provider.
 */
registerReactiveBlocks(); // built-in reactive plugins (slider + formula)
registerArtifactKit(); // interactive artifact blocks (inputs, charts, cards)
registerDatabaseBlock(); // inline database-view embeds ("Link to database")
registerDatabaseFormBlock(); // reference-only database form embeds (F-3)
registerFormBlock(); // provider-aware form shell (database summary + frozen preview)

/**
 * Honour a pending `blockAnchor` (a search pick, a copied block link, or
 * `?block=`): once this document is the primary page and its blocks have
 * rendered, scroll the target block into view and flash it, then consume the
 * anchor. Mirrors the DatabaseView row/group anchor (rAF-retry for async layout,
 * CSS.escape for the selector, single-fire), scoped to this editor's wrapper so
 * a split view resolves to the right copy.
 */
function useBlockAnchor(
  pageId: string | undefined,
  containerRef: React.RefObject<HTMLElement | null>,
  notReady: boolean,
): void {
  const {blockAnchor, clearBlockAnchor, primaryPageId} = useNavigation();
  useEffect(() => {
    if (notReady || !blockAnchor || !pageId || pageId !== primaryPageId) return;
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(blockAnchor)
        : blockAnchor.replace(/["\\]/g, '\\$&');
    const selector = `[data-block-row="${escaped}"]`;
    let tries = 0;
    let raf = 0;
    let timer = 0;
    const attempt = (): void => {
      const root: ParentNode = containerRef.current ?? document;
      let el: Element | null;
      try {
        el = root.querySelector(selector);
      } catch {
        clearBlockAnchor();
        return;
      }
      if (el) {
        const reduce =
          typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        el.scrollIntoView({behavior: reduce ? 'auto' : 'smooth', block: 'center'});
        el.classList.add('ob-anchor-flash');
        timer = window.setTimeout(() => el!.classList.remove('ob-anchor-flash'), 1800);
        clearBlockAnchor();
        return;
      }
      // Give an async-loading document a few frames to render its blocks before
      // giving up; then clear so a missing target doesn't re-fire forever.
      if (++tries > 20) {
        clearBlockAnchor();
        return;
      }
      raf = requestAnimationFrame(attempt);
    };
    raf = requestAnimationFrame(attempt);
    return () => {
      cancelAnimationFrame(raf);
      if (timer) clearTimeout(timer);
    };
  }, [blockAnchor, clearBlockAnchor, primaryPageId, pageId, notReady, containerRef]);
}

const NOT_NOW = 'Writing is not possible at the moment';

const BlockPageDocument: React.FC<PageDocumentProps> = ({
  onSave,
  onLoad,
  title = '',
  onTitleChange,
  onDiscard,
  icon = '📄',
  onIconChange,
  onDelete,
  incoming,
  onTitleActiveChange,
  footer,
  pageId,
  hasDatabase = false,
  unsaved,
}) => {
  const {t} = useTranslation();
  const {preferences} = usePreferences();
  const {appearance} = useTheme();
  const client = useData();
  const confirm = useConfirm();
  // Somebody who can't change this page reads it locked: no edit chrome, interactive
  // widgets still live (OB-205). The server says so, for this page: see usePageAccess.
  const {access, confirmed: repairWritable} = usePageAccess(pageId);
  // Text stays with the person who typed it: until they are back, nobody else can save it.
  const person = useLastPerson();
  const [typedBy, setTypedBy] = useState<string | null | undefined>(undefined);
  const heldFor = typeof typedBy === 'string' && typedBy !== person ? typedBy : undefined;
  const held = heldFor !== undefined;
  const canWrite = access === 'yes' && !held;
  const covered = useCover(pageId, heldFor, () => onDiscard?.(null));
  const [doc, setDoc] = useState<Y.Doc | null>(null);
  // Someone else may convert an old page differently, until one conversion is stored. This
  // one stays out of live editing for so long: no edits and no saving duty are shared.
  // Nor is what somebody typed who isn't here any more.
  const [unstored, setUnstored] = useState<Y.Doc | null>(null);
  const shared = doc !== unstored && !held;
  // Tabs share what isn't saved yet, so only with the same person. In the library kept on
  // this device it doesn't matter who is signed in.
  const own = isOwnLibrary(client, !!usePlatformCapabilities().serverControls);
  const channel = own || person === null ? `page:${pageId}` : `page:${pageId}:${person}`;
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'save failed' | 'trashed' | 'conflict'>('idle');
  const writePermission = useRef(canWrite); writePermission.current = canWrite;
  const confirmedWritePermission = useRef(repairWritable); confirmedWritePermission.current = repairWritable;
  // Reached over the network, a library can turn view only while someone is typing. What
  // isn't saved by then stays on the page, says so, and can be exported.
  const [stranded, setStranded] = useState(false);
  const strandedRef = useRef(false);
  useEffect(() => {
    const keep = (): void => {
      if (!pageId || !isNetworkViewOnly(client) || !pageHasUnsavedEdits(pageId)) return;
      strandedRef.current = true;
      setStranded(true);
    };
    keep();
    return onNetworkView(keep);
  }, [client, pageId]);
  // Whose text it is that wasn't saved when writing ended. Undefined if there is none.
  const writer = useRef<string | null | undefined>(undefined);
  const returned = useRef(false);
  useLayoutEffect(() => { // while the saver still knows
    if (canWrite) {
      writer.current = person;
      if (typedBy !== undefined) returned.current = true;
      setTypedBy(undefined);
      if (!isNetworkViewOnly(client)) setStranded(strandedRef.current = false);
      return;
    }
    const by = writer.current;
    writer.current = undefined;
    // A recording that isn't finished counts too: its text is still to come.
    if (by !== undefined && pageId && (pageHasUnsavedEdits(pageId) || hasRecording(pageId, by))) {
      textUnsaved.current = saverRef.current?.hasUnsavedEdits?.() ?? false;
      setTypedBy(by ?? person);
    }
    // Who signs in after typing goes on with it.
    else setTypedBy((before) => before === null ? person : before);
  }, [canWrite, person, client, pageId]);
  useEffect(() => { if (canWrite && pageId) resumePageSaves(pageId); }, [canWrite, pageId]);
  /** Ends it once nothing is unsaved any more: a save can still succeed after its person left. */
  const textUnsaved = useRef(false);
  const release = useCallback(() => {
    if (!textUnsaved.current && !(pageId && (pageHasUnsavedEdits(pageId) || hasRecording(pageId, typedBy)))) setTypedBy(undefined);
  }, [pageId, typedBy]);
  useEffect(() => typedBy === undefined ? undefined : subscribePageSaveStatus(release), [typedBy, release]);
  // The saver doesn't look while its person is away, so what a recording adds is noted here.
  useEffect(() => {
    if (!doc || typedBy === undefined || canWrite) return;
    const note = (_update: Uint8Array, origin: unknown) => { if (origin === 'local') textUnsaved.current = true; };
    doc.on('update', note);
    return () => doc.off('update', note);
  }, [doc, typedBy, canWrite]);
  const onlyCopy = useRef(false);
  onlyCopy.current = typedBy !== undefined && !canWrite;
  const unsavable = stranded || (typedBy !== undefined && access === 'no');
  const pendingReplacement = useRef<PageSnapshot | null>(null);
  const lastSnapshot = useRef<PageSnapshot | null>(null);
  const documentBase = useRef<PageSnapshot | null>(null);
  const saveSeqRef = useRef(0);
  const canonicalSeqRef = useRef(0);
  const saverRef = useRef<SaverConnection | null>(null);
  const loadedStates = useRef(new WeakMap<Y.Doc, Y.Snapshot>());
  const retiredDocs = useRef(new WeakSet<Y.Doc>());
  const loadedBinary = useRef<Uint8Array | null | undefined>(undefined);
  // The editor's positioned wrapper — inline review indicators portal into it.
  const editorWrapRef = useRef<HTMLDivElement | null>(null);
  // The title and the editor form one continuous caret surface: each holds an
  // imperative handle so Enter/↓ in the title jumps into the first block, and
  // ↑/Backspace at the editor's top jumps back to the end of the title.
  const titleRef = useRef<PageTitleHandle>(null);
  const editorRef = useRef<BlockEditorHandle>(null);
  // The live awareness connection (Collab T5), so the editor's local-caret
  // callback can publish this user's selection for peers to render.
  const awarenessRef = useRef<ReturnType<typeof connectPageAwareness> | null>(null);
  // Stable identities — both refs never change, but a fresh arrow each render
  // would. onLeaveToTitle is a dep of BlockEditor's `ui` useMemo, so an unstable
  // one rebuilds that surface on every render (e.g. each save-status tick).
  const leaveToTitle = useCallback(() => titleRef.current?.focusEnd(), []);
  // Until the text is there, the cursor is nowhere: the page visibly takes nothing yet.
  const toText = useRef(false);
  const leaveToEditor = useCallback(() => {
    if (editorRef.current) return editorRef.current.focusStart();
    toText.current = true;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }, []);
  // The keyboard's undo needs the caret in the editor. On touch it would open the keyboard.
  const focusShownText = (): void => { if (!window.matchMedia?.('(pointer: coarse)').matches) leaveToEditor(); };

  // Scroll/flash a block when navigated here with a pending block anchor (a
  // search pick or a copied block link). Waits for the doc to decode + render.
  useBlockAnchor(pageId, editorWrapRef, !doc);

  const loading = useRef(unsaved); loading.current = unsaved;
  const installDoc = useCallback((next: Y.Doc) => {
    // Record the pristine seed before a child or relay can mutate the document.
    loadedStates.current.set(next, Y.snapshot(next));
    loading.current?.bringBack(next);
    setDoc(next);
    setUnstored(loadedBinary.current === undefined && hasOwnConversion(next) ? next : null);
  }, []);

  // This is a new page, and somebody writes in its stand-in already.
  const arriving = useContext(ArrivingPage);
  const arrivingRef = useRef(arriving); arrivingRef.current = arriving;

  // ── Load (or migrate) ──────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const snap = await onLoad?.();
      if (cancelled) return;
      lastSnapshot.current = snap ?? null;
      documentBase.current = snap ? documentSnapshotBase(snap) : null;
      const update = (snap?.blockdoc as BlockDocSnapshot | undefined)?.update;
      // Deterministic legacy/new-page seeds need no open-only PUT. Random JSON
      // fallback bases do need a binary seed, including corrupt/empty updates.
      loadedBinary.current = snap?.blockdoc ? null : undefined;
      if (update) {
        try {
          const bytes = Uint8Array.from(atob(update), char => char.charCodeAt(0));
          Y.decodeUpdate(bytes);
          loadedBinary.current = bytes;
        } catch { /* decodeSnapshot below preserves the JSON fallback */ }
      }
      if (snap?.blockdoc) {
        if (loadedBinary.current === null) {
          try {
            const seeded = await seedJsonPage(pageId ?? 'page', snap);
            if (cancelled) { seeded.destroy(); return; }
            installDoc(seeded);
          } catch { installDoc(decodeSnapshot(snap.blockdoc as BlockDocSnapshot)); }
        } else installDoc(decodeSnapshot(snap.blockdoc as BlockDocSnapshot));
        return;
      }
      const converted = await openLegacyPage(pageId ?? 'page', snap, (id) => client.getPage(id));
      if (cancelled) { converted.destroy(); return; }
      installDoc(converted);
    })().catch((error: unknown) => {
      if (!arrivingRef.current) throw error;
      if (!cancelled) arrivingRef.current.fail(error);
    });
    return () => {
      cancelled = true;
    };
  }, [pageId]);  

  const acceptCanonical = useCallback((snapshot: PageSnapshot, force = false, discardLocal = false): boolean => {
    if (!doc) return false;
    const baseEpoch = documentBase.current ? snapshotRevision(documentBase.current)?.epoch : undefined;
    const incomingEpoch = snapshotRevision(snapshot)?.epoch;
    force ||= baseEpoch !== undefined && incomingEpoch !== undefined && incomingEpoch > baseEpoch;
    const blockdoc = snapshot.blockdoc as BlockDocSnapshot | undefined;
    if (!blockdoc?.update && !force) return false; // legacy server
    const bytes = blockdoc?.update ? Uint8Array.from(atob(blockdoc.update), c => c.charCodeAt(0)) : undefined;
    if (bytes) Y.decodeUpdate(bytes);
    const ownSeedRepair = loadedBinary.current === null && bytes && sharesHistory(doc, bytes);
    if ((force && (!ownSeedRepair || heldFor !== undefined)) || (bytes && !sharesHistory(doc, bytes))) {
      if ((strandedRef.current || onlyCopy.current) && !discardLocal) return false; // the only copy of what was typed
      // Decide against the pre-replacement baseline. A saved writer may
      // silently adopt; a covering replacement may also resolve dirty state.
      const pendingBefore = saverRef.current?.hasUnsavedChanges?.() ?? true;
      // A replacement without binary has no coverage of this history either.
      // Record it for in-flight response ordering before suspending the old doc.
      saverRef.current?.observeServerSnapshot(bytes ?? new Uint8Array([0, 0]));
      saveSeqRef.current++;
      canonicalSeqRef.current++;
      const loaded = loadedStates.current.get(doc);
      const unchanged = !!loaded && Y.equalSnapshots(loaded, Y.snapshot(doc));
      const unsaved = writePermission.current && !unchanged && pendingBefore && (saverRef.current?.hasUnsavedChanges?.() ?? true);
      const error = new PageRevisionConflictError({id: pageId ?? '', data: snapshot} as import('@book.dev/sdk').StoredPage, 'foreign-history');
      saverRef.current?.suspendConflict(error); // old history must not flush during cleanup
      if (unsaved && !discardLocal) { pendingReplacement.current = snapshot; setStatus(confirmedWritePermission.current ? 'conflict' : 'saving'); return false; }
      pendingReplacement.current = null;
      textUnsaved.current = false;
      release();
      retiredDocs.current.add(doc);
      saveSeqRef.current++;
      lastSnapshot.current = snapshot;
      documentBase.current = documentSnapshotBase(snapshot);
      loadedBinary.current = bytes;
      if (blockdoc) installDoc(decodeSnapshot(blockdoc));
      else {
        installDoc(convertLegacyPage(pageId ?? 'page', snapshot));
      }
      setStatus('saved');
      return true;
    }
    if (!bytes) return false;
    Y.applyUpdate(doc, bytes, 'server');
    loadedBinary.current = bytes; // the seed-repair exception ends at confirmation
    setUnstored(null);
    documentBase.current = documentSnapshotBase(snapshot);
    saverRef.current?.observeServerSnapshot(bytes);
    if (!saverRef.current?.hasUnsavedChanges?.()) pendingReplacement.current = null;
    return true;
  }, [doc, pageId, canWrite, heldFor, release]);

  useEffect(() => {
    if (access === 'waiting' || onlyCopy.current) return;
    if (!canWrite) {
      if (pendingReplacement.current && !strandedRef.current) acceptCanonical(pendingReplacement.current, true, true);
      setStatus('saved');
    } else if (repairWritable && pendingReplacement.current) setStatus('conflict');
  }, [access, canWrite, repairWritable, acceptCanonical, heldFor]);

  // ── Save local edits ──────────────────────────────────────────────────────
  // Project the live doc into the durable snapshot and persist it (the single
  // checkpoint behind the live relay). Resolves on a save (or a no-op skip), REJECTS
  // on failure — the saver controller relies on that to keep this client "unconfirmed"
  // and retry. Called by {@link connectPageSaver}, never directly on every keystroke,
  // so the timing/election lives in one place.
  const performSave = useCallback(async (repair = false, onCaptured?: (snapshot: Uint8Array) => void, attempt = 0): Promise<void> => {
    if (!doc || !onSave) return;
    const canonicalSeq = canonicalSeqRef.current;
    const capturedBase = documentBase.current;
    const prev = lastSnapshot.current;
    const base = prev ?? {editorjs: {blocks: []}, values: [], names: []};
    // Re-project the reactive context on every save: `values`/`names` are what the page
    // EXPORTS (a parent database's expr columns read them via projectExports), so they
    // must track the live document, and a named live-code output must publish its
    // computed value too — the projection only carries its runtime expression.
    const snapshot = await projectBlockPageSnapshot(doc, base);
    if (canonicalSeq !== canonicalSeqRef.current || retiredDocs.current.has(doc)) return;
    // Not saved, so the saver has to know: it saves this once writing is possible again.
    if (!writePermission.current) throw new Error(NOT_NOW);
    copySnapshotRevision(capturedBase, snapshot);
    const update = (snapshot.blockdoc as BlockDocSnapshot).update;
    if (update && onCaptured) {
      onCaptured(Uint8Array.from(atob(update), char => char.charCodeAt(0)));
    }
    // Skip a no-op save: a Y.Doc change that nets to no difference in what the page
    // persists (an undo/redo round-trip, an edit to an unprojected prop, or a recompute
    // yielding identical values) shouldn't write — re-saving identical content only
    // churns a dead row version, and PGlite has no autovacuum to reclaim it (OB-164).
    // Same projection order each time, so a JSON compare is exact.
    if (!repair && prev && JSON.stringify(snapshot) === JSON.stringify(prev)) {
      setStatus('saved');
      return;
    }
    setStatus('saving');
    const by = lastPerson();
    try {
      const seq = ++saveSeqRef.current;
      await onSave(snapshot, {canSave: () => canonicalSeq === canonicalSeqRef.current && !retiredDocs.current.has(doc) && writePermission.current});
      if (retiredDocs.current.has(doc)) return;
      setUnstored(current => current === doc ? null : current);
      const captureStillCurrent = () => {
        if (!update) return false;
        const sent = new Y.Doc();
        try { Y.applyUpdate(sent, Uint8Array.from(atob(update), c => c.charCodeAt(0))); return Y.equalSnapshots(Y.snapshot(sent), Y.snapshot(doc)); }
        finally { sent.destroy(); }
      };
      const complete = captureStillCurrent();
      if (complete && textUnsaved.current) {
        textUnsaved.current = false;
        release();
      }
      if (pendingReplacement.current && complete) {
        // A response confirms the exact outstanding local state was committed.
        // If it predates a replacement, there is no unsaved typing to strand.
        acceptCanonical(pendingReplacement.current, true, true);
        return;
      }
      if (canonicalSeq === canonicalSeqRef.current) {
        const confirmed = snapshotRevision(snapshot);
        const current = documentBase.current && snapshotRevision(documentBase.current);
        if (confirmed && (confirmed.revision ?? 0) >= (current?.revision ?? 0)) documentBase.current = documentSnapshotBase(snapshot);
      }
      // Safe only because ConnectedPageDocument.tsx:240 keys the ErrorBoundary by pageId;
      // in-place page switching must also guard this assignment by pageId.
      if (seq === saveSeqRef.current) { lastSnapshot.current = snapshot; setStatus('saved'); }
    } catch (e) {
      if (e instanceof PageRevisionConflictError) {
        if (retiredDocs.current.has(doc)) return;
        if (!writePermission.current) throw new Error(NOT_NOW);
        const baseEpoch = capturedBase ? snapshotRevision(capturedBase)?.epoch : undefined;
        const replaced = e.page.contentEpoch !== undefined && baseEpoch !== undefined && e.page.contentEpoch > baseEpoch;
        if (e.reason === 'stale-base' && !replaced) {
          if (e.page.data.blockdoc) {
            const update = (e.page.data.blockdoc as BlockDocSnapshot).update;
            let readable = true;
            if (update) try { Y.decodeUpdate(Uint8Array.from(atob(update), c=>c.charCodeAt(0))); } catch { readable = false; }
            if (readable) acceptCanonical(e.page.data);
            // Preserve the reseed and typing when the server still has corrupt
            // bytes, but use the response's current base on the bounded retry.
            else documentBase.current = documentSnapshotBase(e.page.data);
          }
          else documentBase.current = documentSnapshotBase(e.page.data); // metadata-only, same lineage
          if (attempt < 2) return performSave(repair, onCaptured, attempt + 1);
          throw new SaveRetryLimitError('Page revision changed during three save attempts');
        } else if (!acceptCanonical(e.page.data, replaced) && confirmedWritePermission.current) setStatus('conflict');
      } else {
        setStatus(isPageTrashedError(e) ? 'trashed' : 'save failed');
        if (pageId && isRefused(e)) refusedPageWrite(client, pageId, by);
      }
      throw e;
    }
  }, [doc, onSave, acceptCanonical, release, client, pageId]);
  const lastSaver = useRef<SaverConnection | null>(null); // also after it was left
  // The controller calls the latest projection without re-subscribing every render.
  const performSaveRef = useRef(performSave);
  performSaveRef.current = performSave;

  // Track the live awareness INSTANCE for this page (registered by the awareness effect
  // below). Only re-renders when it (un)registers — not on every cursor move — so the
  // saver controller re-binds to the real presence once it's up, and runs solo before.
  const [awarenessInstance, setAwarenessInstance] = useState(() => openAwareness(pageId));
  useEffect(() => {
    const sync = (): void => setAwarenessInstance(openAwareness(pageId));
    sync();
    return subscribeOpenAwareness(sync);
  }, [pageId]);

  // ── Single-saver election (Collab T3) ──────────────────────────────────────
  // With N concurrent editors the relay converges every doc live, but each one still
  // debounce-saves the WHOLE snapshot on its own edits → N overlapping whole-snapshot
  // writes per burst (OB-164/OB-242 write-amp) where ONE save persists the same
  // converged doc for everyone. connectPageSaver elects a single saver per page (the
  // lowest-clientID present writer, surfaced through awareness): only it runs the
  // debounced save, persisting the converged doc whoever authored the change; the rest
  // skip it (their edits relay into the saver's doc + are persisted there). Handover on
  // saver-leave (next writer dirty-on-election saves), the last writer standing / an
  // offline client (no awareness) always saves, and a degraded-relay backstop keeps a
  // non-saver saving its own edits when the saver can't confirm them — never a lost
  // edit. See blockeditor/saver.ts.
  //
  // Bind viewers too, publishing canWrite:false. Keep ordinary optimistic edits,
  // but hold pre-bind layout changes until write permission is confirmed.
  useEffect(() => {
    if (!doc || !onSave) return;
    const conn = connectPageSaver(doc, shared ? awarenessInstance ?? null : null, {
      canWrite,
      initialEditsWritable: confirmedWritePermission.current,
      initialSnapshot: loadedBinary.current,
      loadedSnapshot: loadedStates.current.get(doc),
      save: (options) => performSaveRef.current(options?.repair, options?.onCaptured),
      sendMissing: pageId && client.applyPageUpdate ? (update) => {
        void client.applyPageUpdate!(pageId, update, doc.clientID, true).catch(() => undefined);
      } : undefined,
      onPending: () => setStatus('saving'),
      onFailed: () => setStatus('save failed'),
      onPersisted: () => setStatus('saved'),
      onTrashed: () => setStatus('trashed'),
      onConflict: () => { if (confirmedWritePermission.current && !retiredDocs.current.has(doc)) setStatus('conflict'); },
    });
    saverRef.current = lastSaver.current = conn;
    if (canWrite) unsaved?.saves();
    const unregister = pageId ? registerPageSaver(pageId, conn) : () => {};
    return () => {
      unregister();
      saverRef.current = null;
      conn.disconnect();
    };
  }, [doc, onSave, canWrite, shared, awarenessInstance, pageId, client, unsaved]);

  // Have what the first save needs before it is needed: the server may be away by then.
  useEffect(() => {
    if (!doc || !onSave || !canWrite) return;
    const timer = setTimeout(() => void prepareSave(doc).catch(() => undefined), 1000);
    return () => clearTimeout(timer);
  }, [doc, onSave, canWrite]);

  // Permission resolution releases only held startup work, without tearing down
  // an ordinary typing debounce or flushing a pristine JSON seed.
  useEffect(() => {
    if (repairWritable) saverRef.current?.releaseInitialEdits?.();
  }, [repairWritable, doc]);

  // ── Live collaboration ────────────────────────────────────────────────────
  // Server-pushed snapshots merge into the live doc (CRDT union, no clobber).
  const incomingVersion = useRef(0);
  useEffect(() => {
    if (!doc || !incoming || incoming.version === incomingVersion.current) return;
    incomingVersion.current = incoming.version;
    try { acceptCanonical(incoming.data, incoming.replace); }
    catch { /* malformed remote update — preserve local state */ }
  }, [doc, incoming, acceptCanonical]);

  // Never integrate a second JSON seed from a peer. Consult the durable page;
  // it chooses the history, and the adoption path retains unsaved local typing.
  const checkingHistory = useRef(new WeakSet<Y.Doc>());
  const currentDoc = useRef(doc); currentDoc.current = doc;
  const acceptRemote = useCallback((update: Uint8Array): boolean => {
    if (!doc || !pageId || !(hasForeignRoot(doc, update) || (hasOwnConversion(doc) && buildsOnOtherHistory(doc, update)))) return true;
    if (!checkingHistory.current.has(doc)) {
      checkingHistory.current.add(doc);
      void (onLoad ? onLoad() : client.getPage(pageId).then(page => page?.data ?? null)).then(snapshot => {
        if (snapshot && currentDoc.current === doc) acceptCanonical(snapshot);
      }).catch(() => undefined).finally(() => checkingHistory.current.delete(doc));
    }
    return false;
  }, [doc, pageId, client, onLoad, acceptCanonical]);

  // Same-browser tabs sync instantly (and presence rides along).
  useEffect(() => {
    if (!doc || !pageId || !shared) return;
    const conn = connectBroadcast(doc, channel, 'Guest', acceptRemote);
    return () => conn.disconnect();
  }, [doc, pageId, channel, shared, acceptRemote]);

  // Cross-device live collaboration (Collab T2): incremental Yjs updates over the
  // existing SSE-down / POST-up transport — a late-joiner sync handshake on connect,
  // then live convergence between the 600ms snapshot saves (not on them). Augments
  // the same-browser BroadcastChannel above; the snapshot save stays the durable
  // checkpoint and the backstop when the transport degrades. See blockeditor/relay.ts.
  useEffect(() => {
    if (!doc || !pageId || !shared) return;
    const conn = connectPageRelay(doc, pageId, client, acceptRemote);
    return () => conn.disconnect();
  }, [doc, pageId, client, shared, acceptRemote]);

  // What was written in the stand-in moves here once it can be saved, so after the saver is there.
  const arrival = useRef({title, onTitleChange, onTitleActiveChange, onIconChange}); arrival.current = {title, onTitleChange, onTitleActiveChange, onIconChange};
  useEffect(() => {
    if (!doc || !canWrite) return undefined;
    if (arriving) return arriving.arrive({doc, page: arrival, titleRef, editorRef});
    if (toText.current && document.activeElement === document.body) editorRef.current?.focusStart();
    toText.current = false;
    return undefined;
  }, [doc, canWrite, arriving]);

  // Live presence/awareness (Collab T4): publish this user's identity + selection
  // and receive peers' over the read-gated awareness channel (so viewers appear
  // present too), then register the awareness instance so the remote-cursor layer
  // (Collab T5) can read peers + selections. Ephemeral — torn down (no ghost cursor)
  // on unmount.
  //
  // The colour/key SEED is the server-resolved principal SUBJECT (`instance.you`),
  // NOT the display name — so this client's own cursor + its same-browser tabs render
  // the EXACT colour/id the server stamps onto us for every network peer (the server
  // derives both from `principalId(principal)`). The display name stays the profile
  // label; the server re-stamps identity for everyone else, so it can't be spoofed.
  const presenceName = (preferences.profile.displayName || preferences.profile.name || 'You').trim() || 'You';
  useEffect(() => {
    if (!doc || !pageId || held) return;
    let conn: ReturnType<typeof connectPageAwareness> | null = null;
    let unregister: (() => void) | null = null;
    let cancelled = false;
    void (async () => {
      // Resolve who the server says we are (subject + name) so the self-seed matches
      // the server's awareness stamp exactly; fall back to the profile label offline.
      const you = await client.getInstanceInfo().then((i) => i.you).catch(() => null);
      if (cancelled || !doc || !pageId) return;
      const seed = you?.subject || presenceName;
      const name = (you?.name || presenceName).trim() || presenceName;
      conn = connectPageAwareness(doc, pageId, client, {name, id: seed});
      awarenessRef.current = conn;
      unregister = registerOpenAwareness(pageId, conn.awareness);
    })();
    return () => {
      cancelled = true;
      unregister?.();
      conn?.disconnect();
      if (awarenessRef.current === conn) awarenessRef.current = null;
    };
  }, [doc, pageId, client, presenceName, held]);

  // The editor's local caret → presence: publish this user's selection (built as
  // Y.RelativePositions so it survives concurrent edits) so peers render it as a
  // remote cursor; null clears it on blur. Throttling lives in the editor.
  const handleLocalSelection = useCallback(
    (sel: LocalSelection | null): void => {
      const conn = awarenessRef.current;
      if (!conn || !doc) return;
      conn.setSelection(sel ? blockSelection(doc, sel.blockId, sel.anchor, sel.head) : null);
    },
    [doc],
  );

  // A page whose code blocks include one named openbook.json is an authorable
  // plugin — surface "Export as plugin" in the menu, live as the user types.
  const [isPlugin, setIsPlugin] = useState(false);
  useEffect(() => {
    if (!doc) return;
    const check = (): void => setIsPlugin(pageHasPluginManifest(doc));
    check();
    doc.on('update', check);
    return () => doc.off('update', check);
  }, [doc]);

  // LX-2: the "Include your books" step of an interactive-HTML export. Shown
  // only when the export set contains ledger blocks; resolves to the exporter's
  // choice (or null on cancel). Promise-based like ConfirmProvider so the
  // export flow simply awaits it.
  const [booksDialog, setBooksDialog] = useState<{canInclude: boolean; defaultOn: boolean} | null>(null);
  const booksResolverRef = useRef<((choice: ExportBooksChoice) => void) | null>(null);
  const askExportBooks = useCallback((canInclude: boolean, defaultOn: boolean): Promise<ExportBooksChoice> => {
    booksResolverRef.current?.(null); // a fresh request supersedes a stale one
    return new Promise<ExportBooksChoice>((resolve) => {
      booksResolverRef.current = resolve;
      setBooksDialog({canInclude, defaultOn});
    });
  }, []);
  const settleExportBooks = useCallback((choice: ExportBooksChoice) => {
    booksResolverRef.current?.(choice);
    booksResolverRef.current = null;
    setBooksDialog(null);
  }, []);
  useEffect(() => { if (covered) settleExportBooks(null); }, [covered, settleExportBooks]);

  // ── Export ────────────────────────────────────────────────────────────────
  // The block document projects into the EditorJS shape, then rides the same
  // pipeline as classic pages — markdown, paged/continuous PDF, and the
  // interactive HTML site (live sliders/formulas, navigable subtree). A page
  // authored as a plugin additionally exports the install-ready zip itself.
  const handleExport = async (kind: ExportKind): Promise<void> => {
    if (!doc || covered) return;
    if (kind === 'plugin') {
      try {
        const {pageToPluginZip} = await import('@/plugins');
        const {filename, bytes} = pageToPluginZip(doc);
        downloadBlob(filename, new Blob([bytes as BlobPart], {type: 'application/zip'}));
      } catch (e) {
        void confirm({
          title: t('page.exportPluginFailed'),
          description: e instanceof Error ? e.message : String(e),
          confirmText: t('page.exportPluginFailedOk'),
          hideCancel: true,
        });
      }
      return;
    }
    // Resolve database-bound kit charts to their series live, via this in-app
    // client, and thread them through the projection. Nothing is written to the
    // doc — a DB chart persists no snapshot, so viewing/presenting is write-free.
    const encoded = encodeSnapshot(doc);
    const dbSeries = await resolveDbChartSeries(client, encoded.blocks ?? []);
    // Worker requests yield to edits. Evaluate exactly the source being exported.
    const computed = await computeExportCells(decodeSnapshot(encoded), dbSeries);
    const source = projectSnapshotForExport({
      editorjs: {blocks: []},
      values: [],
      names: [],
      editor: 'blocks',
      blockdoc: encoded,
    }, dbSeries, computed);
    const snapshot = markMissingCalculations(source, computed);
    const base = safeFilename(title);
    // Identity stamped into a single-page/deck export's source island (so a saved
    // page re-imports onto its own id). Unsaved pages leave it blank — the island
    // still round-trips the content losslessly.
    const meta = {id: pageId};
    try {
      if (kind === 'md') {
        // Resolve image assets (assetId → data-URI) up front so every renderer
        // embeds the picture rather than a dangling reference. Markdown has no
        // sandboxed-iframe equivalent, so only the image map applies here.
        const assets = await resolveExportAssets(client, [snapshot]);
        const model=buildDocumentModel({title, icon, snapshot, assets: assets.images, audioAssets: assets.audio, dbSeries});
        const {packageCanvasMarkdown}=await import('@/export/canvasMarkdown');
        const packaged=packageCanvasMarkdown(model);
        if(packaged)downloadBlob(`${base}.zip`,new Blob([packaged as BlobPart],{type:'application/zip'}));
        else downloadText(`${base}.md`,toMarkdown(model),'text/markdown');
      } else if (kind === 'pdf-paged' || kind === 'pdf-continuous' || kind === 'pdf-slides') {
        // PDF mirrors the HTML export (vector, selectable) rather than a separate
        // hand-drawn renderer — so it looks like the window. See export/toPdf.ts.
        const [{toPdf, toPdfSlides}, {toHtml, toSlideDeck}, assets] = await Promise.all([
          import('@/export/toPdf'),
          import('@/export/toHtml'),
          resolveExportAssets(client, [snapshot]),
        ]);
        const blob =
          kind === 'pdf-slides'
            ? await toPdfSlides(toSlideDeck(snapshot, title, icon, assets, meta, appearance.dataColors, dbSeries))
            : await toPdf(toHtml(snapshot, title, icon, assets, meta, appearance.dataColors, dbSeries), kind === 'pdf-continuous' ? 'continuous' : 'paged');
        downloadBlob(`${base}${kind === 'pdf-slides' ? '-slides' : ''}.pdf`, blob);
      } else if (kind === 'html-slides') {
        const [{toSlideDeck}, assets] = await Promise.all([import('@/export/toHtml'), resolveExportAssets(client, [snapshot])]);
        downloadText(`${base}-slides.html`, toSlideDeck(snapshot, title, icon, assets, meta, appearance.dataColors, dbSeries), 'text/html');
      } else {
        const [{toHtmlSite}, {gatherSite, bundleHasLedgerBlocks}] = await Promise.all([import('@/export/toHtml'), import('@/export/exportSite')]);
        const bundle: import('@/export/exportSite').SiteBundle = pageId
          ? await gatherSite(client, pageId, {snapshot: source, title, icon})
          : {
            rootId: '',
            pages: [{id: '', title, icon, snapshot}],
            // Unsaved single page: the island still carries the lossless source.
            space: {
              pages: [
                {
                  id: '',
                  name: title,
                  data: source,
                  hostedDatabaseId: null,
                  databaseId: null,
                  parentId: null,
                  properties: icon ? {[ICON_PROPERTY_ID]: icon} : {},
                  deletedAt: null,
                  createdAt: '',
                  updatedAt: '',
                },
              ],
              databases: [],
            },
          };
        // Keep the source island intact and mark only the scrubbed root render.
        const root = bundle.pages.find((page) => page.id === bundle.rootId);
        if (pageId && root && snapshot !== source) root.snapshot = markMissingCalculations(root.snapshot, computed);
        // LX-2: the export set shows ledger blocks — OR the crawl reached
        // ledger content (a subpage/mention to a host page; always pruned from
        // the generic bundle, see gatherSite) → ask about embedding the
        // machine-readable records. Detection runs on the RAW snapshots in the
        // island bundle (the projection flattens plugin blocks to placeholders).
        // The probe AND the capture both go through this principal's own client,
        // so a guest/viewer can never receive records the API wouldn't serve
        // them — their dialog simply reports that the books are excluded.
        if (bundleHasLedgerBlocks(bundle.space) || bundle.ledgerReached) {
          void loadChoiceControls(); // The dialog's checkbox, while the probes run.
          // Default the toggle ON only for the owner/admin: `ledgerInfo.exists`
          // alone means "root host readable", which a granted reader also has —
          // their toggle starts OFF-but-available. The role is the server-
          // stamped effective role (InstanceInfo.youRole, the same signal
          // useCanWrite trusts); unknown/unreachable resolves to OFF.
          const [canInclude, isOwnerAdmin] = await Promise.all([
            client
              .ledgerInfo()
              .then((i) => i.exists)
              .catch(() => false),
            client
              .getInstanceInfo()
              .then((i) => i.youRole === 'owner' || i.youRole === 'admin')
              .catch(() => false),
          ]);
          const choice = await askExportBooks(canInclude, canInclude && isOwnerAdmin);
          if (!choice) return; // cancelled
          if (choice.includeBooks) {
            // Fail-closed capture: null (revoked mid-flight, transport error,
            // partial row grant tripping the completeness check) exports
            // without records — placeholders, never half a book. The exporter
            // OPTED IN, so tell them the file shipped without their books
            // rather than letting the warning imply the records are inside.
            bundle.ledger = (await gatherLedgerExportSection(client)) ?? undefined;
            if (!bundle.ledger) showToast({message: t('page.exportBooksCaptureFailed')});
          }
        }
        // A whole-site export can embed images from every reachable page.
        const assets = await resolveExportAssets(client, bundle.pages.map((p) => p.snapshot));
        downloadText(`${base}.html`, toHtmlSite(bundle, assets, appearance.dataColors), 'text/html');
        if (bundle.hiddenPagesSkipped) {
          showToast({message: t('page.exportHiddenPagesSkipped', {count: bundle.hiddenPagesSkipped})});
        }
      }
      const message = calculationWarning(snapshot, title);
      if (message) showToast({message});
    } catch (e) {
      console.error('BlockPageDocument: export failed:', e);
    }
  };

  // Expose the live doc to sibling surfaces (the dataflow split view). While it is held they
  // get a copy, so that nothing done there gets into it, and none while it is covered.
  useEffect(() => {
    if (!pageId || !doc) return;
    if (heldFor === undefined) return registerOpenDoc(pageId, doc);
    const copy = covered ? null : decodeSnapshot(encodeSnapshot(doc));
    const stops = [holdDoc(pageId, doc, heldFor), ...copy ? [registerOpenDoc(pageId, copy)] : []];
    return () => { stops.forEach((stop) => stop()); copy?.destroy(); };
  }, [pageId, doc, heldFor, covered]);

  // Expose the live doc to the AI write path so approved agent proposals apply
  // as one undoable CRDT transaction against this editor (rather than the
  // savePage fallback). Unregisters on unmount / page change, and while the page is held.
  useEffect(() => {
    if (!pageId || !doc || held) return;
    return registerBlockEditorDoc(pageId, doc);
  }, [pageId, doc, held]);

  const inConflict = status === 'conflict' && repairWritable;
  useEffect(() => {
    if (!inConflict && !unsavable && !held) return;
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [inConflict, unsavable, held]);

  if (unsaved) unsaved.text = () => {
    if (inConflict || unsavable || held) return null;
    const saver = lastSaver.current, edits = doc && saver?.unsavedEdits?.();
    return {
      text: edits ? {doc, ...edits} : undefined, by: typedBy === undefined ? person : typedBy, base: documentBase.current, stuck: !!edits && !!saver?.isStuck?.(),
      settled: async () => saver?.settled(), isStored: () => !saver?.unsavedEdits?.(),
    };
  };

  const givenUp = useRef(false);
  const recoveryRef = useRef<Required<Omit<NonNullable<PageDocActions['conflict']>, 'typedBy'>>>({
    exportLocal: async () => {}, reload: async () => {}, confirmLeave: async () => false,
  });
  recoveryRef.current = {
    exportLocal: async () => {
      if (!doc || covered) return;
      const base = lastSnapshot.current ?? {editorjs: {blocks: []}, values: [], names: []};
      // Recovery must still download the source if sandbox initialization fails.
      const snapshot = await projectBlockPageSnapshot(doc, base).catch(() => ({
        ...base, editor: 'blocks', blockdoc: encodeSnapshot(doc), values: [], names: [],
      }));
      downloadText(`${safeFilename(title)}-local-copy.json`, JSON.stringify(snapshot, null, 2), 'application/json');
    },
    reload: async (whose) => {
      if (!pageId || !doc) return;
      // Who is here now may not be able to open the page at all. Then it closes.
      const closes = covered || (held && await client.getPage(pageId).catch(() => undefined) === null);
      const ask = () => confirm(held ? {title: whose ? t('unsaved.discardTitleBy', {name: whose}) : t('unsaved.discardTitle'), description: t(closes ? 'unsaved.discardClose' : 'unsaved.discardBody'), confirmText: t('unsaved.discardConfirm'), destructive: true} : {title: t('page.conflictReload'), description: t('page.conflictDiscard'), confirmText: t('page.conflictReload'), destructive: true});
      let approved = Y.snapshot(doc);
      if (!await ask()) return;
      try {
        const page = covered ? null : await client.getPage(pageId);
        const giveUp = () => { if (heldFor !== undefined) discardRecordings(pageId, heldFor); };
        if (held && !page) { giveUp(); givenUp.current = true; onDiscard?.(null); return; }
        if (!page || retiredDocs.current.has(doc)) return;
        while (!Y.equalSnapshots(approved, Y.snapshot(doc))) {
          approved = Y.snapshot(doc);
          if (!await ask()) return;
        }
        giveUp();
        acceptCanonical(page.data, true, true);
        if (held) { onDiscard?.(page); release(); }
      } catch (error) { console.error('BlockPageDocument: conflict reload failed:', error); }
    },
    confirmLeave: async () => givenUp.current || confirm({title: t('page.conflictLeave'), description: t('page.conflictDiscard'), confirmText: t('page.conflictLeave'), destructive: true}),
  };

  // Publish this document's capabilities to the shell page menu (NavContextMenu).
  // The handlers route through refs so the registration only churns when the
  // *shape* changes (page or plugin-ness), not on every keystroke.
  const exportRef = useRef(handleExport);
  exportRef.current = handleExport;
  const deleteRef = useRef(onDelete);
  deleteRef.current = onDelete;
  useEffect(() => {
    if (!pageId || !doc) return;
    const kinds: ExportKind[] = ['md', 'html', 'html-slides', 'pdf-paged', 'pdf-continuous', 'pdf-slides'];
    if (isPlugin) kinds.push('plugin');
    return registerPageDocActions(pageId, {
      covered,
      keepsText: () => {
        const unsaved = pageHasUnsavedEdits(pageId);
        returned.current &&= unsaved;
        return onlyCopy.current || (unsaved && (returned.current || isAway()));
      },
      exportKinds: covered ? [] : kinds,
      conflict: inConflict || unsavable || held ? {
        exportLocal: covered ? undefined : () => recoveryRef.current.exportLocal(),
        // Reloading is only of use to someone who can go on writing.
        reload: unsavable && !held ? undefined : (whose) => recoveryRef.current.reload(whose),
        confirmLeave: () => recoveryRef.current.confirmLeave(),
        typedBy: heldFor,
      } : undefined,
      runExport: (kind) => exportRef.current(kind),
      deletePage: onDelete && !covered ? () => deleteRef.current?.() : undefined,
    });
  }, [pageId, doc, isPlugin, !!onDelete, inConflict, unsavable, heldFor, held, covered]);

  // Publish the save status to the shell so the page-actions cluster can show it
  // (it tracks the right pane's page when the split view is open).
  useEffect(() => {
    setPageSaveStatus(pageId, held ? 'not yours' : unsavable ? 'view only' : status);
  }, [pageId, status, unsavable, held]);
  useEffect(() => () => setPageSaveStatus(pageId, null), [pageId]);

  // Full width is a per-page choice (see lib/pageFullWidth); database-hosting
  // pages default to full-width when the user hasn't set an explicit override.
  const fullWidth = usePageFullWidth(pageId ?? '', hasDatabase);
  const columnClass = pageColumnClass(fullWidth, hasDatabase);

  // Per-page overrides recolor (theme) and restyle (fonts) just this page.
  const pageThemeStyle = usePageThemeStyle(pageId ?? '');
  const fontStyle = pageFontStyle(usePageFonts(pageId ?? ''));
  const hasBackground = usePageHasBackground(pageId ?? '');

  if (covered) return <div style={{height: 'calc(100dvh - var(--ob-titlebar-height, 0px) - 4rem)'}}>{heldFor !== undefined && <HeldPageCover typedBy={heldFor} onDiscard={(whose) => void recoveryRef.current.reload(whose)} />}</div>;

  // Right-clicking the page body opens the shared page actions (favorite,
  // open in split, rename, duplicate, trash, …) — same menu as classic pages.
  const body = (
    <PageFrame
      data-document-page={pageId}
      // Not even its sliders and fields: what is changed here would be saved by its author.
      inert={held}
      className={cn(
        !canWrite && 'obe-readonly',
        fontStyle && 'ob-page-fonts',
        hasBackground && 'ob-page-bg',
      )}
      style={{...pageThemeStyle, ...fontStyle}}
      columnClass={columnClass}
      hasDatabase={hasDatabase}
      cover={pageId && <PageCoverBanner pageId={pageId} />}
      tools={pageId && (
        <>
          <div className="min-w-0 flex-1">
            <PageHeaderControls pageId={pageId} />
          </div>
          <PresenceAvatars pageId={pageId} />
        </>
      )}
      title={(
        <>
          <PageHeader
            title={title}
            icon={icon}
            pageId={pageId}
            readOnly={!canWrite}
            unnamed={!!arriving}
            onTitleChange={onTitleChange}
            onIconChange={onIconChange}
            onTitleActiveChange={onTitleActiveChange}
            focusRef={titleRef}
            onLeaveToEditor={leaveToEditor}
          />
          {pageId && <PageProperties pageId={pageId} />}
        </>
      )}
      notice={pageId && doc && repairWritable && (
        <OlderTextNotice key={doc.guid} pageId={pageId} doc={doc} stored={() => lastSnapshot.current} onShown={focusShownText} />
      )}
      textRef={editorWrapRef}
      text={(
        <>
          {doc && (
            <FormOriginContext.Provider value={formOriginUrl(pageId)}>
              <IdentityRepairPermission.Provider value={repairWritable && !held}>
                <BlockEditor
                  doc={doc}
                  readOnly={!canWrite}
                  ariaLabel={title || 'Page content'}
                  fullWidth={fullWidth}
                  compact={hasDatabase}
                  spellcheck={preferences.general.spellcheck}
                  pageId={pageId}
                  focusRef={editorRef}
                  onLeaveToTitle={leaveToTitle}
                  onSelectionChange={handleLocalSelection}
                />
              </IdentityRepairPermission.Provider>
            </FormOriginContext.Provider>
          )}
          {doc && canWrite && <SharedGutter key={pageId} containerRef={editorWrapRef} />}
          {/* Inline review affordances (provider-aware, portaled into the
              editor wrapper since the editor's own root is provider-less). */}
          {pageId && doc && <BlockReviewMarkers pageId={pageId} containerRef={editorWrapRef} />}
          {/* Remote carets + selections of live peers (Collab T5), same
              portal-into-the-editor-wrapper pattern. Decorative + inert. */}
          {pageId && doc && <RemoteCursors pageId={pageId} containerRef={editorWrapRef} />}
        </>
      )}
    >
      {/* Bridges the editor's inline "Suggest edit"/"Comment" menu items to
          the data client + Review pane. */}
      {pageId && doc && <SuggestHost />}

      {footer}
    </PageFrame>
  );

  return (
    <>
      <ReadOnlyHere.Provider value={!canWrite}>
        {pageId ? <PageContextMenu pageId={pageId}>{body}</PageContextMenu> : body}
      </ReadOnlyHere.Provider>
      {/* LX-2: the export-time "Include your books" toggle + warning. */}
      <ExportBooksDialog
        open={booksDialog !== null}
        canInclude={booksDialog?.canInclude ?? false}
        defaultOn={booksDialog?.defaultOn ?? false}
        onClose={settleExportBooks}
      />
    </>
  );
};

export default BlockPageDocument;
