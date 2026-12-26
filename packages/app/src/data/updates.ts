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
 */

import {getVersion} from '@tauri-apps/api/app';
import {invoke} from '@tauri-apps/api/core';
import {check} from '@tauri-apps/plugin-updater';
import {relaunch} from '@tauri-apps/plugin-process';
import {checkForUpdateViaAccount, type UpdateCheckResult, type UpdatesPlatform} from '@book.dev/ui';

/** What the Rust `update_target` command reports: the compile-time build
 *  target in the check API's vocabulary (`darwin`/`linux`/`windows` +
 *  `aarch64`/`x86_64`). Compile-time, so an Intel build under Rosetta keeps
 *  asking for (and receiving) x86_64 updates. */
interface UpdateTarget {
  target: string;
  arch: string;
}

export function createDesktopUpdates(): UpdatesPlatform {
  return {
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
    downloadAndInstall: async (upgrade): Promise<boolean> => {
      const upgradeMajor = upgrade?.major;
      const update = upgradeMajor === undefined
        ? await check()
        : await check({headers: {'X-OpenBook-Upgrade-Major': String(upgradeMajor)}});
      if (!update) return false;
      try {
        // An older service can ignore the header and return a minor. Also
        // reject unsolicited major jumps, even from a signed manifest.
        if (update.version.includes('-')) return false;
        const current = Number(update.currentVersion.split('.')[0]);
        const offered = Number(update.version.split('.')[0]);
        if (upgradeMajor !== undefined && !(upgradeMajor > current)) return false;
        if (offered !== (upgradeMajor ?? current)) return false;
        if (upgrade) {
          await update.download();
          await upgrade.beforeInstall();
          await update.install();
        } else {
          await update.downloadAndInstall();
        }
        return true;
      } finally {
        // Releasing the native handle must not mask the install outcome.
        try { await update.close(); } catch (error) {
          console.debug('OpenBook: updater cleanup failed:', error);
        }
      }
    },

    // Apply a staged update by relaunching (tauri-plugin-process).
    relaunch: () => relaunch(),
  };
}
