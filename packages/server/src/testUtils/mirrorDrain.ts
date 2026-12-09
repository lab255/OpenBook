import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {expect, vi} from 'vitest';
import {bookHtmlToPage, type PageSnapshot} from '@book.dev/sdk';
import {BookMirror, WriteBudgetError} from '../mirror';
import {mainMirrorDrain} from './fixtures/mainMirrorDrain';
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

export interface MainDrainReceiver {
  closed: boolean;
  closing: boolean;
  pending: {
    readonly size: number;
    entries(): IterableIterator<[string, 'write' | 'delete']>;
    delete(id: string): boolean;
  };
  writePageFile(id: string): Promise<void>;
  deletePageFile(id: string): Promise<void>;
  persistState(): Promise<void>;
  log(message: string): void;
}

/** Adapt only pending's representation; execute the extracted main method. */
export async function legacyDrain(this: Internal): Promise<void> {
  await mainMirrorDrain.call(mainReceiver(this));
}

function mainReceiver(receiver: Internal): MainDrainReceiver {
  return {
    get closed() {return receiver.closed;},
    get closing() {return receiver.closing;},
    pending: {
      get size() {return receiver.pending.size;},
      *entries() {
        for (const [id, entry] of receiver.pending) yield [id, entry.op] as [string, 'write' | 'delete'];
      },
      delete: id => receiver.pending.delete(id),
    },
    writePageFile: id => receiver.writePageFile(id),
    deletePageFile: id => receiver.deletePageFile(id),
    persistState: () => receiver.persistState(),
    log: message => receiver.log(message),
  };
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

export async function failureRace(f: RaceFixture, options: {shutdown: boolean; writerFirst: boolean; recoverOnClose?: boolean}) {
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
      if (attempts === 1 || (options.shutdown && !options.recoverOnClose)) {
        throw new Error('injected file failure');
      }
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
      if (options.shutdown) {
        if (options.recoverOnClose) allowRetry.release();
        closing = mirror.close();
      }
      changed.release();
    })();
    await Promise.all([flight, writer]);
    await closing;
    if (!options.shutdown) await retry.promise;
    expect(internal.pending.has(page.id)).toBe(!options.recoverOnClose);
    const journal = JSON.parse(await readFile(join(f.dir, '.openbook-mirror.json'), 'utf8'));
    expect(journal.pending[page.id]).toBe(options.recoverOnClose ? undefined : 'write');
    if (options.recoverOnClose) {
      expect(attempts).toBe(2);
      expect(JSON.stringify(bookHtmlToPage(await readFile(path, 'utf8'))!.data)).toContain('W');
    } else if (options.shutdown) {
      // Both the joined flight and shutdown final attempt fail; boot retries.
      expect(attempts).toBe(2);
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

/** A real getPage read parks the timer flight while explicit callers join it. */
export async function joinBudgetRace(f: RaceFixture, options: {explicitFirst: boolean}) {
  const x = await f.store.upsertPage({name: 'X', data: drainSnapshot('base')});
  const y = await f.store.upsertPage({name: 'Y', data: drainSnapshot('base')});
  const mirror = await BookMirror.create({store: f.store, dir: f.dir, watch: false, writeDebounceMs: 150});
  const internal = mirrorInternals(mirror) as Internal & {
    budget: {writes: null; bytes: number; copies: null; intervalMs: number; copyWindowMs: number};
    flushing: Promise<void> | null;
  };
  const get = f.store.getPage.bind(f.store);
  const entered = latch();
  const release = latch();
  try {
    await f.writer.upsertPage({id: x.id, name: 'X', data: drainSnapshot('x'.repeat(100_000))});
    await f.writer.upsertPage({id: y.id, name: 'Y', data: drainSnapshot('saved-Y')});
    internal.budget = {writes: null, bytes: 20_000, copies: null, intervalMs: 60_000, copyWindowMs: 60_000};
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
    mirror.enqueueWrite(x.id);
    await expect(mirror.flush()).rejects.toBeInstanceOf(WriteBudgetError);
    f.store.getPage = async id => {
      const row = await get(id);
      if (id === y.id) {
        entered.release();
        await release.promise;
      }
      return row;
    };
    mirror.enqueueWrite(y.id);
    let explicit: Promise<void>;
    if (options.explicitFirst) {
      explicit = mirror.flush();
      await entered.promise;
      // A new enqueue schedules a timer that overlaps the forced flight.
      mirror.enqueueWrite(y.id);
      await vi.advanceTimersByTimeAsync(150);
    } else {
      await vi.advanceTimersByTimeAsync(150);
      await entered.promise;
      explicit = mirror.flush();
    }
    const secondCaller = mirror.flush();
    const assertions = Promise.all([
      expect(explicit).rejects.toBeInstanceOf(WriteBudgetError),
      expect(secondCaller).rejects.toBeInstanceOf(WriteBudgetError),
    ]);
    release.release();
    await assertions;
    expect(internal.pending.has(x.id)).toBe(true);
    expect(internal.pending.has(y.id)).toBe(false);
    const journal = JSON.parse(await readFile(join(f.dir, '.openbook-mirror.json'), 'utf8'));
    expect(journal.pending[x.id]).toBe('write');
    expect(JSON.stringify(bookHtmlToPage(await readFile(join(f.dir, journal.index[y.id].path), 'utf8'))!.data))
      .toContain('saved-Y');
    await mirror.close();
    vi.useRealTimers();
    f.store.getPage = get;
    const reloaded = await f.reload();
    const boot = await BookMirror.create({store: reloaded, dir: f.dir, watch: false});
    try {
      const state = JSON.parse(await readFile(join(f.dir, '.openbook-mirror.json'), 'utf8'));
      expect(state.pending).toEqual({});
      expect(JSON.stringify(bookHtmlToPage(await readFile(join(f.dir, state.index[x.id].path), 'utf8'))!.data))
        .toContain('x'.repeat(100_000));
    } finally {await boot.close();}
  } finally {
    release.release();
    f.store.getPage = get;
    if (!internal.closed) await mirror.close();
    vi.useRealTimers();
  }
}
