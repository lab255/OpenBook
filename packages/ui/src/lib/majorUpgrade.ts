/**
 * The one major upgrade in progress, shared by the notice and Settings. Either can start
 * it, both show how far it is, and it never restarts the app by itself: the download can
 * take minutes, so it ends by asking, and waits for as long as it takes.
 *
 * It may wait for days, so it gives way to a security update, and it is only installed
 * while the update service still offers that same version.
 */
import type {useConfirm} from '../providers/ConfirmProvider';
import type {UpdateCheckResult, UpdatesPlatform} from '../providers/PlatformCapabilitiesProvider';
import {semverMajor} from './updateCheck';
import {runDownloadAndInstall, runMajorUpgrade, runUpdateCheck, subscribeUpdateCheckResults, UpgradeCancelled} from './updateRunner';
import {getLatestMajorSeen} from './updateScheduler';

export type MajorUpgrade =
  | {major: number; phase: 'checking' | 'downloading' | 'rechecking' | 'installing' | 'unavailable' | 'failed'}
  /** Waits for {@link restartToUpgrade}. `unchecked`: the last try couldn't reach the service. */
  | {major: number; phase: 'ready'; unchecked?: boolean}
  /** The download is no longer on offer and was dropped. `major` is what is offered now. */
  | {major: number | null; phase: 'withdrawn'};

let current: MajorUpgrade | null = null;
let work: Promise<void> | null = null;
let restart: (() => void) | null = null;
/** Ends the wait for Restart and drops the download. Null once it is installed. */
let drop: (() => void) | null = null;
/** Set while an upgrade is to be dropped, which a download in progress does as it ends. */
let dropping = false;
let installed = false;
const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach((listener) => listener());

function set(next: MajorUpgrade | null): void {
  if (next?.phase === 'installing' && current?.phase === 'installing') return;
  current = next;
  notify();
}

export const majorUpgrade = (): MajorUpgrade | null => current;

export function subscribeMajorUpgrade(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const ENDED: ReadonlyArray<MajorUpgrade['phase']> = ['unavailable', 'failed', 'withdrawn'];
/** Whether it is under way, rather than ended or never begun. */
export const isUpgrading = (upgrade: MajorUpgrade | null): boolean => !!upgrade && !ENDED.includes(upgrade.phase);

/** What to say while there is something to wait for. */
export const UPGRADE_PROGRESS: Partial<Record<MajorUpgrade['phase'], 'updates.checking' | 'updates.downloading' | 'updates.installing'>> = {
  checking: 'updates.checking',
  rechecking: 'updates.checking',
  downloading: 'updates.downloading',
  installing: 'updates.installing',
};

export function startMajorUpgrade(updates: UpdatesPlatform, major: number, confirm: ReturnType<typeof useConfirm>): Promise<void> {
  // One that is being dropped still shows as waiting until its download is closed.
  if (work) return dropping ? work.then(() => startMajorUpgrade(updates, major, confirm)) : work;
  const run = upgrade(updates, major, confirm).finally(() => {
    if (work === run) work = null;
  });
  work = run;
  return run;
}

async function upgrade(updates: UpdatesPlatform, major: number, confirm: ReturnType<typeof useConfirm>): Promise<void> {
  dropping = false;
  installed = false;
  let offered: string | null = null;
  let withdrawnFor: string | null | undefined;

  const isWithdrawn = (result: UpdateCheckResult): boolean => {
    if (result.status === 'error' || (result.latestMajor ?? null) === offered) return false;
    withdrawnFor = result.latestMajor ?? null;
    dropping = true;
    return true;
  };

  const ask = async (): Promise<void> => {
    for (let unchecked = false; ; unchecked = true) {
      let stop = (): void => {};
      const chosen = new Promise<void>((resolve, reject) => {
        restart = resolve;
        if (installed) return;
        drop = () => reject(new UpgradeCancelled());
        // Any check can find that the offer changed, and the last one may already have.
        stop = subscribeUpdateCheckResults((result) => {
          if (isWithdrawn(result)) drop?.();
        });
        if (dropping) drop();
      });
      if (!dropping) set({major, phase: 'ready', unchecked});
      try {
        await chosen;
      } finally {
        stop();
        restart = null;
        drop = null;
      }
      if (installed) return;
      set({major, phase: 'rechecking'});
      const result = await runUpdateCheck(updates);
      if (isWithdrawn(result) || dropping) throw new UpgradeCancelled();
      // Without an answer it stays downloaded but isn't installed: a withdrawn major may
      // be one that harms data, and there is no way back from it.
      if (result.status !== 'error') return;
    }
  };

  set({major, phase: 'checking'});
  try {
    const staged = await runMajorUpgrade(updates, major, confirm, {
      downloading: (chosen) => {
        major = chosen;
        offered = getLatestMajorSeen();
        if (dropping) throw new UpgradeCancelled();
        set({major, phase: 'downloading'});
      },
      ask,
      agreed: () => set({major, phase: 'installing'}),
      installed: () => { installed = true; },
    });
    if (staged) {
      await updates.relaunch(); // on desktop the process ends here
    } else if (withdrawnFor !== undefined) {
      const next = withdrawnFor === null ? null : semverMajor(withdrawnFor);
      const running = semverMajor(await updates.getAppVersion());
      set({major: next !== null && running !== null && next > running ? next : null, phase: 'withdrawn'});
    } else {
      set(staged === null ? null : {major, phase: 'unavailable'});
    }
  } catch (error) {
    console.error('OpenBook: upgrade failed:', error);
    set({major, phase: 'failed'});
  }
}

/** The person chose to restart. */
export function restartToUpgrade(): void {
  restart?.();
}

/** Once a check has dropped an upgrade, waits until its download is closed. */
export async function upgradeSettled(): Promise<void> {
  if (dropping) await work;
}

/**
 * Stage a security update for the running major. An upgrade that only waits for a restart
 * is dropped first, or it would hold the fix back; it stays on offer. One that is being
 * downloaded is dropped when that ends, and one that is being installed goes ahead.
 */
export async function runSecurityUpdate(updates: UpdatesPlatform): Promise<boolean> {
  if (work && !installed && current?.phase !== 'installing') {
    dropping = true;
    drop?.();
    await work;
  }
  return runDownloadAndInstall(updates);
}

/** A new check supersedes how the last try ended. */
export function clearEndedUpgrade(): void {
  if (current && !isUpgrading(current)) set(null);
}

let shownInSettings = 0;
/** While Settings shows the upgrade, the notice stays out of its way, and it comes back
 *  when Settings closes. */
export function showUpgradeInSettings(): () => void {
  shownInSettings += 1;
  notify();
  return () => {
    shownInSettings -= 1;
    notify();
  };
}
export const isUpgradeInSettings = (): boolean => shownInSettings > 0;

/** Test-only. */
export function resetMajorUpgradeForTests(): void {
  dropping = true;
  drop?.();
  current = null;
  work = null;
}
