import {beforeEach, expect, it, vi} from 'vitest';
import {check} from '@tauri-apps/plugin-updater';
import {createDesktopUpdates} from './updates';

vi.mock('@book.dev/ui', () => ({checkForUpdateViaAccount: vi.fn()}));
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
