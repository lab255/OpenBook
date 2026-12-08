import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {expect} from 'vitest';
import {bookHtmlToPage, type PageSnapshot} from '@book.dev/sdk';
import {BookMirror, WriteBudgetError} from '../mirror';
import type {PageStore} from '../store';

export const drainSnapshot = (text: string): PageSnapshot => ({
  editorjs: {blocks: [{id: 'b', type: 'paragraph', data: {text}}]}, names: [], values: [],
});
export function latch() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => {release = resolve;});
  return {promise, release};
}
interface Internal {
  pending: Map<string, {op: 'write' | 'delete'}>;
  drain(): Promise<void>;
  writePageFile(id: string): Promise<void>;
  deletePageFile(id: string): Promise<void>;
  persistState(): Promise<void>;
  statePersist: Promise<void>;
  atomicWrite(path: string, content: string): Promise<void>;
  teardown(): void;
  releaseLock(): Promise<void>;
  closed: boolean;
  closing: boolean;
  log(message: string): void;
}
export const mirrorInternals = (mirror: BookMirror) => mirror as unknown as Internal;

/** Main a99c1acb drain, retained as a differential/mutation baseline.
 * Only adaptation: entry.op unwraps head's in-memory representation. The loop,
 * error behavior and unconditional retire match main; real filesystem/store I/O
 * is unchanged. This baseline is intentionally NOT used by production.
 */
export async function legacyDrain(this: Internal): Promise<void> {
  if (this.closed && !this.closing) return;
  while (this.pending.size > 0) {
    const batch = [...this.pending];
    for (const [id, entry] of batch) {
      try {
        if (entry.op === 'delete') await this.deletePageFile(id);
        else await this.writePageFile(id);
      } catch (error) {
        if (error instanceof WriteBudgetError) {
          this.pending.delete(id);
          throw error;
        }
        this.log(`book mirror: failed to ${entry.op} ${id}: ${String(error)}`);
      }
      this.pending.delete(id);
    }
    await this.persistState();
  }
}

export interface RaceFixture {
  store: PageStore;
  writer: PageStore;
  dir: string;
  reload(): Promise<PageStore>;
}
export const drainActions = ['write', 'trash', 'purge', 'close'] as const;
export async function drainRace(f: RaceFixture, options: {
  writerFirst: boolean;
  action: typeof drainActions[number];
  legacy?: boolean;
}) {
  const initial = await f.store.upsertPage({name: 'Race', data: drainSnapshot('R')});
  const mirror = await BookMirror.create({store: f.store, dir: f.dir, watch: false, writeDebounceMs: 60_000});
  const internal = mirrorInternals(mirror);
  if (options.legacy) internal.drain = legacyDrain.bind(internal);
  const path = join(f.dir, `race--${initial.id.slice(0, 8)}`, `race--${initial.id.slice(0, 8)}.html`);
  const entered = latch(), captured = latch(), changed = latch(), release = latch();
  const originalGet = f.store.getPage.bind(f.store);
  let first = true;
  let closing: Promise<void> | undefined;
  let closed = false;
  f.store.getPage = async id => {
    if (id !== initial.id || !first) return originalGet(id);
    first = false;
    entered.release();
    if (options.writerFirst) await changed.promise;
    const page = await originalGet(id);
    captured.release();
    await release.promise;
    return page;
  };
  try {
    mirror.enqueueWrite(initial.id);
    const flushing = mirror.flush();
    const writing = (async () => {
      await entered.promise;
      // On the flush-first order, do not commit until its read has completed.
      // A separate getPage barrier below signals the captured read.
      if (!options.writerFirst) await captured.promise;
      for (const text of ['W1', 'W2', 'W3']) {
        await f.writer.upsertPage({id: initial.id, name: 'Race', data: drainSnapshot(text)});
        mirror.enqueueWrite(initial.id);
      }
      if (options.action === 'trash' || options.action === 'purge') {
        await f.writer.deletePage(initial.id);
        if (options.action === 'purge') await f.writer.purgePage(initial.id);
        mirror.enqueueDelete(initial.id);
      }
      if (options.action === 'close') {
        closing = mirror.close().then(() => {closed = true;});
        expect(closed).toBe(false);
      }
      changed.release();
      release.release();
    })();
    await Promise.all([flushing, writing]);
    await closing;
    const deleted = options.action === 'trash' || options.action === 'purge';
    const expected = options.legacy && !options.writerFirst ? 'R' : 'W3';
    const assertDisk = async () => {
      if (deleted && !options.legacy) await expect(readFile(path, 'utf8')).rejects.toMatchObject({code: 'ENOENT'});
      else expect(JSON.stringify(bookHtmlToPage(await readFile(path, 'utf8'))!.data)).toContain(expected);
    };
    await assertDisk();
    expect(internal.pending.size).toBe(0);
    await mirror.close();
    f.store.getPage = originalGet;
    const reloaded = await f.reload();
    const row = await reloaded.getPage(initial.id);
    if (deleted) expect(row).toBeNull();
    else expect(JSON.stringify(row!.data)).toContain('W3');
    // Read persisted file BEFORE boot can reconcile it, then check the new mirror.
    await assertDisk();
    const boot = await BookMirror.create({store: reloaded, dir: f.dir, watch: false});
    try {
      if (!options.legacy) await assertDisk();
    } finally {
      await boot.close();
    }
  } finally {
    changed.release();
    release.release();
    f.store.getPage = originalGet;
    if (!internal.closed) await mirror.close();
  }
}

export async function failureRace(f: RaceFixture, options: {shutdown: boolean; writerFirst: boolean}) {
  const page = await f.store.upsertPage({name: 'Retry', data: drainSnapshot('R')});
  const mirror = await BookMirror.create({store: f.store, dir: f.dir, watch: false, writeDebounceMs: 20});
  const internal = mirrorInternals(mirror);
  const path = join(f.dir, `retry--${page.id.slice(0, 8)}`, `retry--${page.id.slice(0, 8)}.html`);
  const entered = latch(), changed = latch(), resume = latch(), retry = latch(), allowRetry = latch();
  const get = f.store.getPage.bind(f.store);
  const atomic = internal.atomicWrite.bind(internal);
  let firstRead = true, attempts = 0;
  let closing: Promise<void> | undefined;
  f.store.getPage = async id => {
    if (id !== page.id || !firstRead) return get(id);
    firstRead = false;
    entered.release();
    if (options.writerFirst) await changed.promise;
    const row = await get(id);
    resume.release();
    await changed.promise;
    return row;
  };
  internal.atomicWrite = async (file, bytes) => {
    if (file === path) {
      attempts++;
      if (attempts === 1) throw new Error('injected transient file failure');
      retry.release();
      await allowRetry.promise;
    }
    await atomic(file, bytes);
  };
  try {
    await f.writer.upsertPage({id: page.id, name: 'Retry', data: drainSnapshot('before-flight')});
    mirror.enqueueWrite(page.id);
    const flight = mirror.flush();
    const writer = (async () => {
      await entered.promise;
      if (!options.writerFirst) await resume.promise;
      await f.writer.upsertPage({id: page.id, name: 'Retry', data: drainSnapshot('W')});
      mirror.enqueueWrite(page.id);
      if (options.shutdown) closing = mirror.close();
      changed.release();
    })();
    await Promise.all([flight, writer]);
    await closing;
    if (!options.shutdown) await retry.promise;
    expect(internal.pending.has(page.id)).toBe(true);
    const journal = JSON.parse(await readFile(join(f.dir, '.openbook-mirror.json'), 'utf8'));
    expect(journal.pending[page.id]).toBe('write');
    if (options.shutdown) {
      // Closed mirrors accept no more work. Boot, not a hidden timer, retries.
      expect(attempts).toBe(1);
      mirror.enqueueDelete(page.id);
      expect(internal.pending.get(page.id)?.op).toBe('write');
    } else {
      allowRetry.release();
      await mirror.flush();
      expect(attempts).toBe(2);
      expect(internal.pending.size).toBe(0);
      expect(JSON.stringify(bookHtmlToPage(await readFile(path, 'utf8'))!.data)).toContain('W');
      await mirror.close();
    }
    f.store.getPage = get;
    const reloaded = await f.reload();
    expect(JSON.stringify((await reloaded.getPage(page.id))!.data)).toContain('W');
    const boot = await BookMirror.create({store: reloaded, dir: f.dir, watch: false});
    try {
      expect(JSON.stringify(bookHtmlToPage(await readFile(path, 'utf8'))!.data)).toContain('W');
    } finally {
      await boot.close();
    }
  } finally {
    changed.release();
    allowRetry.release();
    internal.atomicWrite = atomic;
    f.store.getPage = get;
    if (!internal.closed) await mirror.close();
  }
}
