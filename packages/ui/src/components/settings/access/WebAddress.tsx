import {useState} from 'react';
import {isAddressClosed, openVisitorAddress, type AccessSummary, type InstanceInfo} from '@book.dev/sdk';
import {AddressWaits} from '@/components/AddressWaits';
import {isInstanceOwner} from '@/components/settings/adminGate';
import {SettingsToggle} from '@/components/settings/primitives';
import {AddressStep} from '@/components/share/AddressStep';
import {Question} from '@/components/share/Question';
import {Button} from '@/components/ui/button';
import {Switch} from '@/components/ui/switch';
import {useData} from '@/data';
import {worksOverWeb} from '@/lib/accessRows';
import {opensGate, type WebGate} from '@/lib/addressGate';
import {stillSaid} from '@/lib/addressOpens';
import {useKeepAwake, writeKeepAwake} from '@/lib/keepAwake';
import {SETTINGS_SECTION_WEB} from '@/lib/settingsIndex';
import {isMacPlatform} from '@/lib/shortcuts';
import {STATUS_INK_CLASS} from '@/lib/statusStyles';
import {useForwarding, useOptionalAccount, usePlatformCapabilities, useTranslation} from '@/providers';
import {CopyButton} from './CopyButton';
import {opensAddress, type Facts} from './lines';
import {Said} from './Said';
import {Stale, Unread, useAccessChange, useAttempt} from './useAccessChange';

/** The web address of this computer's library: on or off, the address itself, and whether
 *  everyone has to sign in there. Turning it on says first what that opens. */
export function WebAddress({info, summary, web, again}: {
  /** What was read of the open library, or null while that isn't known. */
  info: InstanceInfo | null;
  summary: AccessSummary | null;
  web: WebGate;
  again: () => Promise<void>;
}) {
  const {t} = useTranslation();
  const client = useData();
  const {supported, enabled, status, host, busy, error, errorClass, retryPending, audienceNotice, claimRefusal, waitsFor, needsTurn, otherLibrary, signInPending, siteVisibilityBehind, disable} = useForwarding();
  const account = useOptionalAccount();
  const {keepAwake} = usePlatformCapabilities();
  const awake = useKeepAwake();
  const attempt = useAttempt();
  const {busy: changing, said, run, clear} = useAccessChange(again);
  const [asked, setAsked] = useState<'on' | 'open' | 'close' | null>(signInPending ? 'on' : null);

  if (!supported) return null;
  const device = isMacPlatform ? 'mac' as const : 'computer' as const;
  const facts: Facts | null = info && {library: info, address: web.gate, summary};
  const closed = isAddressClosed(web.gate);
  const apps = summary?.agents.tokens.filter((token) => worksOverWeb(token, summary.agents)).length ?? 0;
  const state = !enabled ? t(`visitors.addressIs.${device}`)
    : busy ? t('forwarding.registering')
      : waitsFor || needsTurn ? t('forwarding.status.offline')
        : t(status === 'online' ? 'forwarding.status.live' : status === 'connecting' || status === 'reconnecting' ? 'forwarding.status.connecting' : status === 'stalled' ? 'forwarding.status.stalled' : 'forwarding.status.offline');

  const open = async () => {
    if (!facts) return;
    const done = await run(() => openVisitorAddress(facts, {
      read: async () => {
        const [library, address, counted] = await Promise.all([client.getInstanceInfo(), web.read(true), summary && client.getAccessSummary()]);
        if (address === 'unread') throw new Unread();
        if (!stillSaid((read: Facts) => opensAddress(t, read), facts, {library, address, summary: counted})) throw new Stale();
        return {library, address};
      },
      openAddress: opensGate(web),
    }));
    if (done) setAsked(null);
  };
  const close = async () => {
    setAsked(null);
    await run(async () => {
      // Only what the account says afterwards counts.
      const now = await web.set('restricted');
      return isAddressClosed(now) ? 'done' : now === 'unread' ? 'visitors.gateUnknown' : 'visitors.stillOpen';
    });
  };

  return (
    <div id={SETTINGS_SECTION_WEB} className="flex flex-col gap-3 px-3.5 py-3">
      <label className="flex items-center justify-between gap-6">
        <span className="flex min-w-0 flex-col">
          <span className="text-sm font-medium">{t('forwarding.toggle')}</span>
          <span className="text-xs text-muted-foreground">{state}</span>
        </span>
        <Switch
          aria-label={t('forwarding.toggle')}
          checked={enabled}
          disabled={busy || (!enabled && !!otherLibrary)}
          onCheckedChange={(on) => {
            clear();
            setAsked(on ? 'on' : null);
            if (!on) void attempt(async () => disable());
          }}
        />
      </label>
      {!enabled && otherLibrary && <p className="text-xs text-muted-foreground">{t(`visitors.openHere.${device}`)}</p>}
      {!enabled && !otherLibrary && asked === 'on' && <AddressStep settings onNotNow={() => setAsked(null)} />}
      {!enabled && asked !== 'on' && signInPending && <p role="status" className="text-xs text-muted-foreground">{t('sharePage.signingIn')}</p>}
      {enabled && <AddressWaits canSwitch />}
      {enabled && claimRefusal === 'unverified' && !waitsFor && !needsTurn && (
        <p className="text-xs text-muted-foreground">
          {t('forwarding.claimRefusedUnverified')}{' '}
          {account?.identityHere && <button type="button" onClick={() => void account.identityHere.remint()} className="font-medium underline underline-offset-2 hover:text-foreground">{t('forwarding.refreshIdentity')}</button>}
        </p>
      )}
      {enabled && claimRefusal === 'issuance-disabled' && <p className="text-xs text-muted-foreground">{t('forwarding.claimRefusedIssuanceDisabled')}</p>}
      {enabled && claimRefusal === 'claim-failed' && <p className="text-sm text-destructive">{t('forwarding.claimFailed')}</p>}
      {enabled && host && (
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs">{host}</code>
          <CopyButton text={`https://${host}`} />
        </div>
      )}
      {enabled && keepAwake && <SettingsToggle plain label={t('forwarding.awake')} hint={t('forwarding.awakeHint')} checked={awake} onCheckedChange={writeKeepAwake} />}
      {enabled && otherLibrary && <p className="text-xs text-muted-foreground">{t(`forwarding.visitorsHere.${device}`)}</p>}
      {facts && info && isInstanceOwner(info) && enabled && host && web.gate !== null && web.gate !== 'elsewhere' && web.gate !== 'unread' && (
        <SettingsToggle
          plain
          label={t('visitors.signIn')}
          hint={t('visitors.signInHint', {host})}
          checked={closed}
          disabled={changing || web.cantOpen}
          onCheckedChange={(on) => {
            clear();
            if (!on) setAsked('open');
            else if (apps > 0) setAsked('close');
            else void close();
          }}
        />
      )}
      {facts && enabled && closed && siteVisibilityBehind && !changing && (
        <div className="flex flex-col items-start gap-2 text-sm">
          <p role="status">{t('visitors.gateBehind')}</p>
          {info && isInstanceOwner(info) && <Button variant="outline" size="sm" onClick={() => {clear(); void close();}}>{t('access.tryAgain')}</Button>}
        </div>
      )}
      {asked === 'open' && facts && closed && (
        <Question
          title={t('visitors.openTitle', {host: host ?? ''})} lines={opensAddress(t, facts)} action={t('visitors.openAddress')} busy={changing}
          onCancel={() => {clear(); setAsked(null);}} onGo={() => void open()}
        />
      )}
      {asked === 'close' && (
        <Question lines={[t(apps === 1 ? 'visitors.appsStopOne' : 'visitors.appsStopMany', {n: apps})]} action={t('visitors.turnOn')} busy={changing} onCancel={() => setAsked(null)} onGo={() => void close()} />
      )}
      <Said said={said} />
      {error && enabled && (
        <div className={errorClass === 'ipc' ? STATUS_INK_CLASS.warn : 'text-destructive'}>
          <p className="text-sm">
            {t(errorClass === 'ipc' ? 'forwarding.ipcFailed'
              : errorClass === 'auth' ? 'forwarding.authFailed'
                : errorClass === 'network' ? retryPending ? 'forwarding.networkFailed' : 'forwarding.failed'
                  : status === 'stalled' ? 'forwarding.reconnectFailed' : 'forwarding.failed')}
          </p>
          {errorClass === 'ipc' && <p className="mt-1 text-xs text-muted-foreground">{t('forwarding.ipcHint')}</p>}
          <p className="mt-1 font-mono text-xs text-muted-foreground wrap-anywhere">{error}</p>
        </div>
      )}
      {audienceNotice && (
        <p className={['partialUnscoped', 'ensureRescope', 'unbindHeld'].includes(audienceNotice.code) ? 'text-xs text-muted-foreground' : 'text-sm text-destructive'}>
          {t(`forwarding.${audienceNotice.code}`, {error: audienceNotice.detail ?? ''})}
        </p>
      )}
    </div>
  );
}
