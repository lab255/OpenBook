import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {clearMocks, mockIPC, mockWindows} from '@tauri-apps/api/mocks';
import {check} from '@tauri-apps/plugin-updater';
import {createDesktopUpdates} from './updates';

vi.mock('@book.dev/ui', () => ({checkForUpdateViaAccount: vi.fn(), UpgradeCancelled: class extends Error {}}));
vi.mock('@tauri-apps/plugin-updater', () => ({check: vi.fn()}));

const install = vi.fn();
const close = vi.fn();
beforeEach(() => vi.clearAllMocks());

it.each([
  [undefined, '4.5.0', true],
  [undefined, '5.0.0', false],
  [5, '4.5.0', false], // old server ignores the header
  [5, '6.0.0', false], // a stale notice cannot authorize another major
  [5, '5.1.0-rc.1', false],
  [5, '5.1.0', true],
] as const)('requested major %s, manifest %s, staged %s', async (major, version, staged) => {
  const beforeInstall = vi.fn(async () => {});
  const download = vi.fn();
  vi.mocked(check).mockResolvedValue({
    currentVersion: '4.4.0', version, downloadAndInstall: install, download, install, close,
  } as unknown as Awaited<ReturnType<typeof check>>);
  await expect(createDesktopUpdates().downloadAndInstall(major && {major, beforeInstall})).resolves.toBe(staged);
  if (major === undefined) expect(check).toHaveBeenCalledWith();
  else expect(check).toHaveBeenCalledWith({headers: {'X-OpenBook-Upgrade-Major': String(major)}});
  expect(install).toHaveBeenCalledTimes(staged ? 1 : 0);
  if (major && staged) {
    expect(download).toHaveBeenCalledBefore(beforeInstall);
    expect(beforeInstall).toHaveBeenCalledBefore(install);
    expect(beforeInstall).toHaveBeenCalledWith(version);
  } else expect(download).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it.each([
  ['4.5.0', true],
  ['4.4.9', false],
] as const)('downloads an update only once its exact version is accepted: %s, %s', async (accepted, staged) => {
  vi.mocked(check).mockResolvedValue({
    currentVersion: '4.4.0', version: '4.5.0', downloadAndInstall: install, close,
  } as unknown as Awaited<ReturnType<typeof check>>);
  await expect(createDesktopUpdates().downloadAndInstall(undefined, (version) => version === accepted)).resolves.toBe(staged);
  expect(install).toHaveBeenCalledTimes(staged ? 1 : 0);
  expect(close).toHaveBeenCalledOnce();
});

it('preserves a completed install if releasing the updater handle fails', async () => {
  close.mockRejectedValueOnce(new Error('already closed'));
  vi.mocked(check).mockResolvedValue({
    currentVersion: '4.4.0', version: '4.5.0', downloadAndInstall: install, close,
  } as unknown as Awaited<ReturnType<typeof check>>);
  await expect(createDesktopUpdates().downloadAndInstall()).resolves.toBe(true);
  expect(install).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it.each([
  ['5.1.0', '5.1.0'],
  ['4.5.0', null], // not the major that was asked for
  [null, null],
] as const)('looks up the offered version without downloading, manifest %s', async (version, offered) => {
  const download = vi.fn();
  vi.mocked(check).mockResolvedValue(version && {
    currentVersion: '4.4.0', version, downloadAndInstall: install, download, install, close,
  } as unknown as Awaited<ReturnType<typeof check>>);
  await expect(createDesktopUpdates().offeredVersion(5)).resolves.toBe(offered);
  expect(check).toHaveBeenCalledWith(expect.objectContaining({headers: {'X-OpenBook-Upgrade-Major': '5'}}));
  expect(download).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(version ? 1 : 0);
});

describe('on Windows, where the installer ends the app', () => {
  const calls: string[] = [];
  let saved = true;
  const stored = new Map<string, string>();
  const offer = (version: string) => vi.mocked(check).mockResolvedValue({
    currentVersion: '4.4.0', version, downloadAndInstall: () => { calls.push('at once'); },
    download: async () => { calls.push(`download ${version}`); }, install: async () => { calls.push(`install ${version}`); },
    close: async () => { calls.push(`close ${version}`); },
  } as unknown as Awaited<ReturnType<typeof check>>);

  beforeEach(() => {
    calls.length = 0;
    saved = true;
    stored.clear();
    vi.stubGlobal('navigator', {userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'});
    vi.stubGlobal('window', {crypto});
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    });
    mockWindows('main');
    mockIPC((cmd) => { calls.push(cmd); return saved; });
    offer('4.5.0');
  });
  afterEach(() => { clearMocks(); vi.unstubAllGlobals(); });

  it('only downloads an update, and installs it at the restart, after saving', async () => {
    const updates = createDesktopUpdates();
    await expect(updates.downloadAndInstall()).resolves.toBe(true);
    expect(calls).toEqual(['download 4.5.0']);
    saved = false; // they keep the app open
    await updates.relaunch();
    expect(calls).toEqual(['download 4.5.0', 'save_before_install']);
    saved = true;
    await updates.relaunch();
    expect(calls.slice(2)).toEqual(['save_before_install', 'install 4.5.0']);
  });

  it('keeps the newest download only, and the old one if the next fails', async () => {
    const updates = createDesktopUpdates();
    await updates.downloadAndInstall();
    offer('4.5.1');
    await updates.downloadAndInstall();
    expect(calls).toEqual(['download 4.5.0', 'download 4.5.1', 'close 4.5.0']);
    vi.mocked(check).mockResolvedValue({
      currentVersion: '4.4.0', version: '4.5.2', download: async () => { throw new Error('offline'); }, close,
    } as unknown as Awaited<ReturnType<typeof check>>);
    await expect(updates.downloadAndInstall()).rejects.toThrow('offline');
    await updates.relaunch();
    expect(calls.at(-1)).toBe('install 4.5.1');
  });

  it('installs nothing when a newer download took its place during the save', async () => {
    const updates = createDesktopUpdates();
    await updates.downloadAndInstall();
    offer('4.5.1');
    mockIPC(async (cmd) => {
      calls.push(cmd);
      await updates.downloadAndInstall();
      return true;
    });
    await updates.relaunch();
    expect(calls).toEqual(['download 4.5.0', 'save_before_install', 'download 4.5.1', 'close 4.5.0']);
  });

  it('downloads and installs although storage fails', async () => {
    const full = () => { throw new Error('QuotaExceededError'); };
    vi.stubGlobal('localStorage', {getItem: full, setItem: full, removeItem: full});
    const updates = createDesktopUpdates();
    await expect(updates.downloadAndInstall()).resolves.toBe(true);
    await updates.relaunch();
    expect(calls.at(-1)).toBe('install 4.5.0');
  });

  it('looks again at the next start when it was closed without a restart', async () => {
    await createDesktopUpdates().downloadAndInstall();
    stored.set('updates.lastCheckAt', '1');
    mockWindows('win-2');
    createDesktopUpdates();
    expect(stored.has('updates.lastCheckAt')).toBe(true);
    mockWindows('main');
    createDesktopUpdates();
    expect([...stored]).toEqual([]);
    expect(calls).toEqual(['download 4.5.0']);
  });

  it('downloads an upgrade, waits for the restart, and saves before it installs', async () => {
    offer('5.0.0');
    await createDesktopUpdates().downloadAndInstall({major: 5, beforeInstall: async () => { calls.push('Restart'); }});
    expect(calls).toEqual(['download 5.0.0', 'Restart', 'save_before_install', 'install 5.0.0', 'close 5.0.0']);
  });
});
