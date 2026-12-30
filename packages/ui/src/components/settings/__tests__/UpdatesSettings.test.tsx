import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {dismissToast, ToastHost} from '@/components/ui/toast';
import UpdateScheduler from '@/components/UpdateScheduler';
import {resetMajorUpgradeForTests} from '@/lib/majorUpgrade';
import {mapUpdateCheckResponse} from '@/lib/updateCheck';
import {resetUpdateRunnerForTests} from '@/lib/updateRunner';
import {LATEST_MAJOR_SEEN_KEY, MAJOR_ANNOUNCED_KEY, SCHEDULER_TICK_MS} from '@/lib/updateScheduler';
import {ConfirmProvider} from '@/providers/ConfirmProvider';
import {I18nProvider} from '@/providers/I18nProvider';
import {PlatformCapabilitiesProvider, type UpdateCheckResult, type UpdatesPlatform} from '@/providers/PlatformCapabilitiesProvider';
import UpdatesSettings from '../UpdatesSettings';

const DAY = 24 * 60 * 60 * 1000;
const OFFER: UpdateCheckResult = {status: 'up-to-date', latestVersion: '5.1.0', latestForCurrentMajor: '4.4.0', latestMajor: '5.1.0'};
const SECURITY: UpdateCheckResult = {
  ...OFFER, status: 'update-available', latestForCurrentMajor: '4.4.1', security: {updateAvailable: true, fixedIn: '4.4.1'},
};

/** An updater like the desktop's: it asks before it installs, and logs what it did. */
function fakeUpdater() {
  const log: string[] = [];
  // `builds` is what the update channel has for this machine: here not the newest 5.
  const builds: Record<number, string | undefined> = {4: '4.4.1', 5: '5.0.2'};
  const service = {answer: OFFER, offline: false, builds, lookups: 0};
  const updates: UpdatesPlatform = {
    getAppVersion: async () => '4.4.0',
    checkForUpdate: async () => service.answer,
    downloadAndInstall: async (upgrade, accept) => {
      if (!upgrade) {
        if (accept && !accept(builds[4]!)) return false;
        log.push(`installed ${builds[4]}`);
        return true;
      }
      try {
        await upgrade.beforeInstall(builds[upgrade.major]!);
        log.push(`installed ${upgrade.major}`);
        return true;
      } finally {
        log.push('closed');
      }
    },
    offeredVersion: async (major) => {
      service.lookups += 1;
      if (service.offline) throw new Error('offline');
      return builds[major] ?? null;
    },
    relaunch: async () => { log.push('restarted'); },
  };
  return {log, service, updates};
}

/**
 * A host written before `offeredVersion` and the version given to `beforeInstall`. Its own
 * types are spelled out: `UpdatesPlatform` is public, so this must go on compiling.
 */
function olderUpdater() {
  const {log, service, updates} = fakeUpdater();
  const older = {
    getAppVersion: (): Promise<string> => updates.getAppVersion(),
    checkForUpdate: (): Promise<UpdateCheckResult> => updates.checkForUpdate(),
    downloadAndInstall: async (upgrade?: {major: number; beforeInstall: () => Promise<void>}): Promise<boolean> => {
      await upgrade?.beforeInstall();
      log.push(`installed ${upgrade?.major}`);
      return true;
    },
    relaunch: (): Promise<void> => updates.relaunch(),
  };
  return {log, service, updates: older satisfies UpdatesPlatform};
}

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const press = async (name: string) => {
  // A notice that fades out is still there for a moment.
  const [button, ...others] = screen.getAllByRole('button', {name}).filter((el) => !el.closest('[inert]'));
  expect(others).toEqual([]);
  fireEvent.click(button);
  await flush();
};
const notice = () => [...document.querySelectorAll('[data-toast-id]:not([inert])')].map((toast) => toast.querySelector('span')!.textContent);

/** The app with Settings open or closed. Without `background` only the tab looks for updates. */
function app(updates: UpdatesPlatform, background = true) {
  const tree = (settings: boolean) => (
    <I18nProvider>
      <PlatformCapabilitiesProvider value={{updates}}>
        <ConfirmProvider>
          {background && <UpdateScheduler />}
          <ToastHost />
          {settings && <UpdatesSettings />}
        </ConfirmProvider>
      </PlatformCapabilitiesProvider>
    </I18nProvider>
  );
  const view = render(tree(true));
  return {settings: async (open: boolean) => { view.rerender(tree(open)); await flush(); }};
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  localStorage.setItem(LATEST_MAJOR_SEEN_KEY, '5.1.0');
  localStorage.setItem(MAJOR_ANNOUNCED_KEY, '5');
  resetUpdateRunnerForTests();
  resetMajorUpgradeForTests();
});
afterEach(async () => {
  cleanup();
  for (let id = 0; id < 100; id++) dismissToast(id);
  await vi.advanceTimersByTimeAsync(1000);
  vi.useRealTimers();
});

describe('a downloaded upgrade that waits for a restart', () => {
  it('is shown by the notice once Settings closes, and again at most once a day', async () => {
    const {service, updates} = fakeUpdater();
    const {settings} = app(updates);
    await flush();
    await press('Upgrade to OpenBook 5.1.0');
    expect(screen.getByTestId('major-available').textContent).toBe('OpenBook 5.0.2 is ready');
    expect(notice()).toEqual([]);

    await settings(false);
    expect(notice()).toEqual(['OpenBook 5 is ready']);
    await later(3 * DAY);
    await press('Close');
    await settings(true);
    await settings(false);
    await later(20 * 60 * 60 * 1000);
    expect(notice()).toEqual([]);

    // A day later it is back for a moment, though every check now fails.
    service.answer = {status: 'error', error: 'offline'};
    let reminders = 0;
    for (let t = 0; t < 2 * DAY; t += SCHEDULER_TICK_MS) {
      await later(SCHEDULER_TICK_MS - 5000);
      await later(5000);
      reminders += notice().length;
    }
    expect(reminders).toBe(2);
  });

  it('gives way to a security update, and stays on offer', async () => {
    const {log, service, updates} = fakeUpdater();
    const {settings} = app(updates);
    await flush();
    await press('Upgrade to OpenBook 5.1.0');
    await settings(false);
    service.answer = SECURITY;
    await later(DAY * 1.2);
    expect(log).toEqual(['closed', 'installed 4.4.1']);
    expect(notice()).toEqual(['Security update ready']);
    await settings(true);
    await press('Upgrade to OpenBook 5.1.0');
    expect(screen.getByTestId('major-available').textContent).toBe('OpenBook 5.0.2 is ready');
  });

  it.each([
    ['withdrawn', undefined, 'no longer offered', null],
    ['put back to an older one', '5.0.1', 'no longer offered', '5'],
    ['replaced by a newer one', '5.0.3', 'newer version has come out', '5'],
  ])('is not installed when this machine’s build was %s, though the list is the same', async (_, build, message, next) => {
    const {log, service, updates} = fakeUpdater();
    const {settings} = app(updates);
    await flush();
    await press('Upgrade to OpenBook 5.1.0');
    await settings(false);
    service.builds[5] = build;
    await press('Restart');
    expect(log).toEqual(['closed']);
    expect(notice()).toEqual([expect.stringContaining(message)]);
    expect(screen.queryAllByRole('button', {name: /^Upgrade to/}).find((el) => !el.closest('[inert]'))?.textContent ?? null).toBe(next && `Upgrade to OpenBook ${next}`);
    if (!next) return;
    await press('Upgrade to OpenBook 5');
    await press('Restart');
    expect(log).toEqual(['closed', 'installed 5', 'closed', 'restarted']);
  });

  it('is replaced in the notice when a newer major comes out, whose action works', async () => {
    const {log, service, updates} = fakeUpdater();
    const {settings} = app(updates);
    await flush();
    await press('Upgrade to OpenBook 5.1.0');
    await settings(false);
    service.answer = {...OFFER, latestVersion: '6.0.0', latestMajor: '6.0.0'};
    await later(DAY * 1.2);
    // Listed, but not built for this machine yet.
    expect(notice()).toEqual(['OpenBook 5 is ready']);
    service.builds[6] = '6.0.0';
    await later(DAY * 1.2);
    expect(notice()).toEqual(['A newer version has come out since your download.']);
    await press('Upgrade to OpenBook 6');
    expect(notice()).toEqual(['OpenBook 6 is ready']);
    expect(log).toEqual(['closed']);
  });

  it('looks up a changed listing once while the download is still current', async () => {
    const {service, updates} = fakeUpdater();
    const {settings} = app(updates);
    await flush();
    await press('Upgrade to OpenBook 5.1.0');
    await settings(false);
    service.answer = {...OFFER, latestVersion: '5.2.0', latestMajor: '5.2.0'};
    await later(DAY * 5);
    expect(service.lookups).toBe(1);
    expect(notice()).toEqual(['OpenBook 5 is ready']);
  });

  it('is compared by the listing on a host that cannot look up its build', async () => {
    const {log, service, updates} = olderUpdater();
    app(updates);
    await flush();
    await press('Upgrade to OpenBook 5.1.0');
    service.answer = {status: 'error', error: 'offline'};
    await press('Restart');
    expect(log).toEqual([]);
    service.answer = {...OFFER, latestVersion: '5.2.0', latestMajor: '5.2.0'};
    await press('Restart');
    expect(log).toEqual([]);
    expect(screen.getByText(/newer version has come out/)).toBeTruthy();
    await press('Upgrade to OpenBook 5.2.0');
    await press('Restart');
    expect(log).toEqual(['installed 5', 'restarted']);
  });

  it('is kept but not installed when the offer cannot be checked', async () => {
    const {log, service, updates} = fakeUpdater();
    app(updates);
    await flush();
    await press('Upgrade to OpenBook 5.1.0');
    service.offline = true;
    await press('Restart');
    expect(log).toEqual([]);
    expect(screen.getByTestId('upgrade-hint').textContent).toContain('Check your connection');
    service.offline = false;
    await press('Restart');
    expect(log).toEqual(['installed 5', 'closed', 'restarted']);
  });
});

/** What the update service says, read as the app reads it. */
const answer = (body: Record<string, unknown>) => mapUpdateCheckResponse('4.4.0', body);
const shown = () => ['update-check-result', 'update-available', 'major-available', 'install-update', 'install-major-upgrade'].map((id) => screen.queryByTestId(id)?.textContent ?? null);

describe('the update and the upgrade on offer', () => {
  beforeEach(() => localStorage.clear());

  it.each<[string, Record<string, unknown>, Array<string | null>]>([
    ['both', {latestVersion: '5.1.0', latestMajor: 5, latestForCurrentMajor: '4.4.2', offers: {update: '4.4.2', upgrade: '5.1.0'}},
      ['Last checked just now', 'Update available: 4.4.2', 'Upgrade available: 5.1.0', 'Update to OpenBook 4.4.2', 'Upgrade to OpenBook 5.1.0']],
    ['an update only', {latestVersion: '4.4.2', latestMajor: 4, latestForCurrentMajor: '4.4.2', offers: {update: '4.4.2', upgrade: null}},
      ['Last checked just now', 'Update available: 4.4.2', null, 'Update to OpenBook 4.4.2', null]],
    ['a security update', {latestVersion: '4.4.2', latestMajor: 4, latestForCurrentMajor: '4.4.2', security: {updateAvailable: true, fixedIn: '4.4.1'}, offers: {update: '4.4.2', upgrade: null}},
      ['Last checked just now', 'Security update available: 4.4.2', null, 'Update to OpenBook 4.4.2', null]],
    ['an ordinary update when the service marks none', {latestVersion: '4.4.2', latestMajor: 4, latestForCurrentMajor: '4.4.2', security: {updateAvailable: false, fixedIn: null}, offers: {update: '4.4.2', upgrade: null}},
      ['Last checked just now', 'Update available: 4.4.2', null, 'Update to OpenBook 4.4.2', null]],
    ['an ordinary update when the fix is only in the upgrade', {latestVersion: '5.1.0', latestMajor: 5, latestForCurrentMajor: '4.4.2', security: {updateAvailable: true, fixedIn: '5.1.0'}, offers: {update: '4.4.2', upgrade: '5.1.0'}},
      ['Last checked just now', 'Update available: 4.4.2', 'Upgrade available: 5.1.0', 'Update to OpenBook 4.4.2', 'Upgrade to OpenBook 5.1.0']],
    ['an upgrade only', {latestVersion: '5.1.0', latestMajor: 5, latestForCurrentMajor: '4.4.0', offers: {update: null, upgrade: '5.1.0'}},
      ['You have the latest OpenBook 4 · checked just now', null, 'Upgrade available: 5.1.0', null, 'Upgrade to OpenBook 5.1.0']],
    ['nothing new', {latestVersion: '4.4.0', latestMajor: 4, latestForCurrentMajor: '4.4.0', offers: {update: null, upgrade: null}},
      ['Up to date · checked just now', null, null, null, null]],
    ['nothing when the new releases have no build for this machine', {latestVersion: '5.1.0', latestMajor: 5, latestForCurrentMajor: '4.4.2', offers: {update: null, upgrade: null}},
      ['Up to date · checked just now', null, null, null, null]],
    ['both from a service that sends no offers', {latestVersion: '5.1.0', latestMajor: 5, latestForCurrentMajor: '4.4.2'},
      ['Last checked just now', 'Update available: 4.4.2', 'Upgrade available: 5.1.0', 'Update to OpenBook 4.4.2', 'Upgrade to OpenBook 5.1.0']],
  ])('shows %s', async (_, body, expected) => {
    const {service, updates} = fakeUpdater();
    service.answer = answer(body);
    app(updates, false);
    await flush();
    expect(shown()).toEqual(expected);
  });

  it('keeps an update on screen when a later check fails', async () => {
    const {service, updates} = fakeUpdater();
    service.answer = SECURITY;
    app(updates, false);
    await flush();
    service.answer = {status: 'error', error: 'offline'};
    await press('Check for updates');
    expect(shown().slice(0, 2)).toEqual(['Couldn’t check for updates. Last checked just now', 'Security update available: 4.4.1']);
  });

  // Listed before its build is there, and replaced since it was listed.
  it.each([['4.4.1', '4.4.2'], ['4.4.3', '4.4.2'], ['4.4.1', undefined], ['4.4.3', undefined]])('installs only the version on the button, and shows it when that is %s (fixed in %s)', async (build, fixedIn) => {
    const {log, service, updates} = fakeUpdater();
    service.answer = {...SECURITY, latestForCurrentMajor: '4.4.2', security: {updateAvailable: true, fixedIn}};
    service.builds[4] = build;
    app(updates, false);
    await flush();
    await press('Update to OpenBook 4.4.2');
    expect(log).toEqual([]);
    expect(screen.getByTestId('install-note').textContent).toBe(`OpenBook ${build} is the update you can install now.`);
    // Only one that brings the fix is called a security update.
    expect(screen.getByTestId('update-available').textContent).toBe(`${build === '4.4.1' ? 'Update' : 'Security update'} available: ${build}`);
    await press(`Update to OpenBook ${build}`);
    expect(log).toEqual([`installed ${build}`, 'restarted']);
  });

  it('does not look by itself with automatic checks off', async () => {
    const {service, updates} = fakeUpdater();
    service.answer = SECURITY;
    localStorage.setItem('updates.cadence', 'never');
    app(updates, false);
    await flush();
    expect(shown()).toEqual(['Not checked yet', null, null, null, null]);
  });
});
