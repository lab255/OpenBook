/**
 * The one major upgrade in progress, shared by the notice and Settings. Either can start
 * it, both show how far it is, and it never restarts the app by itself: the download can
 * take minutes, so it ends by asking, and waits for as long as it takes.
 */
import type {useConfirm} from '../providers/ConfirmProvider';
import type {UpdatesPlatform} from '../providers/PlatformCapabilitiesProvider';
import {runMajorUpgrade} from './updateRunner';

export interface MajorUpgrade {
  major: number;
  /** `ready` waits for {@link restartToUpgrade}. The last two are how it ended. */
  phase: 'checking' | 'downloading' | 'ready' | 'installing' | 'unavailable' | 'failed';
}

let current: MajorUpgrade | null = null;
let restart: (() => void) | null = null;
const listeners = new Set<() => void>();

function set(next: MajorUpgrade | null): void {
  if (next?.phase === 'installing' && current?.phase === 'installing') return;
  current = next;
  listeners.forEach((listener) => listener());
}

export const majorUpgrade = (): MajorUpgrade | null => current;

export function subscribeMajorUpgrade(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Whether it is under way, rather than ended or never begun. */
export const isUpgrading = (upgrade: MajorUpgrade | null): boolean =>
  !!upgrade && upgrade.phase !== 'unavailable' && upgrade.phase !== 'failed';

export async function startMajorUpgrade(updates: UpdatesPlatform, major: number, confirm: ReturnType<typeof useConfirm>): Promise<void> {
  if (isUpgrading(current)) return;
  set({major, phase: 'checking'});
  try {
    const staged = await runMajorUpgrade(updates, major, confirm, {
      downloading: (offered) => {
        major = offered;
        set({major, phase: 'downloading'});
      },
      ask: () => new Promise<void>((resolve) => {
        restart = resolve;
        set({major, phase: 'ready'});
      }),
      agreed: () => set({major, phase: 'installing'}),
    });
    if (staged) await updates.relaunch(); // on desktop the process ends here
    else set(staged === null ? null : {major, phase: 'unavailable'});
  } catch (error) {
    console.error('OpenBook: upgrade failed:', error);
    set({major, phase: 'failed'});
  }
}

/** The person chose to restart. */
export function restartToUpgrade(): void {
  const chosen = restart;
  restart = null;
  chosen?.();
}

/** A new check supersedes how the last try ended. */
export function clearEndedUpgrade(): void {
  if (current && !isUpgrading(current)) set(null);
}

let shownInSettings = 0;
/** While Settings shows the upgrade, the notice stays out of its way. */
export function showUpgradeInSettings(): () => void {
  shownInSettings += 1;
  return () => { shownInSettings -= 1; };
}
export const isUpgradeInSettings = (): boolean => shownInSettings > 0;

/** Test-only. */
export function resetMajorUpgradeForTests(): void {
  current = null;
  restart = null;
}
