/**
 * The desktop implementation of `PlatformCapabilities.updates` (OB-342): version
 * surface + update check + download/relaunch, wrapping the Tauri v2 updater.
 *
 * Config-vs-JS asymmetry (intentional, security-relevant): there are TWO
 * endpoints in play and they resolve differently.
 *  - `checkForUpdate()` (here, JS) calls the account *check* route — purely
 *    informational ("is there something newer / a security fix?"). It honors
 *    the `resolveAccountUrl()` localStorage override (`openbook.accountUrl`),
 *    so dev / self-host setups can point the check at their own account
 *    service.
 *  - `downloadAndInstall()` goes through the Rust updater plugin, whose
 *    *manifest* endpoint and minisign pubkey are pinned in `tauri.conf.json`
 *    and compiled into the binary. That pair is the supply-chain trust anchor:
 *    no localStorage value can redirect where installs come from or what key
 *    they must verify against.
 *
 * On Windows an update is only downloaded until relaunch(), because installing ends the app.
 */

import {getVersion} from '@tauri-apps/api/app';
import {getCurrentWindow} from '@tauri-apps/api/window';
import {invoke} from '@tauri-apps/api/core';
import {check} from '@tauri-apps/plugin-updater';
import {checkForUpdateViaAccount, UpgradeCancelled, type UpdateCheckResult, type UpdatesPlatform} from '@book.dev/ui';

/** What the Rust `update_target` command reports: the compile-time build
 *  target in the check API's vocabulary (`darwin`/`linux`/`windows` +
 *  `aarch64`/`x86_64`). Compile-time, so an Intel build under Rosetta keeps
 *  asking for (and receiving) x86_64 updates. */
interface UpdateTarget {
  target: string;
  arch: string;
}

type Update = NonNullable<Awaited<ReturnType<typeof check>>>;

async function release(update: Update): Promise<void> {
  // Releasing the native handle must not mask the outcome.
  try { await update.close(); } catch (error) {
    console.debug('OpenBook: updater cleanup failed:', error);
  }
}

/** What the pinned manifest gives this machine, or null if there is nothing to install. */
async function findUpdate(upgradeMajor?: number, options?: {timeout: number}): Promise<Update | null> {
  const update = upgradeMajor === undefined
    ? await check()
    : await check({...options, headers: {'X-OpenBook-Upgrade-Major': String(upgradeMajor)}});
  if (!update) return null;
  // An older service can ignore the header and return a minor. Also
  // reject unsolicited major jumps, even from a signed manifest.
  const current = Number(update.currentVersion.split('.')[0]);
  const offered = Number(update.version.split('.')[0]);
  if (
    !update.version.includes('-') &&
    (upgradeMajor === undefined || upgradeMajor > current) &&
    offered === (upgradeMajor ?? current)
  ) return update;
  await release(update);
  return null;
}

const WAITING_KEY = 'updates.waiting';

/** Notes that an update waits for a restart. Only a hint: full storage must not stop the update. */
function noteWaiting(version: string): void {
  try { localStorage.setItem(WAITING_KEY, version); } catch { /* the next check is just not sooner */ }
}

/** If the app was closed while an update waited, that update is gone. Look again now, not
 *  when the next check is due. Other windows leave this to the main one. */
function lookAgainIfClosed(): void {
  try {
    if (!localStorage.getItem(WAITING_KEY) || getCurrentWindow().label !== 'main') return;
    localStorage.removeItem(WAITING_KEY);
    localStorage.removeItem('updates.lastCheckAt');
  } catch { /* the next check comes when it is due */ }
}

/** `Required`: this app always checks the exact build before it installs an upgrade. */
export function createDesktopUpdates(): Required<UpdatesPlatform> {
  // The Windows installer ends the app itself, so nothing may start it but the person. The
  // plugin keeps a download in memory, and writes and starts the installer only on install().
  const installerQuits = /Windows/i.test(navigator.userAgent);
  /** On Windows: the downloaded update within this major, for relaunch() to install. */
  let waiting: Update | null = null;
  if (installerQuits) lookAgainIfClosed();
  return {
    installsOnRelaunch: installerQuits,

    // The cadence timestamp is shared across windows. Only the Mac writer
    // can complete a marked install, and the mark arrives after the check.
    backgroundChecks: typeof window === 'undefined' || !('__OPENBOOK_MAC_BRIDGE__' in window)
      || getCurrentWindow().label === 'main',
    getAppVersion: () => getVersion(),

    // Never rejects: any failure to assemble params or reach the account
    // service resolves as {status: 'error'} (see UpdateCheckResult).
    checkForUpdate: async (): Promise<UpdateCheckResult> => {
      try {
        const [version, build] = await Promise.all([getVersion(), invoke<UpdateTarget>('update_target')]);
        return await checkForUpdateViaAccount({version, target: build.target, arch: build.arch});
      } catch (e) {
        return {status: 'error', error: e instanceof Error ? e.message : String(e)};
      }
    },

    // Only an explicit upgrade adds a header to the pinned manifest request. The
    // plugin's check() returns null when the manifest says we're current (its
    // 204 path) — that's a successful no-op (→ false), not an error, and the
    // caller must not relaunch on it. A staged update returns true. Download/
    // signature failures reject, per the contract; callers own that surface.
    downloadAndInstall: async (upgrade, accept): Promise<boolean> => {
      const update = await findUpdate(upgrade?.major);
      if (!update) return false;
      try {
        if (accept && !accept(update.version)) return false;
        // Only this exact opt-in on the pinned manifest changes installation.
        // For major upgrades beforeInstall waits for Restart and pending edits.
        const handoff = update.rawJson?.openbookMacBundleId === 'pub.book.open'
          && (await invoke<UpdateTarget>('update_target')).target === 'darwin';
        if (handoff && getCurrentWindow().label !== 'main') {
          await invoke('focus_update_window').catch(() => undefined);
          throw new Error('OPENBOOK_UPDATE_IN_MAIN');
        }
        if (installerQuits && !upgrade) {
          await update.download();
          const older = waiting;
          waiting = update;
          noteWaiting(update.version);
          if (older) await release(older);
        } else if (upgrade || handoff) {
          await update.download();
          await upgrade?.beforeInstall(update.version);
          if (handoff) {
            const ready = await import('./storageBridge')
              .then(({prepareSettingsHandoff}) => prepareSettingsHandoff())
              .catch(() => false);
            if (!ready) throw new Error('OPENBOOK_SETTINGS_SAVE_FAILED');
          }
          if (installerQuits && !await invoke<boolean>('save_before_install')) throw new UpgradeCancelled();
          await update.install();
        } else {
          await update.downloadAndInstall();
        }
        return true;
      } finally {
        if (waiting !== update) await release(update);
      }
    },

    offeredVersion: async (major) => {
      const update = await findUpdate(major, {timeout: 15_000});
      if (!update) return null;
      await release(update);
      return update.version;
    },

    // The host saves in every window first, and asks there if it can't.
    savesBeforeRestart: true,
    relaunch: async () => {
      const chosen = waiting;
      if (!chosen) return invoke('restart_app');
      // A newer download can take its place while a save question is open. That one asks for itself.
      if (await invoke<boolean>('save_before_install') && waiting === chosen) await chosen.install(); // the process ends here
    },
  };
}
