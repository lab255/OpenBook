import {useCallback, useEffect, useState} from 'react';
import type {AccessSummary, ServerControls, ServerInfo} from '@book.dev/sdk';
import {Button} from '@/components/ui/button';
import {Switch} from '@/components/ui/switch';
import {useData} from '@/data';
import type {TKey} from '@/i18n';
import {networkAudience, networkPages, opensNothing} from '@/lib/networkAudience';
import {SETTINGS_SECTION_NETWORK} from '@/lib/settingsIndex';
import {isMacPlatform} from '@/lib/shortcuts';
import {useForwarding, usePlatformCapabilities, useTranslation} from '@/providers';
import {CopyButton} from './CopyButton';

/** Whether the library of this computer has no owner yet; null when that can't be told. */
const askOwnerMissing = async (controls: ServerControls | undefined): Promise<boolean | null> => (await controls?.lanNeedsOwner?.().catch(() => null)) ?? null;

/**
 * Lets other devices on the network view what people who aren't signed in can open, and
 * nothing else; the server refuses the rest (its `networkView.ts`). What that is, is said
 * before it is turned on, and read again at that moment.
 */
export function Network({info, summary, loading, closed, onChange, again}: {
  /** Null if it can't be read. */
  info: ServerInfo | null;
  /** Who can open this computer's library. Null while that isn't known, or another one is open. */
  summary: AccessSummary | null;
  loading: boolean;
  /** At the web address, everybody has to sign in. */
  closed: boolean;
  onChange: (info: ServerInfo) => void;
  again: () => Promise<void>;
}) {
  const {t} = useTranslation();
  const client = useData();
  const {serverControls} = usePlatformCapabilities();
  const {status, otherLibrary} = useForwarding();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Turning the web address on gives the library an owner, so ask again when that changes.
  const [ownerMissing, setOwnerMissing] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void askOwnerMissing(serverControls).then((missing) => {if (live) setOwnerMissing(missing);});
    return () => {live = false;};
  }, [serverControls, status]);

  const say = useCallback((now: AccessSummary, on: boolean): string => {
    const audience = networkAudience(now);
    if (opensNothing(audience)) return t('networkView.nothing');
    return [
      t(on ? 'networkView.opens' : 'networkView.willOpen', {pages: networkPages(t, audience)}),
      audience.every && now.guestAccess === 'write' && t('networkView.viewOnly'),
    ].filter(Boolean).join(' ');
  }, [t]);

  if (!serverControls?.publish || (info && !info.managed)) return null;
  const on = info?.published === true;
  const needsOwner = ownerMissing === true && !on;
  const missing: TKey | null = !info || on || loading ? null
    : otherLibrary ? (isMacPlatform ? 'visitors.openHere.mac' : 'visitors.openHere.computer')
      : needsOwner ? null : summary ? null : 'visitors.needsKnown';

  const turn = async (next: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      if (next) {
        // It opens what is said here, so that has to hold still.
        const now = await client.getAccessSummary().catch(() => null);
        if (!now || !summary || say(now, false) !== say(summary, false)) {
          await again();
          setProblem(t(now ? 'visitors.changed' : 'visitors.needsKnown'));
          return;
        }
      }
      const then = await serverControls.publish!(next);
      onChange(then);
      if (next && !then.published) {
        // The host left it off: there is no owner, or it couldn't tell.
        const without = await askOwnerMissing(serverControls);
        setOwnerMissing(without);
        if (!without) setProblem(t('connection.networkCheckFailed'));
      }
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div id={SETTINGS_SECTION_NETWORK} className="flex flex-col gap-3 px-3.5 py-3">
      <label className="flex items-center justify-between gap-6">
        <span className="flex min-w-0 flex-col">
          <span className="text-sm font-medium">{t('connection.publish')}</span>
          <span data-network-consequence className="flex flex-col gap-1 text-xs text-muted-foreground">
            {!info ? !loading && t('access.lanUnknownHint')
              : needsOwner ? t('connection.networkNeedsOwner', {toggle: t('forwarding.toggle')})
                : missing ? t(missing)
                  : summary ? <><span>{say(summary, on)}</span>{!on && <span>{t('connection.publishWarning')}</span>}</>
                    : on && t('networkView.opens', {pages: t('networkView.linkPages')})}
          </span>
        </span>
        <Switch aria-label={t('connection.publish')} checked={on} disabled={busy || !info || needsOwner || (!on && !summary) || missing !== null} onCheckedChange={(next) => void turn(next)} />
      </label>
      {!info && !loading && <Button variant="outline" size="sm" className="self-start" onClick={() => void again()}>{t('access.tryAgain')}</Button>}
      {on && (
        <>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs">{info.lanAddress ?? '—'}</code>
            {info.lanAddress && <CopyButton text={info.lanAddress} />}
          </div>
          <p className="text-xs text-muted-foreground">{t('connection.openInBrowserHint')}</p>
          {closed && summary && !opensNothing(networkAudience(summary)) && <p className="text-xs text-muted-foreground">{t('networkView.webSignsIn')}</p>}
        </>
      )}
      {problem && <p role="alert" className="text-sm">{problem}</p>}
    </div>
  );
}
