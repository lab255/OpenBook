import {useEffect, useRef, useState, type ReactNode, type Ref} from 'react';
import {Check, ChevronDown, ChevronRight, Copy, Loader2} from 'lucide-react';
import type {AgentTokenMeta, CreatedAgentToken, DataClient, SiteVisibility} from '@book.dev/sdk';
import {useData} from '@/data';
import {useForwarding, useTranslation} from '@/providers';
import type {TKey} from '@/i18n';
import {Button} from '@/components/ui/button';
import {copyText} from '@/lib/pageActions';
import {STATUS_INK_CLASS} from '@/lib/statusStyles';
import {cn} from '@/lib/utils';

/** The desktop app's local agent endpoint (`DEFAULT_PORT` in its host). */
const LOCAL_ORIGIN = 'http://127.0.0.1:4319';
const LOCAL_ENDPOINT = `${LOCAL_ORIGIN}/api/mcp`;
const HIDDEN_TOKEN = 'obat_••••••••';

/** Takes OpenBook out of Claude Code again. Revoking a token doesn't. */
export const CLAUDE_CODE_REMOVE = 'claude mcp remove --scope user openbook';

/** How often to look for the first request, and when to offer help instead of only waiting. */
export const POLL_MS = 2_000;
export const SLOW_POLL_MS = 10_000;
export const HELP_AFTER_MS = 120_000;

/**
 * The finished command. `--scope user` makes it work from every folder; the default scope
 * covers only the folder the command was run in. `--header` takes several values, so it
 * comes last.
 */
export function claudeCodeCommand(endpoint: string, token: string): string {
  return `claude mcp add --transport http --scope user openbook ${endpoint} --header "Authorization: Bearer ${token}"`;
}

/**
 * The address of the open library when it isn't this computer's own one, else null. A token
 * works only for the library that made it, while the local endpoint and the web address both
 * belong to this computer's library, so neither may be offered for another one. Read from
 * the client, which is what creates the token.
 */
export function otherLibraryAddress(client: DataClient): string | null {
  const url = client.connectionBaseUrl;
  return url && url !== LOCAL_ORIGIN ? url : null;
}

/** The address apps use over the web, or null while nothing answers there. */
export function useRemoteEndpoint(): string | null {
  const {publishedHost} = useForwarding();
  return publishedHost ? `https://${publishedHost}/api/mcp` : null;
}

/** Scopes at which an address turns away callers that aren't signed in, apps included. */
const CLOSED_SCOPE: Partial<Record<SiteVisibility, TKey>> = {
  restricted: 'forwarding.visibility.private',
  authenticated: 'forwarding.visibility.authenticated',
  members: 'forwarding.visibility.members',
};

/** Why remote apps can't get in, if they can't: the address is off, offline or closed. */
function RemoteNotice() {
  const {t} = useTranslation();
  const {enabled, publishedHost, siteVisibility, siteVisibilityUnread} = useForwarding();
  const tab = t('settings.tab.sharing');
  const setting = t('forwarding.visibility.label');
  const closed = siteVisibility ? CLOSED_SCOPE[siteVisibility] : undefined;
  let notice: string | null = null;
  if (!enabled) notice = t('agents.remoteNoAddress', {toggle: t('forwarding.toggle'), tab});
  else if (!publishedHost) notice = t('agents.remoteOffline', {tab});
  else if (closed) notice = t('agents.remoteClosed', {setting, value: t(closed), tab});
  else if (siteVisibilityUnread) notice = t('agents.remoteUnread', {setting, tab});
  return notice && <p className="text-xs text-muted-foreground">{notice}</p>;
}

/** One value on its own full-width line, so a narrow window wraps it instead of cutting it. */
function CopyBlock({label, value, shown = value, copyLabel, primary = false, onCopied}: {
  label?: string;
  value: string;
  /** What to display when it differs from what is copied (a hidden token). */
  shown?: string;
  copyLabel: string;
  primary?: boolean;
  onCopied?: () => void;
}) {
  const {t} = useTranslation();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    if (!(await copyText(value))) return;
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
    onCopied?.();
  };
  return (
    <div className="flex flex-col gap-1.5">
      {label && <span className="text-xs font-medium">{label}</span>}
      <pre className="whitespace-pre-wrap rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs leading-relaxed break-words">
        <code>{shown}</code>
      </pre>
      <div>
        <Button variant={primary ? 'default' : 'secondary'} size="sm" onClick={() => void copy()}>
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? t('agents.copied') : copyLabel}
        </Button>
      </div>
    </div>
  );
}

/** The library's address for remote apps, shown for as long as remote access is on. */
export function RemoteAddress() {
  const {t} = useTranslation();
  const endpoint = useRemoteEndpoint();
  return (
    <div className="flex flex-col gap-2">
      {endpoint && <CopyBlock label={t('agents.remoteAddress')} value={endpoint} copyLabel={t('agents.copyAddress')} />}
      <RemoteNotice />
    </div>
  );
}

/** Look for the token's first request, or its end, less often once it is taking long. */
function useTokenWatch(id: string, settled: boolean, slow: boolean, onTokens: (tokens: AgentTokenMeta[]) => void): void {
  const client = useData();
  useEffect(() => {
    if (settled) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(() => void look(), slow ? SLOW_POLL_MS : POLL_MS);
    };
    const look = async () => {
      try {
        const {tokens} = await client.listAgentTokens();
        if (!live) return;
        if (tokens.some((token) => token.id === id && (token.lastUsedAt || token.revoked))) {
          onTokens(tokens);
          return;
        }
      } catch {
        // The server may be restarting. The next look finds out.
      }
      if (live) next();
    };
    next();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, id, slow, settled, onTokens]);
}

/** What was copied from the panel, the latest last. */
export type Copied = 'command' | 'address' | 'token';

/** Which way of setting up was finished, so a first request can come. The token alone isn't enough. */
function finishedSetup(copied: readonly Copied[]): 'claude' | 'other' | null {
  if (copied[copied.length - 1] === 'command') return 'claude';
  if (copied.includes('address') && copied.includes('token')) return 'other';
  return copied.includes('command') ? 'claude' : null;
}

/**
 * What to do with a token that was just created: one finished command, then a wait for the
 * first request. The token is shown until something is copied, and can be copied until the
 * panel is closed. Closing it is always possible, so the wait has a way out.
 *
 * What was copied, and how the token stands, are the screen's to keep: this panel goes away
 * while the agent API is off, and must not show the token again when it comes back.
 */
export function AgentTokenSetup({created, current, local, otherLibrary, copied, titleRef, onCopied, onTokens, onClose}: {
  created: CreatedAgentToken;
  /** The token as the list has it now; undefined until the list has been read again. */
  current: AgentTokenMeta | undefined;
  /** The open library is this computer's own, and the app opens its endpoint for agents. */
  local: boolean;
  /** See {@link otherLibraryAddress}. */
  otherLibrary: string | null;
  copied: readonly Copied[];
  /** The panel's title, for the screen to move focus to when the token is new. */
  titleRef: Ref<HTMLSpanElement>;
  onCopied: (what: Copied) => void;
  onTokens: (tokens: AgentTokenMeta[]) => void;
  onClose: () => void;
}) {
  const {t} = useTranslation();
  const {token, meta} = created;
  const remoteEndpoint = useRemoteEndpoint();
  const endpoint = !local ? null : meta.remote ? remoteEndpoint : LOCAL_ENDPOINT;
  const revoked = Boolean(current?.revoked);
  const used = Boolean(current?.lastUsedAt);

  const [otherOpen, setOtherOpen] = useState(false);
  const [late, setLate] = useState(false);
  useTokenWatch(meta.id, used || revoked, late, onTokens);

  const finished = finishedSetup(copied);
  const didCopy = (what: Copied) => {
    onCopied(what);
    setLate(false);
  };
  useEffect(() => {
    if (!finished || used || revoked || late) return;
    const timer = setTimeout(() => setLate(true), HELP_AFTER_MS);
    return () => clearTimeout(timer);
  }, [finished, used, revoked, late]);

  if (revoked) {
    return (
      <div role="status" className="flex flex-col gap-3 rounded-md border border-border bg-muted/40 p-3">
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">{t('agents.setupRevoked', {name: meta.name})}</span>
          <span className="text-xs text-muted-foreground">{t('agents.setupRevokedHint')}</span>
        </div>
        <div>
          <Button variant="secondary" size="sm" onClick={onClose}>{t('agents.revealDone')}</Button>
        </div>
      </div>
    );
  }

  const hidden = used || copied.includes('command') || copied.includes('token');
  const shownToken = hidden ? HIDDEN_TOKEN : token;
  const tokenBlock = (
    <CopyBlock label={t('agents.tokenLabel')} value={token} shown={shownToken} copyLabel={t('agents.copyToken')} onCopied={() => didCopy('token')} />
  );

  let status: ReactNode = null;
  if (used) {
    status = (
      <>
        <p className={cn('flex items-center gap-1.5 text-sm font-medium', STATUS_INK_CLASS.ok)}>
          <Check className="h-4 w-4 shrink-0" aria-hidden />
          {t('agents.firstRequest', {name: meta.name})}
        </p>
        <p className="text-xs text-muted-foreground">
          {t(meta.scope === 'write' ? 'agents.canWrite' : 'agents.canRead')} {t('agents.firstRequestHint')}
        </p>
      </>
    );
  } else if (finished && late) {
    status = (
      <>
        <p className="text-sm font-medium">{t('agents.noRequest', {name: meta.name})}</p>
        <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-muted-foreground">
          {finished === 'claude' ? (
            <>
              <li>{t('agents.noRequestSession')}</li>
              <li>{t('agents.noRequestMissing')}</li>
              <li>{t('agents.noRequestExists', {command: CLAUDE_CODE_REMOVE})}</li>
            </>
          ) : (
            <li>{t('agents.noRequestOther')}</li>
          )}
        </ul>
      </>
    );
  } else if (finished) {
    status = (
      <>
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
          {t('agents.waiting', {name: meta.name})}
        </p>
        <p className="text-xs text-muted-foreground">{t(finished === 'claude' ? 'agents.waitingHint' : 'agents.waitingHintOther')}</p>
      </>
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border border-border bg-muted/40 p-3">
      <div className="flex flex-col gap-1">
        <span ref={titleRef} tabIndex={-1} className="text-sm font-medium outline-none">
          {t(endpoint ? 'agents.setupTitle' : 'agents.revealTitle')}
        </span>
        <span className="text-xs text-muted-foreground">
          {hidden ? t('agents.tokenHidden', {done: t('agents.revealDone')}) : t(endpoint ? 'agents.setupHint' : 'agents.revealHint')}
        </span>
      </div>

      {endpoint && (
        <CopyBlock
          value={claudeCodeCommand(endpoint, token)}
          shown={claudeCodeCommand(endpoint, shownToken)}
          copyLabel={t('agents.localMcpCopy')}
          primary={!used}
          onCopied={() => didCopy('command')}
        />
      )}
      {endpoint && <p className="text-xs text-muted-foreground">{t('agents.commandKeepsToken')}</p>}
      {local && meta.remote && <RemoteNotice />}
      {otherLibrary && <p className="text-xs text-muted-foreground">{t('agents.otherLibrary', {address: otherLibrary})}</p>}
      {endpoint === LOCAL_ENDPOINT && (
        <p className="text-xs text-muted-foreground">{t('agents.localMcpPortWarn')}</p>
      )}

      {endpoint ? (
        <>
          <div>
            <Button variant="secondary" size="sm" aria-expanded={otherOpen} onClick={() => setOtherOpen((open) => !open)}>
              {otherOpen ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
              {t('agents.otherApp')}
            </Button>
          </div>
          {otherOpen && (
            <div className="flex flex-col gap-3">
              <p className="text-xs text-muted-foreground">{t('agents.otherAppHint')}</p>
              <CopyBlock label={t('agents.addressLabel')} value={endpoint} copyLabel={t('agents.copyAddress')} onCopied={() => didCopy('address')} />
              {tokenBlock}
            </div>
          )}
        </>
      ) : (
        tokenBlock
      )}

      {/* Mounted from the start: many screen readers don't announce a status region that
          appears together with its text. */}
      <div>
        <div role="status" className={cn(status && 'flex flex-col gap-1 pb-3')}>
          {status}
        </div>
        <Button variant={used ? 'default' : 'secondary'} size="sm" onClick={onClose}>
          {t('agents.revealDone')}
        </Button>
      </div>
    </div>
  );
}
