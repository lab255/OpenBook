/**
 * The one major upgrade in progress, shared by the notice and Settings. Either can start
 * it, both show how far it is, and it never restarts the app by itself: the download can
 * take minutes, so it ends by asking, and waits for as long as it takes.
 *
 * It may wait for days, so it gives way to a security update, and it is only installed
 * while the update service still offers that same version.
 */
import type {useConfirm} from '../providers/ConfirmProvider';
import type {UpdatesPlatform} from '../providers/PlatformCapabilitiesProvider';
import {compareSemver, semverMajor} from './updateCheck';
import {installErrorKey, runDownloadAndInstall, runMajorUpgrade, runUpdateCheck, subscribeUpdateCheckResults, UpgradeCancelled} from './updateRunner';
import {getLatestMajorSeen} from './updateScheduler';

export type MajorUpgrade =
  | {major: number; phase: 'checking' | 'downloading' | 'installing' | 'unavailable'}
  | {major: number; phase: 'failed'; reason: ReturnType<typeof installErrorKey>}
  /** Waits for {@link restartToUpgrade}, which checks again. `version` is what was downloaded,
   *  if known. `unchecked`: the last try couldn't reach the service. */
  | {major: number; phase: 'ready' | 'rechecking'; version?: string; unchecked?: boolean}
  /** The download is no longer on offer and was dropped. `major` is what is offered now. */
  | {major: number | null; phase: 'withdrawn'; newer: boolean};

let current: MajorUpgrade | null = null;
let work: Promise<void> | null = null;
let restart: (() => void) | null = null;
/** Ends the wait for Restart and drops the download. Null once it is installed. */
let drop: (() => void) | null = null;
/** Set while an upgrade is to be dropped, which a download in progress does as it ends. */
let dropping = false;
let installed = false;
/** A look at whether the waiting download is still on offer. */
let rechecking: Promise<void> | null = null;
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

/** What is on offer instead of a download. `newer` if it was only overtaken. */
interface Offer { major: number | null; newer: boolean }

/**
 * For a platform that can't say what this machine would get: whether the service lists
 * something else than `before`, when the download began.
 */
async function newListing(updates: UpdatesPlatform, before: string | null, listed?: string | null): Promise<Offer | null> {
  if (listed === undefined) {
    const result = await runUpdateCheck(updates);
    if (result.status === 'error') throw new Error(result.error);
    listed = result.latestMajor ?? null;
  }
  if (listed === before) return null;
  const next = listed && semverMajor(listed);
  const running = semverMajor(await updates.getAppVersion());
  return {
    major: next && running !== null && next > running ? next : null,
    newer: !!listed && !!before && compareSemver(listed, before) > 0,
  };
}

/**
 * Whether this machine would still get exactly `version`, by the signed channel that it
 * came from; null if so. The service can list a release that has no build for this machine,
 * so its list only says which majors to ask about: `listed`, or without it a fresh check.
 */
async function newOffer(updates: UpdatesPlatform, major: number, version: string | undefined, before: string | null, listed?: string | null): Promise<Offer | null> {
  if (version === undefined || !updates.offeredVersion) return newListing(updates, before, listed);
  const newest = async (list: string | null): Promise<number | null> => {
    const other = list && semverMajor(list);
    const running = semverMajor(await updates.getAppVersion());
    if (!other || other === major || running === null || other <= running) return null;
    return await updates.offeredVersion?.(other) ? other : null;
  };
  const offered = await updates.offeredVersion(major);
  if (offered === version && listed === undefined) return null;
  if (listed === undefined) {
    await runUpdateCheck(updates);
    listed = getLatestMajorSeen();
  }
  const other = await newest(listed);
  const overtaken = other !== null && other > major;
  if (offered === version) return overtaken ? {major: other, newer: true} : null;
  if (offered === null) return {major: other, newer: overtaken};
  return {major: overtaken ? other : major, newer: compareSemver(offered, version) > 0};
}

async function upgrade(updates: UpdatesPlatform, major: number, confirm: ReturnType<typeof useConfirm>): Promise<void> {
  dropping = false;
  installed = false;
  let listed: string | null = null;
  let withdrawn: Offer | null = null;

  const ask = async (version?: string): Promise<void> => {
    for (let unchecked = false; ; unchecked = true) {
      let waiting = true;
      let stop = (): void => {};
      const chosen = new Promise<void>((resolve, reject) => {
        restart = resolve;
        if (installed) return;
        drop = () => reject(new UpgradeCancelled());
        // A check that lists something else than before may mean this download is out of
        // date. The last check may already have, during the download.
        stop = subscribeUpdateCheckResults((result) => {
          const now = result.latestMajor ?? null;
          if (result.status === 'error' || now === listed) return;
          rechecking = newOffer(updates, major, version, listed, now).then((offer) => {
            if (!waiting) return;
            if (!offer) {
              // Still current, so this listing needs no second look. A newer major that has
              // no build for this machine yet does: later checks ask again.
              if ((now && semverMajor(now)) === major) listed = now;
              return;
            }
            withdrawn = offer;
            dropping = true;
            drop?.();
          }, () => { /* asked again at the next check, and at Restart */ });
        });
        if (dropping) drop();
      });
      if (!dropping) set({major, phase: 'ready', version, unchecked});
      try {
        await chosen;
      } finally {
        waiting = false;
        stop();
        restart = null;
        drop = null;
      }
      if (installed) return;
      set({major, phase: 'rechecking', version});
      try {
        withdrawn = await newOffer(updates, major, version, listed);
      } catch (error) {
        // Without an answer it stays downloaded but isn't installed: a withdrawn major may
        // be one that harms data, and there is no way back from it.
        console.debug('OpenBook: could not check the upgrade again:', error);
        if (!dropping) continue;
      }
      if (withdrawn) dropping = true;
      if (dropping) throw new UpgradeCancelled();
      return;
    }
  };

  set({major, phase: 'checking'});
  try {
    const staged = await runMajorUpgrade(updates, major, confirm, {
      downloading: (chosen) => {
        major = chosen;
        listed = getLatestMajorSeen();
        if (dropping) throw new UpgradeCancelled();
        set({major, phase: 'downloading'});
      },
      ask,
      agreed: () => set({major, phase: 'installing'}),
      installed: () => { installed = true; },
    });
    if (staged) {
      await updates.relaunch(); // on desktop the process ends here ...
      set(null); // ... unless they kept the app open; the next start applies it
    } else if (withdrawn) {
      set({...(withdrawn as Offer), phase: 'withdrawn'});
    } else {
      set(staged === null ? null : {major, phase: 'unavailable'});
    }
  } catch (error) {
    console.error('OpenBook: upgrade failed:', error);
    set({major, phase: 'failed', reason: installErrorKey(error)});
  }
}

/** The person chose to restart. */
export function restartToUpgrade(): void {
  restart?.();
}

/** After a check: waits until a download that is out of date has been dropped and closed. */
export async function upgradeSettled(): Promise<void> {
  await rechecking;
  if (dropping) await work;
}

/**
 * Stage a security update for the running major. An upgrade that only waits for a restart
 * is dropped first, or it would hold the fix back; it stays on offer. One that is being
 * downloaded is dropped when that ends, and one that is being installed goes ahead.
 */
export async function runSecurityUpdate(updates: UpdatesPlatform, expected?: string): Promise<boolean> {
  if (work && !installed && current?.phase !== 'installing') {
    dropping = true;
    drop?.();
    await work;
  }
  return runDownloadAndInstall(updates, undefined, expected);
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
  rechecking = null;
}
