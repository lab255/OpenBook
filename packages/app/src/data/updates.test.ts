import {beforeEach, expect, it, vi} from 'vitest';
import {check} from '@tauri-apps/plugin-updater';
import {createDesktopUpdates} from './updates';

vi.mock('@book.dev/ui', () => ({checkForUpdateViaAccount: vi.fn()}));
vi.mock('@tauri-apps/plugin-updater', () => ({check: vi.fn()}));

const install = vi.fn();
const close = vi.fn();
beforeEach(() => vi.clearAllMocks());

it.each([
  [undefined, '3.32.1', true],
  [undefined, '4.4.0', false],
  [4, '3.32.1', false], // old server ignores the header
  [4, '5.0.0', false], // a stale notice cannot authorize another major
  [4, '4.4.0-rc.1', false],
  [4, '4.4.0', true],
] as const)('requested major %s, manifest %s, staged %s', async (major, version, staged) => {
  const beforeInstall = vi.fn(async () => {});
  const download = vi.fn();
  vi.mocked(check).mockResolvedValue({
    currentVersion: '3.32.0', version, downloadAndInstall: install, download, install, close,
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

it('preserves a completed install if releasing the updater handle fails', async () => {
  close.mockRejectedValueOnce(new Error('already closed'));
  vi.mocked(check).mockResolvedValue({
    currentVersion: '3.32.0', version: '3.32.1', downloadAndInstall: install, close,
  } as unknown as Awaited<ReturnType<typeof check>>);
  await expect(createDesktopUpdates().downloadAndInstall()).resolves.toBe(true);
  expect(install).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it.each([
  ['4.4.0', '4.4.0'],
  ['3.32.1', null], // not the major that was asked for
  [null, null],
] as const)('looks up the offered version without downloading, manifest %s', async (version, offered) => {
  const download = vi.fn();
  vi.mocked(check).mockResolvedValue(version && {
    currentVersion: '3.32.0', version, downloadAndInstall: install, download, install, close,
  } as unknown as Awaited<ReturnType<typeof check>>);
  await expect(createDesktopUpdates().offeredVersion(4)).resolves.toBe(offered);
  expect(check).toHaveBeenCalledWith(expect.objectContaining({headers: {'X-OpenBook-Upgrade-Major': '4'}}));
  expect(download).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(version ? 1 : 0);
});
