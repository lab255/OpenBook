import * as Y from 'yjs';
import type {DataClient, AiTranscriptionResult} from '@book.dev/sdk';
import {saveStoredPageUpdate} from '@/lib/storedPageUpdate';
import {assetBridge} from '@/lib/assetBridge';
import {inAppWindow} from '@/lib/inAppWindow';
import {heldDoc, openDoc} from '@/lib/openDocs';
import {getBlockEditorDoc, getPageIdForDoc} from '@/lib/aiBridge';
import {isAway, lastPerson} from '@/lib/person';
import {t} from '@/i18n';
import {blockId, findBlock, blockProp, setBlockProp, type BlockMap} from './model';
import type {BlockEditorController} from './useBlockEditor';
import {authorOf, dropRecording, hasLeft, isAwaited, recordingChanges, recordsForOthers, takeRecording} from './recordingAuthor';

export interface MeetingAudio {assetId: string; durationMs: number; startedAtMs?: number}
export interface MeetingSegment {startMs: number; endMs: number; text: string}
export interface RecordingChunk {
  id: string;
  blob?: Blob;
  audio: MeetingAudio;
  phase: 'uploading' | 'uploadFailed' | 'transcribing' | 'untranscribed' | 'done';
  error?: string;
  busy?: boolean;
}
export const chunkKey = (audio: MeetingAudio): string => `${audio.startedAtMs ?? 0}:${audio.assetId}`;
export {meetingTime} from './meetingTime';

export function meetingSegments(result: AiTranscriptionResult, audio: MeetingAudio): MeetingSegment[] {
  const offset = audio.startedAtMs ?? 0;
  return result.segments?.length
    ? result.segments.map((s) => ({startMs: offset + s.start * 1000, endMs: offset + s.end * 1000, text: s.text}))
    : result.text ? [{startMs: offset, endMs: offset + result.durationMs, text: result.text}] : [];
}

export function transcriptionError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const status = (error as {status?: number} | null)?.status;
  if (status === 400 || /\b400\b/.test(message)) return t('meetingBlock.unconfigured');
  if (status === 403 || /\b403\b/.test(message)) return t('meetingBlock.forbidden');
  if (status === 404 || /\b404\b/.test(message)) return t('meetingBlock.missing');
  return t('meetingBlock.transcriptionFailed');
}

type SessionClient = Pick<DataClient, 'getPage' | 'savePage' | 'applyPageUpdate'>;
let client: SessionClient | null = null;
/** `own`: the library kept on this device, where it doesn't matter who is signed in. */
export function setMeetingSessionClient(next: SessionClient | null, own = false): void { client = next; if (!__OB_SAFE_EXPORT_VIEWER__) recordsForOthers(!own); }
const writes = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
let version = 0;
export const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const getVersion = (): number => version;
const notify = (): void => { version += 1; listeners.forEach((listener) => listener()); };

/** Something of the recording isn't stored in its page yet. */
const isUnfinished = (session: MeetingRecorder): boolean => !session.discarded && !ending.has(session)
  && (session.active || session.unsaved || session.finalizing || session.pending > 0 || session.writeCount > 0 || session.statusDirty);
/** Waits for its author, who isn't here. */
export const waitsForAuthor = (session: MeetingRecorder): boolean => hasLeft(session) && isUnfinished(session);
/** Whether `author` still has a recording to finish on this page. */
export const hasRecording = (pageId: string, author: string | null | undefined): boolean =>
  [...sessions.values()].some((session) => session.pageId === pageId && authorOf(session) === author && isUnfinished(session));
export function discardRecordings(pageId: string, author: string): void {
  [...sessions.values()].filter((session) => session.pageId === pageId && authorOf(session) === author && isUnfinished(session)).forEach((session) => session.discard());
}
/** One made with nobody signed in is from now on kept for whoever signed in. And the microphone
 *  never goes on for the next person. What was recorded is kept for its author. */
const personChanged = (theirs: object[], left: object[]): void => {
  (theirs as MeetingRecorder[]).forEach((session) => { remember(session); session.changed(); });
  (left as MeetingRecorder[]).forEach((session) => {
    if (session.mode === 'requesting') { session.generation += 1; session.mode = 'idle'; }
    else session.stop();
    session.changed();
  });
};
/** Two people can have a recording of the same block, one of them waiting for its author. */
const keyOf = (pageId: string, id: string, author: string | null | undefined): string => `${pageId}:${id}${author ? ` ${author}` : ''}`;
function forget(session: MeetingRecorder): void {
  for (const [key, each] of sessions) if (each === session) sessions.delete(key);
}
/** Its sound or transcript still needs its author: to be stored, or tried again. */
const isOpen = (session: MeetingRecorder): boolean => isUnfinished(session)
  || !session.discarded && (!!session.error || session.chunks.some((chunk) => chunk.error));
/** Never in the place of one that is still open: nobody would know of that one any more. Both
 *  stay, and the block shows the one that is there, unless the other is recording right now. */
function remember(session: MeetingRecorder): void {
  forget(session);
  const key = keyOf(session.pageId, session.blockId, authorOf(session)), there = sessions.get(key);
  const both = !!there && isOpen(there), aside = `${key} ${crypto.randomUUID()}`;
  if (both && session.active) sessions.set(aside, there);
  sessions.set(both && !session.active ? aside : key, session);
}
/** The one that `author` has in this block. */
const recordingOf = (pageId: string, id: string, author: string | null | undefined): MeetingRecorder | undefined =>
  sessions.get(keyOf(pageId, id, author))
  ?? [...sessions.values()].find((session) => session.pageId === pageId && session.blockId === id && authorOf(session) === author && isOpen(session));
/** Whoever is here now starts or repeats something with it. */
function take(session: MeetingRecorder): void {
  ending.delete(session);
  takeRecording(session, personChanged);
  remember(session);
}
/** Discarded, and only their end is still to be noted in the page. */
const ending = new WeakSet<object>();
/** The library still counts a discarded recording as running, and that would keep everybody from
 *  recording there again. So its end is noted: at once, or when its author is back. */
async function noteEnd(session: MeetingRecorder): Promise<void> {
  const author = authorOf(session);
  while (author !== undefined && (lastPerson() !== author || isAway())) await recordingChanges(session.subscribe);
  if (session.store !== client || session.active) return;
  session.discarded = false;
  take(session);
  ending.add(session);
  session.mode = 'processing'; session.settle();
}
/** Sound that was discarded, also while it was still being sent, written down or transcribed. */
const discarded = new WeakSet<object>();
class AuthorLeft extends Error {}
class Discarded extends Error {}
/** Worded so that it isn't tried again. */
const assertKept = (kept: boolean): void => { if (!kept) throw new Discarded('store changed'); };
/** How often something of it was discarded. A change that began before is no longer made. */
const discards = new WeakMap<object, number>();
/** Lets go of all that is under way, so that whatever still comes in changes nothing. */
function discardAll(session: MeetingRecorder): void {
  const {recorder} = session, running = session.active || session.mode === 'processing' || session.statusDirty;
  discards.set(session, (discards.get(session) ?? 0) + 1);
  session.chunks.forEach((chunk) => discarded.add(chunk));
  session.discarded = true; session.stop(); session.release();
  if (recorder) recorder.onstop = recorder.onerror = recorder.ondataavailable = null;
  session.finalizing = false; session.chunks = []; session.pending = 0; session.error = ''; session.statusDirty = false;
  if (running) void noteEnd(session);
  session.changed();
}
let goesOn: MeetingRecorder | undefined;
/** The same change again, after it waited. A waiting status goes on by itself, so it isn't
 *  started once more: otherwise every change of person would multiply what is saved. */
function writeAgain(session: MeetingRecorder, props: Parameters<MeetingRecorder['write']>[0]): Promise<void> {
  goesOn = session;
  try { return session.write(props); } finally { goesOn = undefined; }
}
async function writeLater(session: MeetingRecorder, props: Parameters<MeetingRecorder['write']>[0]): Promise<void> {
  while (isAwaited(session) && !session.discarded && !session.liveDoc()) await recordingChanges(session.subscribe);
  return writeAgain(session, props);
}

/** One writer per live block. Failed blobs stay in this session across view remounts;
 * successful uploads release their bytes. Upload and transcription never gate capture. */
export class MeetingRecorder {
  chunks: RecordingChunk[] = [];
  mode: 'idle' | 'requesting' | 'recording' | 'paused' | 'processing' | 'done' = 'idle';
  error = '';
  readOnly: boolean;
  private capturedMs?: number;
  private currentStarted?: number;
  private stream?: MediaStream;
  recorder?: MediaRecorder;
  private timer?: ReturnType<typeof setTimeout>;
  generation = 0;
  private revision = 0;
  private listeners = new Set<() => void>();
  pending = 0;
  finalizing = false;
  readonly blockId: string;
  private attached = new Set<BlockEditorController>();
  store: SessionClient | null = client;
  private assets = assetBridge.target();
  discarded = false;
  statusDirty = false;
  private statusProps: Record<string, unknown> = {};
  private statusWriting = false;
  writeCount = 0;
  constructor(private editor: BlockEditorController | undefined, private block: BlockMap, public pageId: string) {
    this.readOnly = editor!.readOnly;
    this.attached.add(editor!);
    this.blockId = blockId(block);
  }
  get visible(): boolean { return this.attached.size > 0; }
  attach(editor: BlockEditorController, block: BlockMap): void {
    if (!this.active && !this.unsaved) { this.store = client; this.assets = assetBridge.target(); }
    this.editor = editor; this.block = block; this.attached.add(editor);
    if (__OB_SAFE_EXPORT_VIEWER__) sessions.set(`${this.pageId}:${this.blockId}`, this); else remember(this);
    this.retryStatus(); this.changed();
  }
  detach(editor = this.editor): void {
    if (editor) this.attached.delete(editor);
    this.editor = this.attached.values().next().value;
    this.changed();
  }
  private assertStore(): void {
    if (this.discarded || client !== this.store || assetBridge.target() !== this.assets) throw new Error('Meeting page store changed');
  }
  private failed(error: unknown): void {
    if (this.discarded) return;
    if (!__OB_SAFE_EXPORT_VIEWER__ && error instanceof Discarded) return;
    if (!__OB_SAFE_EXPORT_VIEWER__ && ending.has(this)) {
      // Nobody has to do anything about it. It is tried again with the page, unless that is of no use.
      if (/\b(403|404)\b|no longer exists|store changed/.test(`${(error as {status?: number})?.status} ${String(error)}`)) { this.statusDirty = false; this.changed(); }
      return;
    }
    this.error = t('meetingBlock.uploadFailed');
    const status = (error as {status?: number})?.status;
    if (status === 403 || status === 404 || /\b(403|404)\b|no longer exists|store changed/.test(String(error))) this.stop();
    this.changed();
  }
  discard(): void {
    if (!__OB_SAFE_EXPORT_VIEWER__) { discardAll(this); return; }
    this.discarded = true; this.stop(); this.release();
    this.chunks.forEach((chunk) => { chunk.blob = undefined; });
    this.error = ''; this.statusDirty = false; this.changed();
  }
  setReadOnly(value: boolean): void {
    const wasReadOnly = this.readOnly;
    this.readOnly = value;
    if (value && !wasReadOnly) this.stop();
    this.changed();
  }
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = (): number => this.revision;
  private protect = (event: BeforeUnloadEvent): void => { event.preventDefault(); event.returnValue = ''; };
  changed(): void {
    // Retain the recovery guard even after navigating away from the block view.
    if (__OB_SAFE_EXPORT_VIEWER__ ? !this.discarded && (this.active || this.unsaved || this.finalizing || this.pending > 0 || this.writeCount > 0)
      : waitsForAuthor(this) || !this.discarded && (this.active || this.unsaved || this.finalizing || this.pending > 0 || this.writeCount > 0)) window.addEventListener('beforeunload', this.protect);
    else window.removeEventListener('beforeunload', this.protect);
    if (!this.visible && !this.active && !this.pending && !this.finalizing && this.writeCount === 0 && !this.unsaved && !this.error && !this.statusDirty) {
      if (__OB_SAFE_EXPORT_VIEWER__) sessions.delete(`${this.pageId}:${this.blockId}`); else { forget(this); dropRecording(this); }
    }
    this.revision += 1; this.listeners.forEach((listener) => listener()); notify();
  }
  liveDoc(): Y.Doc | undefined {
    if (!__OB_SAFE_EXPORT_VIEWER__) {
      // What somebody else left unsaved on the page stays theirs alone, in both directions.
      const held = heldDoc(this.pageId);
      if (held) return held.by === authorOf(this) ? held.doc : undefined;
      if (hasLeft(this)) return undefined;
    }
    return getBlockEditorDoc(this.pageId) ?? openDoc(this.pageId) ?? this.editor?.doc;
  }
  private mutate(doc: Y.Doc, props: Record<string, unknown> | ((block: BlockMap) => Record<string, unknown>)): void {
    const target = findBlock(doc, this.blockId)?.block;
    if (!target) throw new Error('Meeting block no longer exists');
    doc.transact(() => {
      const values = typeof props === 'function' ? props(target) : props;
      for (const [key, value] of Object.entries(values)) setBlockProp(target, key, value);
    }, 'local');
    this.block = target;
    this.changed();
  }
  write(props: Record<string, unknown> | ((block: BlockMap) => Record<string, unknown>)): Promise<void> {
    try { this.assertStore(); } catch (error) { this.failed(error); return Promise.reject(error); }
    if (__OB_SAFE_EXPORT_VIEWER__ || goesOn !== this) this.retryStatus();
    const live = this.liveDoc();
    if (live && !writes.has(this.pageId)) {
      try {
        this.mutate(live, props);
        return Promise.resolve();
      } catch (error) {
        this.failed(error); return Promise.reject(error);
      }
    }
    if (!__OB_SAFE_EXPORT_VIEWER__ && !live && isAwaited(this)) return writeLater(this, props);
    const begun = __OB_SAFE_EXPORT_VIEWER__ ? 0 : discards.get(this);
    this.writeCount += 1; this.changed();
    const operation = async (): Promise<void> => {
      this.assertStore();
      const current = this.liveDoc();
      if (current) { this.mutate(current, props); return; }
      const store = this.store;
      if (!store) throw new Error('Meeting page store unavailable');
      const appliedLive = Symbol('applied to reopened editor');
      try {
        const {doc, page} = await saveStoredPageUpdate(store, this.pageId, (doc) => {
          // Navigation may mount an editor while the helper is reading the page.
          const mounted = this.liveDoc();
          if (mounted) { this.mutate(mounted, props); throw appliedLive; }
          this.mutate(doc, props);
        }, __OB_SAFE_EXPORT_VIEWER__ ? () => this.assertStore() : () => { this.assertStore(); assertKept(discards.get(this) === begun); if (isAwaited(this)) throw new AuthorLeft(); });
        try {
          this.assertStore();
          const reopened = this.liveDoc();
          if (reopened && (page.data.blockdoc as {update?: string} | undefined)?.update) {
            Y.applyUpdate(reopened, Y.encodeStateAsUpdate(doc), 'local');
          }
        } finally { doc.destroy(); }
      } catch (error) { if (error !== appliedLive) throw error; }
    };
    const pending = (writes.get(this.pageId) ?? Promise.resolve()).then(operation);
    const settled = pending.catch(() => {}).finally(() => {
      this.writeCount -= 1;
      if (writes.get(this.pageId) === settled) writes.delete(this.pageId);
      this.changed();
    });
    writes.set(this.pageId, settled);
    return pending.catch((error) => {
      if (!__OB_SAFE_EXPORT_VIEWER__) assertKept(discards.get(this) === begun);
      if (!__OB_SAFE_EXPORT_VIEWER__ && error instanceof AuthorLeft) return writeAgain(this, props);
      this.failed(error); throw error;
    });
  }
  writeStatus(props: Record<string, unknown>): void {
    if (this.discarded) return;
    this.statusProps = {...this.statusProps, ...props}; this.statusDirty = true;
    this.retryStatus();
  }
  private retryStatus(): void {
    if (!this.statusDirty || this.statusWriting || this.discarded) return;
    const props = this.statusProps;
    this.statusWriting = true;
    const pending = this.write(__OB_SAFE_EXPORT_VIEWER__ ? props : () => this.statusProps); // the latest, if it has to wait
    this.statusWriting = false;
    void pending.then(() => {
      if (props === this.statusProps) {
        this.statusDirty = false;
        if (!this.unsaved && !this.chunks.some((chunk) => chunk.error)) this.error = '';
      }
    }).catch((error) => { this.failed(error); }).finally(() => {
      this.changed();
    });
  }
  get active(): boolean { return ['requesting', 'recording', 'paused'].includes(this.mode); }
  get unsaved(): boolean { return this.chunks.some((chunk) => !!chunk.blob); }
  private closedDuration(): number {
    const saved = blockProp<MeetingAudio[]>(this.block, 'audioChunks') ?? [];
    const savedKeys = new Set(saved.map(chunkKey));
    return saved.reduce((total, audio) => total + audio.durationMs, 0)
      + this.chunks.reduce((total, chunk) => total + (chunk.blob && !savedKeys.has(chunkKey(chunk.audio)) ? chunk.audio.durationMs : 0), 0);
  }
  get elapsedMs(): number {
    const closed = this.active || this.mode === 'processing' ? this.capturedMs ?? this.closedDuration() : this.closedDuration();
    return closed + (this.mode === 'recording' && this.currentStarted != null ? Math.max(0, Date.now() - this.currentStarted) : 0);
  }
  private get persistedBusy(): boolean {
    return ['recording', 'processing'].includes(blockProp<string>(this.block, 'status') ?? 'idle');
  }
  get recordingElsewhere(): boolean {
    return !this.statusDirty && this.persistedBusy && !this.active && this.mode !== 'processing';
  }
  private resolvePageId(): void {
    const pageId = this.editor && getPageIdForDoc(this.editor.doc);
    if (pageId && pageId !== this.pageId) {
      sessions.delete(`${this.pageId}:${this.blockId}`);
      this.pageId = pageId;
      if (__OB_SAFE_EXPORT_VIEWER__) sessions.set(`${pageId}:${this.blockId}`, this); else remember(this);
    }
  }
  async start(): Promise<void> {
    if (this.active || this.mode === 'processing' || this.readOnly || this.recordingElsewhere) return;
    this.resolvePageId();
    if (!this.pageId || !assetBridge.ready()) { this.error = t('meetingBlock.noStore'); this.changed(); return; }
    if (!globalThis.MediaRecorder || !navigator.mediaDevices?.getUserMedia) {
      this.error = t(!__OB_SAFE_EXPORT_VIEWER__ && inAppWindow() ? 'libraryWindow.recording' : 'meetingBlock.unsupported'); this.changed(); return;
    }
    if (!__OB_SAFE_EXPORT_VIEWER__) {
      if (waitsForAuthor(this)) return;
      const theirs = recordingOf(this.pageId, this.blockId, lastPerson());
      if (theirs && theirs !== this && isOpen(theirs)) {
        // The page shows another one until it is drawn again, which this brings about.
        if (this.editor) theirs.attach(this.editor, this.block);
        theirs.setReadOnly(this.readOnly); this.changed();
        return theirs.start();
      }
      take(this);
    }
    this.store = client; this.assets = assetBridge.target(); this.discarded = false;
    this.mode = 'requesting'; this.error = ''; this.changed();
    const generation = ++this.generation;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({audio: true});
      if (generation !== this.generation) { stream.getTracks().forEach((track) => track.stop()); return; }
      // Another client may have begun recording while this permission prompt was open.
      // Unless that is only the end of the last one, which isn't saved yet.
      if (this.readOnly || (__OB_SAFE_EXPORT_VIEWER__ ? this.persistedBusy : this.persistedBusy && !this.statusDirty)) {
        stream.getTracks().forEach((track) => track.stop()); this.mode = 'idle'; this.changed(); return;
      }
      this.stream = stream;
      this.assertStore();
      this.capturedMs = this.closedDuration();
      this.mode = 'recording';
      if (blockProp<number>(this.block, 'startedAt') == null) this.writeStatus({startedAt: Date.now()});
      if (!this.active) return;
      this.beginChunk();
      this.writeStatus({status: 'recording'});
    } catch {
      if (generation !== this.generation) return;
      this.release(); this.mode = 'idle'; this.error = t('meetingBlock.permission'); this.changed();
    }
  }
  private beginChunk(): void {
    const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm']
      .find((mime) => MediaRecorder.isTypeSupported(mime));
    const recorder = new MediaRecorder(this.stream!, {audioBitsPerSecond: 64000, ...(mimeType ? {mimeType} : {})});
    this.recorder = recorder;
    const started = Date.now();
    this.currentStarted = started;
    const offset = this.capturedMs ?? this.closedDuration();
    const parts: Blob[] = [];
    let duration: number | undefined;
    const closeDuration = (): void => {
      if (duration != null) return;
      duration = Math.max(0, Date.now() - started);
      this.capturedMs = offset + duration;
      this.currentStarted = undefined;
    };
    recorder.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
    recorder.onerror = () => { this.error = t('meetingBlock.captureFailed'); this.stop(); };
    recorder.onstop = () => {
      closeDuration();
      this.finishCurrent = undefined;
      this.finalizing = false;
      this.recorder = undefined;
      const blob = new Blob(parts, {type: recorder.mimeType || mimeType || parts[0]?.type || 'audio/webm'});
      if (blob.size && !this.discarded) {
        const chunk: RecordingChunk = {id: crypto.randomUUID(), blob, audio: {assetId: '', durationMs: duration!, startedAtMs: offset}, phase: 'uploading'};
        this.chunks.push(chunk);
        void this.upload(chunk);
      }
      if (this.mode === 'recording') {
        try { this.beginChunk(); } catch { this.error = t('meetingBlock.captureFailed'); this.stop(); }
      }
      this.settle(); this.changed();
    };
    // Restart, don't request timeslices: each file must have its own container header.
    recorder.start();
    this.timer = setTimeout(() => this.finishChunk(), 45000);
    this.finishCurrent = () => { closeDuration(); recorder.stop(); };
  }
  private finishCurrent?: () => void;
  private finishChunk(): void {
    clearTimeout(this.timer);
    if (this.recorder && this.recorder.state !== 'inactive' && !this.finalizing) {
      this.finalizing = true; this.finishCurrent?.();
    }
  }
  pause(): void {
    if (this.mode !== 'recording') return;
    this.mode = 'paused'; this.finishChunk();
    this.stream?.getAudioTracks().forEach((track) => { track.enabled = false; });
    this.changed();
  }
  resume(): void {
    if (this.mode !== 'paused' || this.readOnly) return;
    this.stream?.getAudioTracks().forEach((track) => { track.enabled = true; });
    this.mode = 'recording';
    try { if (!this.finalizing) this.beginChunk(); } catch { this.error = t('meetingBlock.captureFailed'); this.stop(); }
    this.changed();
  }
  stop(): void {
    if (!this.active) return;
    this.generation += 1;
    this.mode = 'processing'; this.writeStatus({status: 'processing'});
    this.finishChunk(); this.release(); this.settle();
  }
  release(): void {
    clearTimeout(this.timer);
    this.stream?.getTracks().forEach((track) => track.stop()); this.stream = undefined;
  }
  settle(): void {
    if (this.mode === 'processing' && !this.pending && !this.finalizing) {
      const empty = !this.chunks.length && !(blockProp<MeetingAudio[]>(this.block, 'audioChunks') ?? []).length;
      this.mode = empty && blockProp<number>(this.block, 'startedAt') == null ? 'idle' : 'done';
      this.writeStatus({status: this.mode});
    }
  }
  private async backoff<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      // Nothing is sent while the author isn't here.
      if (!__OB_SAFE_EXPORT_VIEWER__) while (isAwaited(this) && !this.discarded) await recordingChanges(this.subscribe);
      try { return await operation(); } catch (error) {
        if (/store changed/.test(String(error)) || this.discarded || [400, 403, 404, 413].includes((error as {status?: number})?.status ?? 0) || attempt >= 2 || /\b(400|403|404|413)\b/.test(String(error))) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
      }
    }
  }
  async upload(chunk: RecordingChunk): Promise<void> {
    if (chunk.busy || !chunk.blob) return;
    chunk.busy = true; chunk.phase = 'uploading'; chunk.error = undefined;
    this.pending += 1; this.changed();
    try {
      const blob = chunk.blob;
      if (blob.size > 10 * 1024 * 1024) throw new Error('413');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const asset = await this.backoff(() => { this.assertStore(); if (!__OB_SAFE_EXPORT_VIEWER__) assertKept(!discarded.has(chunk)); return this.assets!.putAsset(bytes, blob.type.split(';')[0], this.pageId); });
      chunk.audio = {...chunk.audio, assetId: asset.id};
      await this.write((block) => !__OB_SAFE_EXPORT_VIEWER__ && discarded.has(chunk) ? {} : ({audioChunks: [...(blockProp<MeetingAudio[]>(block, 'audioChunks') ?? []).filter((audio) => chunkKey(audio) !== chunkKey(chunk.audio)), chunk.audio].sort((a, b) => (a.startedAtMs ?? 0) - (b.startedAtMs ?? 0))}));
      chunk.blob = undefined; chunk.phase = 'untranscribed'; if (__OB_SAFE_EXPORT_VIEWER__ || !discarded.has(chunk)) this.error = '';
    } catch (error) {
      if (__OB_SAFE_EXPORT_VIEWER__ ? !this.discarded : !this.discarded && !discarded.has(chunk)) this.failed(error);
      chunk.phase = 'uploadFailed'; chunk.error = t('meetingBlock.uploadFailed');
    } finally {
      chunk.busy = false; if (__OB_SAFE_EXPORT_VIEWER__ || !discarded.has(chunk)) this.pending -= 1;
    }
    if (!chunk.blob && chunk.audio.assetId && assetBridge.canTranscribe()) void this.transcribe(chunk);
    this.settle(); this.changed();
  }
  async transcribe(chunk: RecordingChunk): Promise<void> {
    if (chunk.busy || !chunk.audio.assetId || !assetBridge.canTranscribe()) return;
    if (!__OB_SAFE_EXPORT_VIEWER__ && discarded.has(chunk)) return;
    this.resolvePageId();
    if (!this.pageId) { chunk.error = t('meetingBlock.noStore'); this.changed(); return; }
    const key = chunkKey(chunk.audio);
    if ((blockProp<string[]>(this.block, 'transcriptionCompleted') ?? []).includes(key)) { chunk.phase = 'done'; this.changed(); return; }
    chunk.busy = true; chunk.phase = 'transcribing'; chunk.error = undefined;
    this.pending += 1; this.changed();
    try {
      const result = await this.backoff(() => { this.assertStore(); if (!__OB_SAFE_EXPORT_VIEWER__) assertKept(!discarded.has(chunk)); return this.assets!.transcribeAsset!(chunk.audio.assetId, this.pageId); });
      await this.write((block) => {
        const completed = blockProp<string[]>(block, 'transcriptionCompleted') ?? [];
        if (__OB_SAFE_EXPORT_VIEWER__ ? completed.includes(key) : completed.includes(key) || discarded.has(chunk)) return {};
        const transcript = blockProp<MeetingSegment[]>(block, 'transcript') ?? [];
        return {
          transcript: [...transcript, ...meetingSegments(result, chunk.audio)].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs),
          transcriptionCompleted: [...completed, key],
        };
      });
      chunk.phase = 'done';
    } catch (error) {
      if (__OB_SAFE_EXPORT_VIEWER__ ? !this.discarded : !this.discarded && !discarded.has(chunk)) this.failed(error);
      chunk.phase = 'untranscribed'; chunk.error = transcriptionError(error);
    } finally {
      chunk.busy = false; if (__OB_SAFE_EXPORT_VIEWER__ || !discarded.has(chunk)) this.pending -= 1; this.settle(); this.changed();
    }
  }
  retry(audio: MeetingAudio): void {
    if (!__OB_SAFE_EXPORT_VIEWER__ && !isUnfinished(this)) take(this);
    let chunk = this.chunks.find((item) => chunkKey(item.audio) === chunkKey(audio));
    if (!chunk) { chunk = {id: crypto.randomUUID(), audio, phase: 'untranscribed'}; this.chunks.push(chunk); }
    void this.transcribe(chunk);
  }
}

const sessions = new Map<string, MeetingRecorder>();
export const meetingSessions = (): MeetingRecorder[] => [...sessions.values()];
export const activeSessions = (): MeetingRecorder[] => [...sessions.values()].filter((session) => session.active);
/** Recorded sound or its place in a page isn't stored yet. A transcript can be made again later. */
export const meetingSessionsStoring = (given?: Set<string>): boolean => [...sessions.values()].some((session) =>
  !(given?.has(session.pageId) && waitsForAuthor(session)) && (session.unsaved || session.finalizing || session.writeCount > 0));
export function stopAllMeetingSessions(): void { activeSessions().forEach((session) => session.stop()); }
export function meetingRecorder(editor: BlockEditorController, block: BlockMap, pageId: string): MeetingRecorder {
  const id = getPageIdForDoc(editor.doc) ?? pageId;
  const key = `${id}:${blockId(block)}`;
  let session = sessions.get(key);
  if (!__OB_SAFE_EXPORT_VIEWER__) {
    const held = heldDoc(id);
    session = recordingOf(id, blockId(block), held?.doc === editor.doc ? held.by : lastPerson()) ?? session;
  }
  if (!session) { session = new MeetingRecorder(editor, block, id); sessions.set(key, session); }
  return session;
}
