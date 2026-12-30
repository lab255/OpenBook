import {describe, it, expect, beforeEach, afterEach, vi} from 'vitest';
import {render, cleanup, act, screen, fireEvent} from '@testing-library/react';
import type {UpdateCheckResult, UpdatesPlatform, PlatformCapabilities} from '../../providers/PlatformCapabilitiesProvider';
import {PlatformCapabilitiesProvider} from '../../providers/PlatformCapabilitiesProvider';
import {ConfirmProvider} from '../../providers/ConfirmProvider';
import {I18nProvider} from '../../providers/I18nProvider';
import {UPDATE_PREFERENCE_KEYS} from '../../lib/updatePreferences';
import {LATEST_MAJOR_SEEN_KEY, MAJOR_ANNOUNCED_KEY} from '../../lib/updateScheduler';
import {resetUpdateRunnerForTests} from '../../lib/updateRunner';
import {resetMajorUpgradeForTests, startMajorUpgrade} from '../../lib/majorUpgrade';
import {HudContext} from '../../providers/HudProvider';
import {HudDefault, type HudProps} from '../../lib/hud';
import {setPageSaveStatus} from '../../lib/pageSaveStatus';
import UpdateScheduler from '../UpdateScheduler';
import UpdatesSettings from '../settings/UpdatesSettings';
import {showToast} from '../ui/toast';

// The scheduler's observable output is toasts; mock the singleton so tests
// assert calls instead of DOM (ToastHost isn't mounted here).
vi.mock('@/components/ui/toast', () => ({showToast: vi.fn(() => 1), dismissToast: vi.fn(), isToastOpen: vi.fn(() => false)}));

const showToastMock = vi.mocked(showToast);

const SECURITY_UPDATE: UpdateCheckResult = {
  status: 'update-available',
  latestVersion: '1.72.0',
  latestForCurrentMajor: '1.72.0',
  security: {updateAvailable: true, fixedIn: '1.72.0'},
};
const PLAIN_UPDATE: UpdateCheckResult = {
  status: 'update-available',
  latestVersion: '1.72.0',
  latestForCurrentMajor: '1.72.0',
};
const NEW_MAJOR: UpdateCheckResult = {
  status: 'up-to-date',
  latestVersion: '1.69.1',
  latestForCurrentMajor: '1.69.1',
  latestMajor: '2.3.0',
};
const ADVISORY_UPDATE: UpdateCheckResult = {
  ...SECURITY_UPDATE,
  advisory: {
    id: 'cm4advisory01',
    severity: 'vulnerable',
    message: 'This version has a security flaw. Update now.',
    minSafeVersion: '1.72.0',
    affectedRange: '<1.72.0',
  },
};

function makePlatform(result: UpdateCheckResult): UpdatesPlatform & {
  check: ReturnType<typeof vi.fn>;
  install: ReturnType<typeof vi.fn>;
  relaunched: ReturnType<typeof vi.fn>;
} {
  const check = vi.fn(async () => result);
  const install = vi.fn(async () => true);
  const relaunched = vi.fn(async () => {});
  return {
    getAppVersion: async () => '1.69.1',
    checkForUpdate: check,
    downloadAndInstall: install,
    offeredVersion: async (major) => `${major}.3.0`,
    relaunch: relaunched,
    check,
    install,
    relaunched,
  };
}

function mount(updates: UpdatesPlatform | undefined, content = <UpdateScheduler />) {
  const platform: PlatformCapabilities = updates ? {updates} : {};
  return render(
    <I18nProvider>
      <PlatformCapabilitiesProvider value={platform}>
        <ConfirmProvider>
          {content}
        </ConfirmProvider>
      </PlatformCapabilitiesProvider>
    </I18nProvider>,
  );
}

/** Let the launch tick's multi-await promise chain drain (check → version →
 *  install → toast). Microtask turns only, so it also works under fake timers. */
const flush = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
};

beforeEach(() => {
  localStorage.clear();
  resetUpdateRunnerForTests();
  resetMajorUpgradeForTests();
  showToastMock.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('UpdateScheduler host', () => {
  it('leaves the shared check time untouched when another window owns the scheduler', async () => {
    const platform = makePlatform(PLAIN_UPDATE);
    mount({...platform, backgroundChecks: false});
    await flush();
    expect(platform.check).not.toHaveBeenCalled();
    expect(localStorage.getItem(UPDATE_PREFERENCE_KEYS.lastCheckAt)).toBeNull();
  });

  it('runs a launch check when never attempted and installs + toasts a plain update', async () => {
    const platform = makePlatform(PLAIN_UPDATE);
    mount(platform);
    await flush();
    expect(platform.check).toHaveBeenCalledTimes(1);
    expect(platform.install).toHaveBeenCalledTimes(1);
    expect(showToastMock).toHaveBeenCalledTimes(1);
    const toast = showToastMock.mock.calls[0][0];
    expect(toast.message).toBe('Update ready');
    expect(toast.actionLabel).toBe('Restart to update');
    // Routine updates auto-dismiss (default duration).
    expect(toast.durationMs).toBeUndefined();
  });

  it('security update → persistent toast whose action relaunches', async () => {
    const platform = makePlatform(SECURITY_UPDATE);
    mount(platform);
    await flush();
    expect(platform.install).toHaveBeenCalledTimes(1);
    const toast = showToastMock.mock.calls[0][0];
    expect(toast.message).toBe('Security update ready');
    expect(toast.durationMs).toBe(Number.POSITIVE_INFINITY);
    // No save pending → the action relaunches without a confirm dialog.
    await act(async () => {
      toast.onAction?.();
    });
    await flush();
    expect(platform.relaunched).toHaveBeenCalledTimes(1);
  });

  it('keeps the notice of an update that only its Restart installs, also after they stay', async () => {
    const platform = {...makePlatform(PLAIN_UPDATE), installsOnRelaunch: true};
    mount(platform);
    await flush();
    expect(platform.relaunched).not.toHaveBeenCalled();
    platform.relaunched.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('disk full'));
    for (const message of ['Update ready', 'Update ready', 'Couldn’t install the update. Try again.']) {
      const notice = showToastMock.mock.lastCall![0];
      expect(notice).toMatchObject({message, actionLabel: 'Restart to update', durationMs: Infinity});
      act(() => notice.onAction!());
      await flush();
    }
    expect(platform.relaunched).toHaveBeenCalledTimes(3);
  });

  it('an active advisory opens the warning instead of racing an automatic install', async () => {
    const platform = makePlatform(ADVISORY_UPDATE);
    mount(platform);
    await flush();
    expect(screen.getByRole('alertdialog', {name: 'Security warning'})).toBeTruthy();
    expect(platform.install).not.toHaveBeenCalled();
    expect(showToastMock).not.toHaveBeenCalled();
  });

  it('security-only ON: a non-security update is checked but NOT acted on', async () => {
    localStorage.setItem(UPDATE_PREFERENCE_KEYS.securityOnly, 'true');
    const platform = makePlatform(PLAIN_UPDATE);
    mount(platform);
    await flush();
    expect(platform.check).toHaveBeenCalledTimes(1); // the check itself still runs
    expect(platform.install).not.toHaveBeenCalled();
    expect(showToastMock).not.toHaveBeenCalled();
  });

  it('security-only ON: a security update still installs with a persistent toast', async () => {
    localStorage.setItem(UPDATE_PREFERENCE_KEYS.securityOnly, 'true');
    const platform = makePlatform(SECURITY_UPDATE);
    mount(platform);
    await flush();
    expect(platform.install).toHaveBeenCalledTimes(1);
    expect(showToastMock.mock.calls[0][0].durationMs).toBe(Number.POSITIVE_INFINITY);
  });

  it('cadence never → zero checkForUpdate calls, ever', async () => {
    localStorage.setItem(UPDATE_PREFERENCE_KEYS.cadence, 'never');
    vi.useFakeTimers();
    const platform = makePlatform(SECURITY_UPDATE);
    mount(platform);
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000); // 8 ticks
    });
    expect(platform.check).not.toHaveBeenCalled();
    expect(platform.install).not.toHaveBeenCalled();
    expect(showToastMock).not.toHaveBeenCalled();
  });

  it('a fresh lastCheckAt throttles the launch tick (no check yet)', async () => {
    localStorage.setItem(UPDATE_PREFERENCE_KEYS.lastCheckAt, String(Date.now() - 60 * 1000));
    const platform = makePlatform(PLAIN_UPDATE);
    mount(platform);
    await flush();
    expect(platform.check).not.toHaveBeenCalled();
  });

  describe('a check from the open tab', () => {
    it('installs nothing and does not put off a security fix that is due soon', async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, 'random').mockReturnValue(0.5); // due after exactly a week
      const last = String(Date.now() - 6.5 * 24 * 60 * 60 * 1000);
      localStorage.setItem(UPDATE_PREFERENCE_KEYS.cadence, 'weekly');
      localStorage.setItem(UPDATE_PREFERENCE_KEYS.lastCheckAt, last);
      const platform = makePlatform(SECURITY_UPDATE);
      const quit = vi.fn();
      platform.install.mockImplementation(() => { quit(); return new Promise(() => {}); });
      try {
        mount(platform, <><UpdateScheduler /><UpdatesSettings /></>);
        await flush();
        expect(platform.check).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByTestId('check-for-updates'));
        await flush();
        expect(platform.check).toHaveBeenCalledTimes(2);
        await act(async () => { await vi.advanceTimersByTimeAsync(11.5 * 60 * 60 * 1000); });
        expect(quit).not.toHaveBeenCalled();
        expect(localStorage.getItem(UPDATE_PREFERENCE_KEYS.lastCheckAt)).toBe(last);
        await act(async () => { await vi.advanceTimersByTimeAsync(60 * 60 * 1000); });
        expect(quit).toHaveBeenCalledTimes(1);
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('is not repeated each time the tab opens after a failure', async () => {
      localStorage.setItem(UPDATE_PREFERENCE_KEYS.lastCheckAt, String(Date.now()));
      const platform = makePlatform({status: 'error', error: 'offline'});
      for (let i = 0; i < 3; i++) {
        mount(platform, <UpdatesSettings />);
        await flush();
        expect(screen.getByTestId('update-check-result').textContent).toContain('Couldn’t check');
        cleanup();
      }
      expect(platform.check).toHaveBeenCalledTimes(1);
    });
  });

  it('a new major is announced once — and never again on later checks', async () => {
    const platform = makePlatform(NEW_MAJOR);
    const hud = structuredClone(HudDefault);
    const setHud = (next: HudProps | ((draft: HudProps) => HudProps)) => { if (typeof next === 'function') next(hud); };
    mount(platform, <HudContext.Provider value={{hud, setHud}}><UpdateScheduler /></HudContext.Provider>);
    await flush();
    expect(platform.install).not.toHaveBeenCalled(); // majors never auto-install
    expect(showToastMock).toHaveBeenCalledTimes(1);
    expect(showToastMock.mock.calls[0][0].message).toBe('OpenBook 2.x is available');
    expect(localStorage.getItem(MAJOR_ANNOUNCED_KEY)).toBe('2');
    // The shared runner also recorded the major durably — the Updates section
    // reads this to show "2.x is available" for anyone who missed the toast.
    expect(localStorage.getItem(LATEST_MAJOR_SEEN_KEY)).toBe('2.3.0');

    const toast = showToastMock.mock.calls[0][0];
    // The notice opens the tab, which has the exact versions and starts the upgrade.
    expect(toast.actionLabel).toBe('Show');
    act(() => toast.onAction!());
    expect(hud.settings).toMatchObject({open: true, tab: 'updates'});
    expect(platform.install).not.toHaveBeenCalled();
    act(() => void startMajorUpgrade(platform, 2, async () => true));
    await flush();
    expect(platform.install).toHaveBeenCalledWith(expect.objectContaining({major: 2}));
    // The download may end while someone is working, so it asks and stays up.
    expect(platform.relaunched).not.toHaveBeenCalled();
    const ready = showToastMock.mock.lastCall![0];
    expect(ready).toMatchObject({message: 'OpenBook 2 is ready', actionLabel: 'Restart', durationMs: Infinity});
    act(() => ready.onAction!());
    await flush();
    expect(platform.relaunched).toHaveBeenCalledTimes(1);

    expect(platform.check).toHaveBeenCalledTimes(2); // launch and explicit refresh

    // A later stale-again check sees the same major: no second announcement.
    cleanup();
    resetUpdateRunnerForTests();
    localStorage.removeItem(UPDATE_PREFERENCE_KEYS.lastCheckAt);
    showToastMock.mockClear();
    mount(platform);
    await flush();
    expect(platform.check).toHaveBeenCalledTimes(3);
    expect(showToastMock).not.toHaveBeenCalled();
  });

  it('Settings requests the displayed major and explains an unavailable upgrade without restarting', async () => {
    localStorage.setItem(LATEST_MAJOR_SEEN_KEY, '2.3.0');
    const platform = makePlatform(NEW_MAJOR);
    platform.install.mockResolvedValue(false);
    mount(platform, <UpdatesSettings />);
    await flush();
    expect(platform.install).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name: 'Upgrade to OpenBook 2.3.0'}));
    await flush();
    expect(platform.install).toHaveBeenCalledWith(expect.objectContaining({major: 2}));
    expect(platform.relaunched).not.toHaveBeenCalled();
    expect(screen.getByTestId('install-note').textContent).toContain('isn’t available');
  });

  it('Settings installs only after Restart, and keeps it when unsaved work declines it', async () => {
    localStorage.setItem(LATEST_MAJOR_SEEN_KEY, '2.3.0');
    const platform = makePlatform(NEW_MAJOR);
    const installed = vi.fn();
    platform.install.mockImplementation(async (upgrade: {beforeInstall: (version: string) => Promise<void>}) => {
      await upgrade.beforeInstall('2.3.0');
      installed();
      return true;
    });
    const press = async (name: string) => {
      fireEvent.click(screen.getByRole('button', {name}));
      await flush();
    };
    setPageSaveStatus('editing', 'save failed');
    try {
      const view = mount(platform, <UpdatesSettings />);
      await flush();
      await press('Upgrade to OpenBook 2.3.0');
      expect(screen.getByText('Restart to finish the upgrade.')).toBeTruthy();
      await press('Restart');
      expect(screen.getByRole('dialog', {name: 'Restart now?'})).toBeTruthy();
      await press('Cancel');
      expect(installed).not.toHaveBeenCalled();
      // Still there after Settings closes and opens again.
      view.unmount();
      mount(platform, <UpdatesSettings />);
      await flush();
      setPageSaveStatus('editing', null);
      await press('Restart');
      expect(installed).toHaveBeenCalledOnce();
      expect(platform.relaunched).toHaveBeenCalledOnce();
    } finally {
      setPageSaveStatus('editing', null);
    }
  });

  it('a background check error is silent (no toast), attempt stamped', async () => {
    const platform = makePlatform({status: 'error', error: 'offline'});
    mount(platform);
    await flush();
    expect(platform.check).toHaveBeenCalledTimes(1);
    expect(showToastMock).not.toHaveBeenCalled();
    expect(localStorage.getItem(UPDATE_PREFERENCE_KEYS.lastCheckAt)).not.toBeNull();
  });

  it.each([PLAIN_UPDATE, NEW_MAJOR])('offers a retry when settings could not be saved (%#)', async (offer) => {
    const platform = makePlatform(offer);
    platform.install.mockRejectedValueOnce(new Error('OPENBOOK_SETTINGS_SAVE_FAILED'));
    mount(platform);
    await flush();
    if (offer === NEW_MAJOR) {
      act(() => void startMajorUpgrade(platform, 2, async () => true));
      await flush();
    }
    const retry = showToastMock.mock.lastCall![0];
    expect(retry.message).toContain('couldn’t save your settings');
    expect(retry.actionLabel).toBe('Retry');
    expect(platform.relaunched).not.toHaveBeenCalled();
    act(() => retry.onAction!());
    await flush();
    expect(platform.install).toHaveBeenCalledTimes(2);
  });

  it('a failed download is silent — no "ready" toast', async () => {
    const platform = makePlatform(PLAIN_UPDATE);
    platform.install.mockRejectedValueOnce(new Error('signature'));
    mount(platform);
    await flush();
    expect(platform.install).toHaveBeenCalledTimes(1);
    expect(showToastMock).not.toHaveBeenCalled();
  });

  it('a no-op download (204 → nothing staged) shows no "ready" toast', async () => {
    const platform = makePlatform(PLAIN_UPDATE);
    // The informational check found an update, but the signed manifest staged
    // nothing (already current for this platform) → false. No restart to offer.
    platform.install.mockResolvedValueOnce(false);
    mount(platform);
    await flush();
    expect(platform.install).toHaveBeenCalledTimes(1);
    expect(showToastMock).not.toHaveBeenCalled();
  });

  it('does nothing without the updates capability', async () => {
    mount(undefined);
    await flush();
    expect(showToastMock).not.toHaveBeenCalled();
  });
});
