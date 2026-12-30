import {useCallback, useEffect, useState} from 'react';
import {WEB_PAGE_LIMITS, type AgentTokenMeta, type AgentWebEntry, type AgentWebLog} from '@book.dev/sdk';
import {useData} from '@/data';
import {useTranslation} from '@/providers';
import {Button} from '@/components/ui/button';
import {SettingsSection, SettingsToggle} from '@/components/settings/primitives';
import {cn} from '@/lib/utils';

const PART = 10;

/** Only these need the switch: it works over the internet, may write, and is still good. */
const canHaveIt = (token: AgentTokenMeta): boolean =>
  token.remote && token.scope === 'write' && !token.revoked && !(token.expiresAt && Date.parse(token.expiresAt) <= Date.now());

/**
 * "Save web pages": a switch for each app that connects over the web, and the addresses that
 * apps asked this library to open. An address can carry text out, so the owner is told what a
 * tricked app can do with it, and can see what was sent.
 */
export default function AgentWebPages({tokens, remoteEnabled, allowed, onChanged, cleanError}: {
  tokens: AgentTokenMeta[];
  /** Whether apps can reach the library over the web now. The list stays when they can't. */
  remoteEnabled: boolean;
  /** Whether the server saves web pages for apps at all. */
  allowed: boolean;
  onChanged: (token: AgentTokenMeta) => void;
  cleanError: (error: unknown) => string;
}) {
  const client = useData();
  const {t, locale} = useTranslation();
  const [log, setLog] = useState<AgentWebLog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (before?: string) => {
    try {
      const part = await client.listAgentWebPages({before, limit: PART});
      setLog((shown) => before && shown ? {entries: [...shown.entries, ...part.entries], more: part.more} : part);
    } catch (e) {
      setError(t('agents.webPagesUnread', {error: cleanError(e)}));
    }
  }, [client, cleanError, t]);
  useEffect(() => { void load(); }, [load]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { setError(cleanError(e)); } finally { setBusy(false); }
  };
  const turn = (token: AgentTokenMeta, on: boolean) => run(async () => {
    onChanged(await client.setAgentTokenWebPages(token.id, on));
    await load();
  });

  const apps = tokens.filter(canHaveIt);
  const nameOf = (entry: AgentWebEntry): string => entry.tokenName || tokens.find(({id}) => id === entry.tokenId)?.preview || '—';
  const aside = (entry: AgentWebEntry): string => [
    entry.kind === 'redirect' ? t('agents.webPagesRedirected') : null,
    entry.kind === 'on' || entry.kind === 'off' ? entry.by : nameOf(entry),
    entry.cut ? t('agents.webPagesCut') : null,
    new Date(entry.at).toLocaleString(locale, {dateStyle: 'medium', timeStyle: 'short'}),
  ].filter(Boolean).join(' · ');

  if (!remoteEnabled && !log?.entries.length && !error) return null;
  return (
    <SettingsSection title={t('agents.webPagesTitle')} description={remoteEnabled ? t('agents.webPagesRisk') : undefined}>
      {!allowed && <p className="text-xs text-muted-foreground">{t('agents.webPagesServerOff')}</p>}
      {remoteEnabled && apps.length === 0 && (
        <p className="text-xs text-muted-foreground">{t('agents.webPagesNone', {remote: t('agents.remoteScopeRemote'), write: t('agents.scopeWrite')})}</p>
      )}
      {remoteEnabled && apps.map((token) => (
        <SettingsToggle
          key={token.id}
          label={token.name || token.preview}
          spokenName={`${t('agents.webPagesTitle')}: ${token.name || token.preview}`}
          hint={token.preview}
          checked={token.webPages === true}
          onCheckedChange={(on) => void turn(token, on)}
          // Turning it off must always work.
          disabled={busy || (!allowed && !token.webPages)}
          dimmed={busy || !allowed}
        />
      ))}
      {remoteEnabled && (
        <p className="text-xs text-muted-foreground">
          {t('agents.webPagesLimits', {hour: WEB_PAGE_LIMITS.hour, day: WEB_PAGE_LIMITS.day, local: t('agents.remoteScopeLocal'), write: t('agents.scopeWrite')})}
        </p>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

      {log && (
        <section className="flex flex-col gap-2">
          <h5 className="text-sm font-medium">{t('agents.webPagesList')}</h5>
          <p className="text-xs text-muted-foreground">{t('agents.webPagesListHint')}</p>
          {log.entries.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t('agents.webPagesEmpty')}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {log.entries.map((entry) => (
                <li key={entry.id} className="flex min-w-0 flex-col gap-0.5">
                  {/* Text from an agent or a site: shown in full, and never as a link. */}
                  <span className={cn('break-all text-sm', (entry.kind === 'on' || entry.kind === 'off') && 'text-muted-foreground')}>
                    {entry.kind === 'on' ? t('agents.webPagesOn', {name: nameOf(entry)})
                      : entry.kind === 'off' ? t('agents.webPagesOff', {name: nameOf(entry)}) : entry.address}
                  </span>
                  <span className="text-xs text-muted-foreground">{aside(entry)}</span>
                </li>
              ))}
            </ul>
          )}
          {log.more && (
            <div>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => load(log.entries[log.entries.length - 1]?.id))}>
                {t('agents.webPagesMore')}
              </Button>
            </div>
          )}
        </section>
      )}
    </SettingsSection>
  );
}
