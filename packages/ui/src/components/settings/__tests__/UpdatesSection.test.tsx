import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {dismissToast, ToastHost} from '@/components/ui/toast';
import UpdateScheduler from '@/components/UpdateScheduler';
import {resetMajorUpgradeForTests} from '@/lib/majorUpgrade';
import {resetUpdateRunnerForTests} from '@/lib/updateRunner';
import {LATEST_MAJOR_SEEN_KEY, MAJOR_ANNOUNCED_KEY, SCHEDULER_TICK_MS} from '@/lib/updateScheduler';
import {ConfirmProvider} from '@/providers/ConfirmProvider';
import {I18nProvider} from '@/providers/I18nProvider';
import {PlatformCapabilitiesProvider, type UpdateCheckResult, type UpdatesPlatform} from '@/providers/PlatformCapabilitiesProvider';
import {UpdatesSection} from '../UpdatesSection';

const DAY = 24 * 60 * 60 * 1000;
const OFFER: UpdateCheckResult = {status: 'up-to-date', latestVersion: '5.1.0', latestForCurrentMajor: '4.4.0', latestMajor: '5.1.0'};
const SECURITY: UpdateCheckResult = {
  ...OFFER, status: 'update-available', latestForCurrentMajor: '4.4.1', security: {updateAvailable: true, fixedIn: '4.4.1'},
};

/** An updater like the desktop's: it asks before it installs, and logs what it did. */
function fakeUpdater() {
  const log: string[] = [];
  // `builds` is what the update channel has for this machine: here not the newest 5.
  const builds: Record<number, string | undefined> = {5: '5.0.2'};
  const service = {answer: OFFER, offline: false, builds, lookups: 0};
  const updates: UpdatesPlatform = {
    getAppVersion: async () => '4.4.0',
    checkForUpdate: async () => service.answer,
    downloadAndInstall: async (upgrade) => {
      try {
        await upgrade?.beforeInstall(builds[upgrade.major]!);
        log.push(upgrade ? `installed ${upgrade.major}` : 'installed update');
        return true;
      } finally {
        if (upgrade) log.push('closed');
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

/** The app with Settings open or closed. */
function app(updates: UpdatesPlatform) {
  const tree = (settings: boolean) => (
    <I18nProvider>
      <PlatformCapabilitiesProvider value={{updates}}>
        <ConfirmProvider>
          <UpdateScheduler />
          <ToastHost />
          {settings && <UpdatesSection />}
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
    await press('Upgrade to OpenBook 5');
    expect(screen.getByTestId('major-available').textContent).toBe('OpenBook 5 is ready');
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
    await press('Upgrade to OpenBook 5');
    await settings(false);
    service.answer = SECURITY;
    await later(DAY * 1.2);
    expect(log).toEqual(['closed', 'installed update']);
    expect(notice()).toEqual(['Security update ready']);
    await settings(true);
    await press('Upgrade to OpenBook 5');
    expect(screen.getByTestId('major-available').textContent).toBe('OpenBook 5 is ready');
  });

  it.each([
    ['withdrawn', undefined, 'no longer offered', null],
    ['put back to an older one', '5.0.1', 'no longer offered', '5'],
    ['replaced by a newer one', '5.0.3', 'newer version has come out', '5'],
  ])('is not installed when this machine’s build was %s, though the list is the same', async (_, build, message, next) => {
    const {log, service, updates} = fakeUpdater();
    const {settings} = app(updates);
    await flush();
    await press('Upgrade to OpenBook 5');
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
    await press('Upgrade to OpenBook 5');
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
    await press('Upgrade to OpenBook 5');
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
    await press('Upgrade to OpenBook 5');
    service.answer = {status: 'error', error: 'offline'};
    await press('Restart');
    expect(log).toEqual([]);
    service.answer = {...OFFER, latestVersion: '5.2.0', latestMajor: '5.2.0'};
    await press('Restart');
    expect(log).toEqual([]);
    expect(screen.getByText(/newer version has come out/)).toBeTruthy();
    await press('Upgrade to OpenBook 5');
    await press('Restart');
    expect(log).toEqual(['installed 5', 'restarted']);
  });

  it('is kept but not installed when the offer cannot be checked', async () => {
    const {log, service, updates} = fakeUpdater();
    app(updates);
    await flush();
    await press('Upgrade to OpenBook 5');
    service.offline = true;
    await press('Restart');
    expect(log).toEqual([]);
    expect(screen.getByTestId('upgrade-hint').textContent).toContain('Check your connection');
    service.offline = false;
    await press('Restart');
    expect(log).toEqual(['installed 5', 'closed', 'restarted']);
  });
});
