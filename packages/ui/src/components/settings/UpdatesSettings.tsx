import {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {Download, Loader2, RefreshCw} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Select} from '@/components/ui/select';
import {useConfirm, usePlatformCapabilities, useTranslation} from '@/providers';
import type {UpdateCheckResult} from '@/providers';
import {SettingsField, SettingsScreen, SettingsSection, SettingsToggle} from '@/components/settings/primitives';
import {UPDATE_ROW, WHATS_NEW} from '@/components/settings/settings-app-classes';
import {anyPageSavePending} from '@/lib/pageSaveStatus';
import {
  getUpdateCadence,
  getUpdateLastCheckSuccessAt,
  getUpdateSecurityOnly,
  setUpdateCadence,
  setUpdateSecurityOnly,
  type UpdateCadence,
} from '@/lib/updatePreferences';
import {
  clearEndedUpgrade,
  isUpgrading,
  majorUpgrade,
  restartToUpgrade,
  runSecurityUpdate,
  showUpgradeInSettings,
  startMajorUpgrade,
  subscribeMajorUpgrade,
  UPGRADE_PROGRESS,
} from '@/lib/majorUpgrade';
import {SETTINGS_SECTION_UPDATES_AUTO} from '@/lib/settingsIndex';
import {UpgradeCancelled, installErrorKey, runDownloadAndInstall, runUpdateCheck, subscribeUpdateCheckResults} from '@/lib/updateRunner';
import {getLatestMajorSeen} from '@/lib/updateScheduler';
import {semverMajor} from '@/lib/updateCheck';
import {cn} from '@/lib/utils';
import type {TKey} from '@/i18n';

/** Compact relative time ("just now", "5m ago", "2h ago", "3d ago"). */
function relativeWhen(t: ReturnType<typeof useTranslation>['t'], ms: number): string {
  const secs = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (secs < 60) return t('updates.justNow');
  const mins = Math.round(secs / 60);
  if (mins < 60) return t('updates.minutesAgo', {n: mins});
  const hours = Math.round(mins / 60);
  if (hours < 24) return t('updates.hoursAgo', {n: hours});
  return t('updates.daysAgo', {n: Math.round(hours / 24)});
}

/** The update within this major that a check found: exactly what its button installs. */
const updateIn = (result: UpdateCheckResult | null): string | null =>
  (result?.status === 'update-available' && (result.latestForCurrentMajor ?? result.latestVersion)) || null;

function WhatsNew({version}: {version: string}) {
  const {t} = useTranslation();
  return (
    <a
      href={`https://github.com/lab255/OpenBook/releases/tag/v${version}`}
      target="_blank"
      rel="noreferrer noopener"
      aria-label={t('updates.whatsNewIn', {version})}
      className={WHATS_NEW}
    >
      {t('updates.whatsNew')}
    </a>
  );
}

/**
 * The Updates tab, only there when the host platform supports updates (`platform.updates`).
 * It offers the update within this major and the upgrade to the next one side by side, each
 * with the version that its button installs. Cadence + "security only" are persisted through
 * the `lib/updatePreferences` accessor that the background scheduler reads; they don't
 * filter what is shown here.
 */
export default function UpdatesSettings() {
  const platform = usePlatformCapabilities();
  const {t} = useTranslation();
  const confirm = useConfirm();
  const updates = platform.updates;

  const [cadence, setCadence] = useState<UpdateCadence>('daily');
  const [securityOnly, setSecurityOnly] = useState(false);
  // The last *successful* check — what "Last checked" shows. The attempt
  // timestamp (updates.lastCheckAt) is stamped too but not displayed: it exists
  // for the scheduler's throttle, and showing it would make a failed check read
  // as a fresh successful one.
  const [lastSuccessAt, setLastSuccessAt] = useState<number | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  // The last answer. A later check that fails takes nothing off the screen.
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [failed, setFailed] = useState(false);
  // The one-click install action's progress: `checking` that the version on the
  // button is still the one on offer, `downloading` while the signed
  // update is fetched+staged (runDownloadAndInstall), `installing` while the
  // relaunch that applies it is invoked. On desktop the process ends during
  // `installing`; on web the stub resolves and the button just stays inert.
  const [installPhase, setInstallPhase] = useState<'checking' | 'downloading' | 'installing' | null>(null);
  // A download / signature-verification / relaunch failure, surfaced inline
  // (assertively — an action the user just took failed) rather than swallowed.
  const [installError, setInstallError] = useState<string | null>(null);
  // A benign "nothing was staged" note (the signed channel returned a 204 no-op
  // even though the informational check found a newer version): shown in a muted
  // tone instead of relaunching onto the same version.
  const [installNote, setInstallNote] = useState<string | null>(null);
  // The `latestMajor` the most recent successful check reported (recorded by
  // the shared runner) — the durable "a new major exists" surface. The
  // once-per-major toast is a ~7s signal; this line is what a user who missed
  // it finds, and it survives between checks and sessions.
  const [majorSeen, setMajorSeen] = useState<string | null>(null);

  const upgrade = useSyncExternalStore(subscribeMajorUpgrade, majorUpgrade, () => null);
  useEffect(showUpgradeInSettings, []);
  // An upgrade first checks which major is newest.
  useEffect(() => setMajorSeen(getLatestMajorSeen()), [upgrade]);

  // Adopt persisted preferences once on the client (SSR-safe: the accessor reads
  // localStorage, which the server render must not touch).
  useEffect(() => {
    setCadence(getUpdateCadence());
    setSecurityOnly(getUpdateSecurityOnly());
    setLastSuccessAt(getUpdateLastCheckSuccessAt());
  }, []);

  // Show the running app version when the platform can report it.
  useEffect(() => {
    if (!updates) return;
    let cancelled = false;
    updates
      .getAppVersion()
      .then((v) => {
        if (!cancelled) setVersion(v);
      })
      .catch(() => {
        // A version we can't read just stays hidden — not worth an error state.
      });
    return () => {
      cancelled = true;
    };
  }, [updates]);

  const onCadence = useCallback((next: UpdateCadence) => {
    setCadence(next);
    setUpdateCadence(next);
  }, []);

  const onSecurityOnly = useCallback((next: boolean) => {
    setSecurityOnly(next);
    setUpdateSecurityOnly(next);
  }, []);

  const check = useCallback(async () => {
    if (!updates || checking) return; // no double-click; the runner also single-flights
    setChecking(true);
    // The runner stamps the times: "Last checked" must not read as fresh after a failure.
    await runUpdateCheck(updates);
    setChecking(false);
  }, [updates, checking]);

  // Shows every check, also one that ran in the background, and the last one of this
  // session. Without one, the tab looks for itself, unless automatic checks are off.
  const checkRef = useRef(check);
  checkRef.current = check;
  useEffect(() => {
    if (!updates) return;
    let known = false;
    const unsubscribe = subscribeUpdateCheckResults((r) => {
      known = r.status !== 'error';
      setFailed(!known);
      if (known) setResult(r);
      setLastSuccessAt(getUpdateLastCheckSuccessAt());
      setMajorSeen(getLatestMajorSeen());
    });
    if (!known && getUpdateCadence() !== 'never') void checkRef.current();
    return unsubscribe;
  }, [updates]);

  const checkNow = () => {
    setInstallError(null); // a fresh check supersedes any stale install failure
    setInstallNote(null);
    clearEndedUpgrade();
    void check();
  };

  // One-click: download+stage the signed update through the pinned channel, then
  // relaunch to apply it — the same runner pipeline the background scheduler
  // uses (single-flighted, so a background download in flight is joined, never
  // doubled). The restart is guarded exactly like UpdateScheduler.restart(): a
  // save mid-flight (or failed) is the only case that risks data loss, so confirm
  // only then; the debounced autosave means the common path restarts without
  // ceremony.
  const install = useCallback(async () => {
    if (!updates || installPhase) return;
    const chosen = updateIn(result);
    setInstallError(null);
    setInstallNote(null);
    setInstallPhase('checking');
    // The channel gives whatever is newest by now, so a version that changed since it was
    // shown is shown first, and installed only when they choose it.
    const latest = await runUpdateCheck(updates);
    const offered = updateIn(latest);
    if (latest.status === 'error' || offered !== chosen) {
      setInstallPhase(null);
      if (latest.status !== 'error') setInstallNote(offered ? t('updates.offerChanged', {version: offered}) : t('updates.installNoop'));
      return;
    }
    setInstallPhase('downloading');
    try {
      const staged = await (latest.security?.updateAvailable ? runSecurityUpdate : runDownloadAndInstall)(updates);
      if (!staged) {
        // The pinned manifest had nothing to stage (its 204 path) even though
        // the informational check found a newer version — e.g. no signed build
        // for this platform/arch yet. Relaunching would just restart onto the
        // same version, so say why nothing happened instead of restarting.
        setInstallPhase(null);
        setInstallNote(t('updates.installNoop'));
        return;
      }
      if (!updates.savesBeforeRestart && anyPageSavePending()) {
        const ok = await confirm({
          title: t('updates.restartConfirmTitle'),
          description: t('updates.restartConfirmBody'),
          confirmText: t('updates.restartConfirmAction'),
          destructive: true, // data-loss class → red confirm (matches the toast idiom)
        });
        if (!ok) {
          setInstallPhase(null); // update stays staged; applies on the next restart
          return;
        }
      }
      setInstallPhase('installing');
      await updates.relaunch(); // on desktop the process ends here ...
      setInstallPhase(null); // ... unless they kept the app open
    } catch (e) {
      if (!(e instanceof UpgradeCancelled)) { // they kept the app open
        console.error('OpenBook: update install failed:', e);
        setInstallError(t(installErrorKey(e)));
      }
      setInstallPhase(null);
    }
  }, [updates, installPhase, result, confirm, t]);

  if (!updates) return null;

  const lastChecked =
    lastSuccessAt == null ? t('updates.neverChecked') : t('updates.lastChecked', {when: relativeWhen(t, lastSuccessAt)});
  // Show the newer-major line only when it IS newer than the running build —
  // both majors must parse; a stale record from before an upgrade clears on
  // the next successful check (the runner rewrites it every time).
  const seenMajorNum = majorSeen ? semverMajor(majorSeen) : null;
  const currentMajorNum = version ? semverMajor(version) : null;
  const newerMajor = seenMajorNum !== null && currentMajorNum !== null && seenMajorNum > currentMajorNum ? seenMajorNum : null;

  const update = updateIn(result);
  const security = result?.security?.updateAvailable;
  const status = !failed && result && !update && currentMajorNum !== null
    ? newerMajor !== null ? t('updates.newestOfMajor', {major: currentMajorNum}) : t('updates.upToDate')
    : null;

  const upgrading = isUpgrading(upgrade);
  const upgradeReady = upgrade?.phase === 'ready';
  // Once downloaded it is no longer just available, also while Restart checks it again.
  const downloaded = upgradeReady || upgrade?.phase === 'rechecking';
  const settingsFailed = upgrade?.phase === 'failed' && upgrade.reason === 'updates.settingsSaveError';
  const upgradeMajor = downloaded || settingsFailed ? upgrade.major : newerMajor;
  // The number that the upgrade installs: the download's own once there is one.
  const upgradeVersion = (downloaded && upgrade.version) || (majorSeen && seenMajorNum === upgradeMajor ? majorSeen : String(upgradeMajor));
  const upgradeProgress = upgrade && UPGRADE_PROGRESS[upgrade.phase];
  // A security fix doesn't wait for an upgrade, unless that is being installed.
  const updateBlocked = upgrading && !(result?.security?.updateAvailable && upgrade?.phase !== 'installing');

  const installButton = (kind: 'update' | 'upgrade', label: string, progress: TKey | null | undefined, onClick: () => void) => {
    const Icon = progress ? Loader2 : upgradeReady && kind === 'upgrade' ? RefreshCw : Download;
    return (
      <Button
        variant={kind === 'upgrade' ? 'secondary' : undefined}
        size="sm"
        onClick={onClick}
        disabled={installPhase !== null || (kind === 'upgrade' ? upgrading && !upgradeReady : updateBlocked)}
        aria-busy={!!progress}
        className="shrink-0"
        data-testid={kind === 'update' ? 'install-update' : 'install-major-upgrade'}
      >
        <Icon className={cn('h-3.5 w-3.5', progress && 'animate-spin')} aria-hidden />
        {progress ? t(progress) : label}
      </Button>
    );
  };

  return (
    <SettingsScreen title={t('updates.section')} description={t('updates.sectionHint')} scope="device">
      <SettingsSection className="gap-3">
        <div className={UPDATE_ROW}>
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="text-sm font-medium">{version ? `OpenBook ${version}` : 'OpenBook'}</p>
            {/* Always mounted so the live region exists before its first
                announcement — a region inserted with its content is often skipped. */}
            <p role="status" data-testid="update-check-result" className="text-xs text-muted-foreground">
              {failed && <span className="text-destructive">{t('updates.checkError')} </span>}
              {status && lastSuccessAt !== null
                ? `${status} · ${t('updates.checkedWhen', {when: relativeWhen(t, lastSuccessAt)})}`
                : lastChecked}
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={checkNow}
            disabled={checking || installPhase !== null}
            aria-busy={checking}
            className="shrink-0"
            data-testid="check-for-updates"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', checking && 'animate-spin')} aria-hidden />
            {checking ? t('updates.checking') : t('updates.checkNow')}
          </Button>
        </div>

        <div className="contents" aria-live="polite">
          {update && currentMajorNum !== null && (
            <div className={UPDATE_ROW}>
              <div className="flex min-w-0 flex-col gap-0.5">
                <p data-testid="update-available" className="text-sm font-medium">
                  {t(security ? 'updates.securityUpdateAvailable' : 'updates.updateAvailable', {version: update})}
                </p>
                <p className="text-xs text-muted-foreground">{t('updates.updateHint', {major: currentMajorNum})}</p>
                <WhatsNew version={update} />
              </div>
              {installButton('update', t('updates.installAction', {version: update}), installPhase && UPGRADE_PROGRESS[installPhase], () => void install())}
            </div>
          )}

          {upgradeMajor !== null && (
            <div className={UPDATE_ROW}>
              <div className="flex min-w-0 flex-col gap-0.5">
                <p data-testid="major-available" className="text-sm font-medium">
                  {downloaded ? t('updates.upgradeReady', {major: upgradeVersion}) : t('updates.upgradeAvailable', {version: upgradeVersion})}
                </p>
                <p data-testid="upgrade-hint" className="text-xs text-muted-foreground">
                  {t(upgradeReady && upgrade.unchecked ? 'updates.upgradeUnchecked' : downloaded ? 'updates.upgradeRestart' : 'updates.upgradeHint')}
                </p>
                {upgradeVersion.includes('.') && <WhatsNew version={upgradeVersion} />}
              </div>
              {upgradeReady
                ? installButton('upgrade', t('updates.restartConfirmAction'), null, restartToUpgrade)
                : installButton('upgrade', t('updates.upgradeAction', {major: upgradeVersion}), upgradeProgress, () => {
                  setInstallError(null);
                  setInstallNote(null);
                  void startMajorUpgrade(updates, upgradeMajor, confirm);
                })}
            </div>
          )}
        </div>

        {(installError || upgrade?.phase === 'failed') && (
          <p role="alert" data-testid="install-error" className="text-sm text-destructive">
            {installError ?? t(upgrade?.phase === 'failed' && upgrade.reason !== 'updates.installError' ? upgrade.reason : 'updates.upgradeError')}
          </p>
        )}

        {(installNote || upgrade?.phase === 'unavailable' || upgrade?.phase === 'withdrawn') && (
          <p role="status" data-testid="install-note" className="text-sm text-muted-foreground">
            {installNote ?? t(upgrade?.phase !== 'withdrawn' ? 'updates.upgradeUnavailable' : upgrade.newer ? 'updates.upgradeReplaced' : 'updates.upgradeWithdrawn')}
          </p>
        )}
      </SettingsSection>

      <SettingsSection id={SETTINGS_SECTION_UPDATES_AUTO} className="gap-4">
        <SettingsField label={t('updates.cadence')} hint={t(cadence === 'never' ? 'updates.cadenceNeverHint' : 'updates.cadenceHint')} htmlFor="ob-update-cadence">
          <Select
            inputSize="sm"
            id="ob-update-cadence"
            wrapperClassName="max-w-xs"
            value={cadence}
            onChange={(e) => onCadence(e.target.value as UpdateCadence)}
          >
            <option value="daily">{t('updates.cadenceDaily')}</option>
            <option value="weekly">{t('updates.cadenceWeekly')}</option>
            <option value="never">{t('updates.cadenceNever')}</option>
          </Select>
        </SettingsField>

        {/* No automatic checks → nothing for the filter to act on; keep the
            stored value intact so re-enabling a cadence restores the choice. */}
        <SettingsToggle
          label={t('updates.securityOnly')}
          hint={t('updates.securityOnlyHint')}
          checked={securityOnly}
          onCheckedChange={onSecurityOnly}
          disabled={cadence === 'never'}
        />
      </SettingsSection>
    </SettingsScreen>
  );
}
