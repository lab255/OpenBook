import {useEffect, useRef} from 'react';
import {UpdateAdvisoryHost} from '@/components/UpdateAdvisoryWarning';
import {dismissToast, isToastOpen, showToast} from '@/components/ui/toast';
import {t} from '@/i18n';
import {anyPageSavePending} from '@/lib/pageSaveStatus';
import {
  isUpdateAdvisoryDismissed,
  isUpdateAdvisorySnoozed,
  readUpdatePreferences,
  setUpdateLastCheckAt,
} from '@/lib/updatePreferences';
import {
  isUpgradeInSettings,
  isUpgrading,
  majorUpgrade,
  restartToUpgrade,
  runSecurityUpdate,
  startMajorUpgrade,
  subscribeMajorUpgrade,
  upgradeSettled,
  UPGRADE_PROGRESS,
  type MajorUpgrade,
} from '@/lib/majorUpgrade';
import {isSettingsSaveError, runDownloadAndInstall, runUpdateCheck, subscribeUpdateCheckResults} from '@/lib/updateRunner';
import {
  SCHEDULER_TICK_MS,
  decideUpdateAction,
  getAnnouncedMajor,
  isBackgroundCheckDue,
  setAnnouncedMajor,
} from '@/lib/updateScheduler';
import {useConfirm} from '@/providers/ConfirmProvider';
import {useHud} from '@/providers/HudProvider';
import {usePlatformCapabilities, type UpdateCheckResult} from '@/providers/PlatformCapabilitiesProvider';

/** The least time between two notices that an upgrade is waiting. */
const REMIND_MS = 24 * 60 * 60 * 1000;

/**
 * The background update scheduler (desktop only — inert without
 * `platform.updates`). Mounted once in DefaultLayout, PluginBoot-style: it has
 * to live *inside* ConfirmProvider (the restart guard) and alongside ToastHost,
 * both of which exist in every shell there, so no per-shell wiring is needed —
 * the capability flag alone decides whether it does anything.
 *
 * On mount and every {@link SCHEDULER_TICK_MS} it re-reads the preferences and
 * runs a check when the cadence says one is due (`lib/updateScheduler` owns
 * that math; `never` means zero requests). Checks and downloads go through
 * `lib/updateRunner`, the single-flight pipeline shared with the Settings
 * "Check for updates" button, so background and manual can never double-run.
 *
 * Routine outcomes stay quiet: a failed background check or download is a
 * `console.debug` and a retry on a later tick. An active advisory is the one
 * exception: the returned host renders the modal-grade warning shared with
 * manual checks. Restart confirmation appears only when a page save is still
 * in flight (or failed); normally edits are already flushed by autosave.
 */
export default function UpdateScheduler() {
  const {updates} = usePlatformCapabilities();
  const confirm = useConfirm();

  // The interval closure must see the *current* confirm (ConfirmProvider hands
  // out a stable callback, but don't depend on that) without re-arming the
  // scheduler; `t` needs no ref — it's the module-singleton translator.
  const confirmRef = useRef(confirm);
  confirmRef.current = confirm;
  const {setHud} = useHud();
  const setHudRef = useRef(setHud);
  setHudRef.current = setHud;

  // One action pipeline at a time across ticks: a slow download must not be
  // re-entered by the next tick. Module-level would also survive remounts, but
  // the runner's single-flight already covers that; this ref just keeps a
  // single mount from stacking ticks.
  const busyRef = useRef(false);
  /** A result that came in meanwhile, to act on next. */
  const nextRef = useRef<UpdateCheckResult | null>(null);
  /** While the scheduler's own check runs. */
  const ownRef = useRef(false);
  const readyToastRef = useRef<number | null>(null);
  const remindRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!updates) return;

    const restart = async (): Promise<void> => {
      // Saves flush automatically (debounced autosave), so a restart normally
      // needs no confirmation — the toast action *is* the explicit consent.
      // Guard only the risky case: a save mid-flight or failed, where an
      // immediate relaunch could lose the last edit.
      if (!updates.savesBeforeRestart && anyPageSavePending()) {
        const ok = await confirmRef.current({
          title: t('updates.restartConfirmTitle'),
          description: t('updates.restartConfirmBody'),
          confirmText: t('updates.restartConfirmAction'),
          // Data-loss class → red confirm, matching the trash idiom (L1).
          destructive: true,
        });
        if (!ok) return;
      }
      try {
        await updates.relaunch();
      } catch (e) {
        console.error('OpenBook: relaunch failed:', e);
      }
    };

    // Acts on every completed check, whoever asked for it, so that looking for updates in
    // Settings never puts one off. The timer moves only with a check that is acted on.
    const act = async (result: UpdateCheckResult): Promise<void> => {
      setUpdateLastCheckAt(Date.now());
      nextRef.current = result;
      if (busyRef.current) return;
      busyRef.current = true;
      try {
        while (nextRef.current) {
          const next = nextRef.current;
          nextRef.current = null;
          await handle(next);
        }
      } finally {
        busyRef.current = false;
      }
    };

    const tick = async (retry = false): Promise<void> => {
      if (busyRef.current || ownRef.current) return;
      // Preferences are re-read every tick so a cadence change in Settings
      // takes effect immediately, no restart needed.
      const {cadence, lastCheckAt} = readUpdatePreferences();
      if (!retry && !isBackgroundCheckDue({cadence, lastCheckAt, now: Date.now(), jitter: Math.random()})) return;
      ownRef.current = true;
      const result = await runUpdateCheck(updates).finally(() => { ownRef.current = false; });
      if (result.status === 'error') {
        // Background failures are silent: retry on a later tick (stamping the
        // attempt lets the cadence throttle retries).
        setUpdateLastCheckAt(Date.now());
        console.debug('OpenBook: background update check failed:', result.error);
        return;
      }
      await act(result);
    };

    const handle = async (result: UpdateCheckResult): Promise<void> => {
      const prefs = readUpdatePreferences();
      await upgradeSettled();

      // An unacknowledged advisory owns the foreground decision. Do not race
      // its Update now / Snooze / Dismiss choices with a background install.
      // Once snoozed or dismissed, the user's existing auto-update preference
      // resumes on later checks.
      if (
        result.advisory &&
        !isUpdateAdvisoryDismissed(result.advisory.id) &&
        !isUpdateAdvisorySnoozed(result.advisory.id)
      ) {
        return;
      }

      const currentVersion = await updates.getAppVersion();
      const action = decideUpdateAction(result, {
        currentVersion,
        securityOnly: prefs.securityOnly,
        announcedMajor: getAnnouncedMajor(),
      });

      const major = action.announceMajor;
      const upgrade = majorUpgrade();
      if (major !== null && (isUpgradeInSettings() || (upgrade?.phase === 'withdrawn' && upgrade.major === major))) {
        setAnnouncedMajor(major); // the tab, or its notice, already offers this one
      } else if (major !== null && !isUpgrading(upgrade)) {
        setAnnouncedMajor(major);
        showToast({
          message: t('updates.majorAvailable', {major}),
          actionLabel: t('updates.show'),
          // The tab has both choices with their versions, and starts either.
          onAction: () => setHudRef.current((draft) => {
            draft.settings.open = true;
            draft.settings.tab = 'updates';
            return draft;
          }),
        });
      }

      if (action.install !== null) {
        let staged: boolean;
        try {
          staged = await (action.install === 'security' ? runSecurityUpdate : runDownloadAndInstall)(updates);
        } catch (e) {
          if (isSettingsSaveError(e)) {
            showToast({
              message: t('updates.settingsSaveError'),
              actionLabel: t('navigation.loadError.retry'),
              onAction: () => void tick(true),
              durationMs: Infinity,
            });
          } else {
            console.debug('OpenBook: background update download failed:', e);
          }
          return;
        }
        // A 204 no-op stages nothing — suppress the "ready to restart" toast,
        // whose action would relaunch onto the same version. Only announce a
        // restart when an update is actually waiting to be applied.
        if (!staged) return;
        if (readyToastRef.current !== null) dismissToast(readyToastRef.current);
        readyToastRef.current = showToast({
          message: action.install === 'security' ? t('updates.securityReadyToast') : t('updates.readyToast'),
          actionLabel: t('updates.restartAction'),
          onAction: () => void restart(),
          // A staged security fix must stay visible until the user deals
          // with it; a routine update can auto-dismiss (it applies on the
          // next natural restart anyway).
          durationMs: action.install === 'security' ? Number.POSITIVE_INFINITY : undefined,
        });
      }
    };

    if (updates.backgroundChecks === false) return;
    let replayed = false; // the last result of an earlier mount, already acted on
    const unsubscribe = subscribeUpdateCheckResults((result) => {
      if (!replayed || ownRef.current || result.status === 'error') return;
      // An upgrade checks for itself, and must not be put behind a download that nobody
      // chose. With checks off, nothing is downloaded without being asked for.
      if (isUpgrading(majorUpgrade()) || readUpdatePreferences().cadence === 'never') return;
      void act(result);
    });
    replayed = true;
    // The reminder needs no check, so it comes also when one fails or none is due.
    const run = () => void tick().finally(() => remindRef.current());
    run();
    const interval = setInterval(run, SCHEDULER_TICK_MS);
    return () => {
      unsubscribe();
      clearInterval(interval);
    };
  }, [updates]);

  // The notice follows an upgrade to its end, wherever it was started. It closes with
  // each step, so it never offers a restart that is already under way.
  useEffect(() => {
    if (!updates) return;
    let shown: number | null = null;
    /** When the notice was last shown or closed, whichever is later. */
    let seenAt = 0;
    let closed = false;
    let told: MajorUpgrade | null = null;
    const show = (quietly = false): void => {
      if (shown !== null) dismissToast(shown);
      shown = null;
      const upgrade = majorUpgrade();
      const news = upgrade !== told;
      told = upgrade;
      if (upgrade?.phase === 'checking') closed = false; // a new upgrade
      if (!upgrade || isUpgradeInSettings()) return;
      if (upgrade.phase === 'failed' && upgrade.reason === 'updates.settingsSaveError') {
        shown = showToast({
          message: t('updates.settingsSaveError'),
          actionLabel: t('navigation.loadError.retry'),
          onAction: () => void startMajorUpgrade(updates, upgrade.major, confirmRef.current),
          durationMs: Infinity,
        });
      } else if (upgrade.phase === 'failed' && upgrade.reason === 'updates.inMainWindow') {
        shown = showToast({message: t(upgrade.reason)});
      } else if (upgrade.phase === 'ready') {
        const recent = Date.now() - seenAt < REMIND_MS;
        // Settings has closed, but so has the person closed this.
        if (closed && recent && !news) return;
        closed = false;
        seenAt = Date.now();
        shown = showToast({
          message: upgrade.unchecked ? t('updates.upgradeUnchecked') : t('updates.upgradeReady', {major: upgrade.major}),
          actionLabel: t('updates.restartConfirmAction'),
          onAction: restartToUpgrade,
          onClose: () => {
            closed = true;
            seenAt = Date.now();
          },
          durationMs: quietly ? undefined : Infinity,
        });
      } else if (isUpgrading(upgrade)) {
        shown = showToast({message: t(UPGRADE_PROGRESS[upgrade.phase]!), durationMs: Infinity});
      } else if (!news) {
        // Settings has already said how it ended.
      } else if (upgrade.phase === 'withdrawn') {
        const {major} = upgrade;
        shown = showToast({
          message: t(upgrade.newer ? 'updates.upgradeReplaced' : 'updates.upgradeWithdrawn'),
          ...(major !== null && {
            actionLabel: t('updates.upgradeAction', {major}),
            onAction: () => void startMajorUpgrade(updates, major, confirmRef.current),
          }),
          durationMs: Infinity,
        });
      } else {
        showToast({message: t(upgrade.phase === 'failed' ? 'updates.upgradeError' : 'updates.upgradeUnavailable')});
      }
    };
    // Closed, the notice comes back for a moment, a day later.
    remindRef.current = () => {
      if (majorUpgrade()?.phase !== 'ready' || (shown !== null && isToastOpen(shown))) return;
      if (Date.now() - seenAt >= REMIND_MS) show(true);
    };
    return subscribeMajorUpgrade(() => show());
  }, [updates]);

  return updates ? <UpdateAdvisoryHost updates={updates} /> : null;
}
