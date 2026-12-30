import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {PageStore} from './store';
import {startServer, type RunningServer} from './server';

let server: RunningServer | undefined;
let seq = 0;
const dirs: string[] = [];

const waitFor = async (condition: () => void, timeoutMs = 2_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      condition();
      return;
    } catch (err) {
      if (Date.now() >= deadline) throw err;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
};

const boot = async (
  catchUpDelayMs: number,
  maintenanceIntervalMs = 0,
  dataDir = join(tmpdir(), `ob-backup-boot-${process.pid}-${seq += 1}`),
): Promise<RunningServer> => {
  dirs.push(dataDir);
  return startServer({
    dataDir,
    host: '127.0.0.1',
    port: 0,
    backupCatchUpDelayMs: catchUpDelayMs,
    trashCleanupIntervalMs: 0,
    maintenanceIntervalMs,
  });
};

afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, {recursive: true, force: true})));
});

describe('scheduled backup boot ordering (BOOT-1)', () => {
  it('binds and serves before export starts, then catches up after the configured idle delay', async () => {
    const order: string[] = [];
    const materialized = vi.spyOn(PageStore.prototype, 'exportAll');
    const original = PageStore.prototype.exportAllTo;
    const exported = vi.spyOn(PageStore.prototype, 'exportAllTo').mockImplementation(async function (this: PageStore, ...args) {
      order.push('exportAllTo');
      return original.apply(this, args);
    });

    const startedAt = Date.now();
    server = await boot(25);
    order.push('listening');

    expect(materialized).not.toHaveBeenCalled();
    expect(exported).not.toHaveBeenCalled();
    expect(await (await fetch(`${server.url}/health`)).text()).toBe('ok');
    await waitFor(() => expect(exported).toHaveBeenCalled());

    expect(order.indexOf('listening')).toBeLessThan(order.indexOf('exportAllTo'));
    expect(Date.now() - startedAt).toBeLessThan(60_000);
  });

  it('keeps serving when the deferred catch-up export throws', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const exported = vi.spyOn(PageStore.prototype, 'exportAllTo').mockRejectedValueOnce(new Error('injected export fault'));

    server = await boot(0);
    expect(await (await fetch(`${server.url}/health`)).text()).toBe('ok');
    await waitFor(() => expect(exported).toHaveBeenCalled());
    await waitFor(() => expect(errorLog).toHaveBeenCalledWith('OpenBook scheduled backup failed:', expect.any(Error)));

    expect(await (await fetch(`${server.url}/health`)).text()).toBe('ok');
  });
  it('waits for an in-flight catch-up backup before closing its store', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const original = PageStore.prototype.exportAllTo;
    const exported = vi.spyOn(PageStore.prototype, 'exportAllTo').mockImplementation(async function (this: PageStore, ...args) {
      await gate;
      return original.apply(this, args);
    });
    const closedStore = vi.spyOn(PageStore.prototype, 'close');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    server = await boot(0);
    await waitFor(() => expect(exported).toHaveBeenCalled());
    const closing = server.close();
    try {
      const result = await Promise.race([
        closing.then(() => 'closed'),
        new Promise<string>((resolve) => setTimeout(() => resolve('waiting'), 50)),
      ]);
      expect(result).toBe('waiting');
      expect(closedStore).not.toHaveBeenCalled();
    } finally {
      release();
      await closing;
      server = undefined;
    }
    expect(closedStore).toHaveBeenCalledOnce();
    expect(errors).not.toHaveBeenCalled();
  });

});

it('looks for unused files on every tick, until that meant reading the library: then a day later, or an hour after an error', async () => {
  const intervals = vi.spyOn(globalThis, 'setInterval');
  const interval = 123_457;
  vi.spyOn(PageStore.prototype, 'maintain').mockResolvedValue();
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const result = (checked: number) => ({reaped: 0, bytes: 0, ids: [], checked});
  const gc = vi.spyOn(PageStore.prototype, 'gcUnreferencedAssets').mockResolvedValue(result(3))
    .mockResolvedValueOnce(result(0)).mockRejectedValueOnce(new Error('injected clean-up fault'));
  const forms = vi.spyOn(PageStore.prototype, 'dropExpiredFormUploads');
  const formRoutes = vi.spyOn(PageStore.prototype, 'gcExpiredFormUploads');
  const HOUR = 60 * 60 * 1000;
  const start = Date.now();
  let now = start;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  /** How often it has looked, after two more ticks this long after the start. */
  const looked = async (after: number) => {
    now = start + after;
    for (let i = 0; i < 2; i += 1) {
      (intervals.mock.calls.filter(([, ms]) => ms === interval).at(-1)![0] as () => void)();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return gc.mock.calls.length;
  };
  server = await boot(100 * HOUR, interval);
  expect(await looked(0)).toBe(2); // nothing in question, then the error
  expect(errors).toHaveBeenCalledWith('OpenBook PGlite maintenance failed:', expect.any(Error));
  expect(await looked(HOUR - 1)).toBe(2);
  expect(await looked(HOUR)).toBe(3);
  expect(await looked(25 * HOUR - 1)).toBe(3);
  // Starting again doesn't make it forget.
  await server.close();
  server = await boot(100 * HOUR, interval, dirs.at(-1));
  expect(await looked(25 * HOUR - 1)).toBe(3);
  expect(await looked(25 * HOUR)).toBe(4);
  // After the clock was set back, that time is still to come and doesn't count.
  expect(await looked(2 * HOUR)).toBe(5);
  // Forms that were never sent are given up first each time, so that they don't keep files.
  const [given, looks] = [forms, gc].map((spy) => spy.mock.invocationCallOrder);
  expect(given).toHaveLength(5);
  for (const [i, at] of given.entries()) expect(at).toBeLessThan(looks[i]);
  // Their files are for the clean-up to decide about.
  expect(formRoutes).not.toHaveBeenCalled();
});

it('joins active maintenance once and skips asset collection when closing', async () => {
  const intervals = vi.spyOn(globalThis, 'setInterval');
  const interval = 123_456;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const maintain = vi.spyOn(PageStore.prototype, 'maintain').mockReturnValue(gate);
  const gc = vi.spyOn(PageStore.prototype, 'gcUnreferencedAssets');
  const checkpoint = vi.spyOn(PageStore.prototype, 'checkpoint');
  const close = vi.spyOn(PageStore.prototype, 'close');

  server = await boot(60_000, interval);
  const tick = intervals.mock.calls.find(([, ms]) => ms === interval)![0] as () => void;
  tick();
  const closing = server.close();
  try {
    tick(); // Simulate an already queued callback.
    expect(maintain).toHaveBeenCalledOnce();
    expect(server.close()).toBe(closing);
    // Let listener close callbacks and their continuations run with the
    // maintenance step still held. No elapsed-time assertion or polling.
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(checkpoint).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  } finally {
    release();
    await closing;
    server = undefined;
  }
  expect(gc).not.toHaveBeenCalled();
  expect(checkpoint).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});
