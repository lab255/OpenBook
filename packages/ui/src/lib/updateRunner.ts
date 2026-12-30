/**
 * The single-flight update pipeline shared by the Settings "Check for updates"
 * button and the background scheduler. Module-singleton promises (one app, one
 * update platform) guarantee that however the two callers interleave, at most
 * one `checkForUpdate` and at most one `downloadAndInstall` is ever in flight —
 * a background tick landing mid-manual-check (or vice versa) just joins the
 * running call instead of doubling it.
 *
 * `lastCheckSuccessAt` is stamped here when a check completed (what Settings shows as
 * "Last checked"). `lastCheckAt`, the background timer, belongs to the scheduler: only a
 * check that it acts on may move it, or looking for updates would put off installing them.
 */

import {t} from '../i18n';
import type {useConfirm} from '../providers/ConfirmProvider';
import {anyPageSavePending, pageSaveStatusVersion} from './pageSaveStatus';
import {semverMajor} from './updateCheck';
import type {UpdateCheckResult, UpdatesPlatform} from '../providers/PlatformCapabilitiesProvider';
import {setUpdateLastCheckSuccessAt} from './updatePreferences';
import {setLatestMajorSeen} from './updateScheduler';

export function installErrorKey(error: unknown) {
  if (error instanceof Error && error.message === 'OPENBOOK_UPDATE_IN_MAIN') return 'updates.inMainWindow';
  return isSettingsSaveError(error) ? 'updates.settingsSaveError' : 'updates.installError';
}

export function isSettingsSaveError(error: unknown): boolean {
  return error instanceof Error && error.message === 'OPENBOOK_SETTINGS_SAVE_FAILED';
}

let checkInFlight: Promise<UpdateCheckResult> | null = null;
/** `version` settles once its download begins, or without one when the work ends. */
let installInFlight: {major?: number; work: Promise<boolean>; version: Promise<string | undefined>} | null = null;
let stagedMajor: number | undefined;
/** The update within this major that a restart will apply. */
let stagedVersion: string | undefined;
let failedAt = Number.NEGATIVE_INFINITY;
let lastCheckResult: UpdateCheckResult | null = null;
const checkResultListeners = new Set<(result: UpdateCheckResult) => void>();

/** Observe completed shared checks (manual and background) from one app host. */
export function subscribeUpdateCheckResults(listener: (result: UpdateCheckResult) => void): () => void {
  checkResultListeners.add(listener);
  if (lastCheckResult) listener(lastCheckResult);
  return () => checkResultListeners.delete(listener);
}

/** Whether the last check failed moments ago, so it isn't worth asking again unasked. */
export const checkFailedRecently = (): boolean => Date.now() - failedAt < 5 * 60 * 1000;

/** The signed channel has `version` instead of the one that was chosen. Nothing was installed. */
export class UpdateChanged extends Error {
  constructor(readonly version: string) {
    super(`the available update is ${version}`);
  }
}

/**
 * Run (or join) the update check. Never rejects — `checkForUpdate` promises
 * not to, and a broken implementation is normalized to `{status: 'error'}`.
 * Concurrent callers share one platform call.
 */
export function runUpdateCheck(updates: UpdatesPlatform): Promise<UpdateCheckResult> {
  if (checkInFlight) return checkInFlight;
  checkInFlight = (async (): Promise<UpdateCheckResult> => {
    let result: UpdateCheckResult;
    try {
      result = await updates.checkForUpdate();
    } catch (e) {
      // The contract says checkForUpdate never rejects; belt-and-braces anyway.
      result = {status: 'error', error: e instanceof Error ? e.message : String(e)};
    }
    const now = Date.now();
    failedAt = result.status === 'error' ? now : Number.NEGATIVE_INFINITY;
    if (result.status !== 'error') {
      setUpdateLastCheckSuccessAt(now);
      // Record (or clear) the newest major the server reported, so the
      // Updates section can surface "N.x is available" durably between
      // checks — the once-per-major toast alone is missable.
      setLatestMajorSeen(result.latestMajor ?? null);
    }
    // Notify after durable check bookkeeping, before joined callers resume.
    // One faulty UI observer must not alter the never-reject check contract.
    lastCheckResult = result;
    for (const listener of checkResultListeners) {
      try {
        listener(result);
      } catch (e) {
        console.error('OpenBook: update result listener failed:', e);
      }
    }
    return result;
  })().finally(() => {
    checkInFlight = null;
  });
  return checkInFlight;
}

/**
 * Run (or join) the download+stage step. Resolves `true` when an update was
 * actually staged (a relaunch will apply it) and `false` on the no-op path
 * (manifest 204 → already current) — callers gate the relaunch / "ready" toast
 * on that so a no-op never triggers a pointless restart. Unlike the check,
 * failures REJECT (per the `downloadAndInstall` contract) — every joined caller
 * sees the same rejection and owns its own surface (the scheduler stays silent,
 * Settings shows an inline error). A later call after settle starts fresh.
 *
 * With `expected`, exactly that version within this major is staged, or nothing: it
 * rejects with {@link UpdateChanged} when the signed channel has another one.
 */
export async function runDownloadAndInstall(
  updates: UpdatesPlatform,
  upgrade?: Parameters<UpdatesPlatform['downloadAndInstall']>[0],
  expected?: string,
): Promise<boolean> {
  const major = upgrade?.major;
  // Do not let a background patch satisfy an explicit upgrade or overwrite
  // one that is waiting for restart. Only identical requests share results.
  while (installInFlight) {
    const running = installInFlight;
    if (running.major !== major) {
      if (major === undefined) return false;
      await running.work.catch(() => false);
    } else if (expected === undefined) {
      try {
        return await running.work;
      } catch (error) {
        // It was for one version only. This one takes what there is.
        if (!(error instanceof UpdateChanged)) throw error;
      }
    } else {
      const version = await running.version;
      if (version === expected) return running.work;
      if (version !== undefined && installInFlight === running) throw new UpdateChanged(version);
      await running.work.catch(() => false);
    }
  }
  if (stagedMajor !== undefined) return stagedMajor === major;
  if (expected !== undefined && expected === stagedVersion) return true;

  let tell!: (version?: string) => void;
  const version = new Promise<string | undefined>((resolve) => { tell = resolve; });
  const stage = async (): Promise<boolean> => {
    if (upgrade) {
      const staged = await updates.downloadAndInstall(upgrade);
      if (staged) stagedMajor = major;
      return staged;
    }
    let offered: string | undefined;
    const staged = await updates.downloadAndInstall(undefined, (found) => {
      offered = found;
      const wanted = found !== stagedVersion && (expected === undefined || found === expected);
      if (wanted) tell(found);
      return wanted;
    });
    if (staged) stagedVersion = offered;
    else if (offered !== undefined && offered === stagedVersion && expected === undefined) return true;
    else if (offered !== undefined && expected !== undefined && offered !== expected) throw new UpdateChanged(offered);
    return staged;
  };
  const work = stage().finally(() => {
    installInFlight = null;
    tell();
  });
  installInFlight = {major, work, version};
  return work;
}

// An installer can quit the app itself (Windows). Check after the potentially
// long download, before installation. Cancellation is distinct from a 204.
export class UpgradeCancelled extends Error {}

let upgradeActive = false;

/** Follows the upgrade, and lets the person choose when to restart. Without it, the
 *  upgrade goes straight on. */
interface UpgradeSteps {
  /** The major is settled and its download begins. */
  downloading: (major: number) => void;
  /** The download of `version` is ready; settles once they choose to restart. Rejects with
   *  {@link UpgradeCancelled} to drop it. */
  ask: (version?: string) => Promise<void>;
  /** They chose, and nothing unsaved is in the way. */
  agreed: () => void;
  /** The new version has replaced the old one on disk; only a restart is left. */
  installed: () => void;
}

export async function runMajorUpgrade(updates: UpdatesPlatform, major: number, confirm: ReturnType<typeof useConfirm>, steps?: UpgradeSteps) {
  // The toast and Settings can both be visible. Only one owns the prompts.
  if (upgradeActive) return null;
  upgradeActive = true;
  try {
    // A remembered offer may be several releases old. A click on one major
    // does not authorize a different one, even when the new build is signed.
    const result = await runUpdateCheck(updates);
    const latest = result.latestMajor && semverMajor(result.latestMajor);
    if (latest && latest > major) {
      if (!await confirm({
        title: t('updates.majorAvailable', {major: latest}),
        description: t('updates.upgradeNewer', {major}),
        confirmText: t('updates.upgradeAction', {major: latest}),
        cancelText: t('common.cancel'),
      })) return null;
      major = latest;
    }

    let approvedVersion: number | undefined;
    const guardRestart = async () => {
      if (updates.savesBeforeRestart || !anyPageSavePending() || approvedVersion === pageSaveStatusVersion()) return;
      if (!await confirm({
        title: t('updates.restartConfirmTitle'),
        description: t('updates.restartConfirmBody'),
        confirmText: t('updates.restartConfirmAction'),
        destructive: true,
      })) throw new UpgradeCancelled();
      approvedVersion = pageSaveStatusVersion();
    };

    // Asked before the install, not after: the Windows installer quits the app, and
    // elsewhere it replaces the bundle that a running app still starts its service from.
    let asked = false;
    const agreeToRestart = async (version?: string) => {
      for (;;) {
        if (steps && !asked) {
          await steps.ask(version);
          asked = true;
        }
        try {
          await guardRestart();
          steps?.agreed();
          return;
        } catch (error) {
          // Keeping the unsaved work declines this restart, not the upgrade.
          if (!steps || !(error instanceof UpgradeCancelled)) throw error;
          asked = false;
        }
      }
    };

    steps?.downloading(major);
    const staged = await runDownloadAndInstall(updates, {major, beforeInstall: agreeToRestart});
    // On macOS and Linux the editor stays live during bundle replacement.
    if (staged) {
      steps?.installed();
      await agreeToRestart();
    }
    return staged;
  } catch (error) {
    if (error instanceof UpgradeCancelled) return null;
    throw error;
  } finally {
    upgradeActive = false;
  }
}

/** Test-only: forget any in-flight promises (isolate unit tests). */
export function resetUpdateRunnerForTests(): void {
  upgradeActive = false;
  checkInFlight = null;
  stagedMajor = undefined;
  stagedVersion = undefined;
  failedAt = Number.NEGATIVE_INFINITY;
  installInFlight = null;
  lastCheckResult = null;
  checkResultListeners.clear();
}
