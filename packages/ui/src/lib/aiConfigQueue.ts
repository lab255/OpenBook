/** Saves AI settings one at a time. The queue belongs to the library's client, not to the
 *  Settings screen, so closing and reopening Settings mid-save can't reorder two saves. */
import {getServerToken, type AiConfig, type AiProvider, type AiProviderSettings, type AiStatus, type DataClient} from '@book.dev/sdk';
import {showToast} from '@/components/ui/toast';
import {t} from '@/i18n';
import {agentConversation} from '@/lib/agentConversation';
import {isAway, watchPerson} from '@/lib/person';

/**
 * Migrate a legacy single-provider config (flat model/baseUrl/apiKey, which
 * belonged to the then-active provider) into the per-provider `providers` map,
 * so the UI always edits the new shape and switching the default can't lose a
 * provider's settings.
 */
function normalize(c: AiConfig): AiConfig {
  const providers: Partial<Record<AiProvider, AiProviderSettings>> = {...(c.providers ?? {})};
  const hasLegacy =
    c.model !== undefined || c.baseUrl !== undefined || c.apiKey != null || c.apiKeySet !== undefined || c.autoStart !== undefined;
  if (hasLegacy && !providers[c.provider]) {
    // The status config is redacted, so `apiKey` is never a real value here; carry
    // the `apiKeySet` signal so the form knows a key is stored without holding it.
    providers[c.provider] = {model: c.model, baseUrl: c.baseUrl, apiKeySet: c.apiKeySet, autoStart: c.autoStart};
  }
  return {provider: c.provider, providers, effort: c.effort, thinking: c.thinking, transcription: c.transcription};
}

type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null;

/** `onto`, with each field that differs between `from` and `mine` taken from `mine`.
 *  Returns `onto` itself when that changes nothing. */
export function rebase<T>(from: T, mine: T, onto: T): T {
  if (![from, mine, onto].some(isObject)) return mine === from ? onto : mine;
  const [a, b, c] = [from, mine, onto].map((v): Fields => (isObject(v) ? v : {}));
  const out: Fields = {};
  let changed = false;
  for (const key of Object.keys({...a, ...b, ...c})) {
    out[key] = rebase(a[key], b[key], c[key]);
    changed ||= out[key] !== c[key];
  }
  return changed ? (out as T) : onto;
}

const same = (a: AiConfig, b: AiConfig) => rebase(a, b, a) === a;

/** What the server holds once it accepts `config`: "a key is set" in place of the key. */
const redact = (config: AiConfig): AiConfig => JSON.parse(JSON.stringify(config, (_, value) => {
  if (!isObject(value) || !('apiKey' in value)) return value;
  const {apiKey, ...rest} = value;
  return typeof apiKey === 'string' && apiKey.trim() ? {...rest, apiKeySet: true} : rest;
}));

const carriesKey = (config: AiConfig): boolean =>
  [config.transcription, ...Object.values(config.providers ?? {})].some((part) => part?.apiKey?.trim());

const reportLost = () => showToast({message: t('ai.saveLost')});

export interface SettledSave {
  sent: AiConfig;
  /** What the server has now, as far as we know. */
  truth: AiConfig;
  status?: AiStatus;
  /** Set when something the person entered was not saved, or could not be read back. */
  error?: string;
  /** Another save follows at once. */
  saving: boolean;
}

class AiConfigQueue {
  /** The form being saved, or waiting to be. It can hold a typed key, so it goes when the save ends. */
  form: AiConfig | null = null;
  /** The last config the server gave us. It never holds a key. */
  private saved: AiConfig | null = null;
  private version = 0;
  private running = false;
  private inFlight?: Promise<unknown>;
  private listeners = new Set<(save: SettledSave) => void>();
  /** A save is waiting for the person to sign in again. */
  held = false;
  private heldListeners = new Set<() => void>();
  /** The server takes saves from here without a sign-in: it knows this computer as its
   *  owner's, or has accepted one. That depends on how we reach it, so it holds for as
   *  long as the client does. */
  private trusted = false;
  private resume = () => {};

  constructor(private client: DataClient) {}

  /** What a screen should show: the form on its way, or what the server has. */
  get current(): AiConfig | null {
    return this.form ?? this.saved;
  }

  onSettled(listener: (save: SettledSave) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  onHeld = (listener: () => void): (() => void) => {
    this.heldListeners.add(listener);
    return () => { this.heldListeners.delete(listener); };
  };

  private setHeld(held: boolean): void {
    if (held === this.held) return;
    this.held = held;
    this.heldListeners.forEach((listener) => listener());
  }

  /** Only the server can tell: an address can't, since a forwarded library shares it. This
   *  is the same fact it checks before it accepts a save. */
  private async askOwnComputer(): Promise<void> {
    const info = await this.client.getInstanceInfo().catch(() => null);
    if (info?.localOwner === true || info?.you.verifiedVia === 'local') this.trusted = true;
  }

  /** The token for a library on another computer. */
  private get token(): string | null {
    return getServerToken(this.client.connectionBaseUrl);
  }

  /** An agent token (`obat_`) replaces the sign-in, so signing in changes nothing. */
  private get needsSignIn(): boolean {
    return isAway() && !this.trusted && !this.token?.startsWith('obat_');
  }

  /** Waits for a save in flight, and reads again if another began meanwhile: the answer
   *  may predate it. */
  async read(): Promise<{status: AiStatus; config: AiConfig}> {
    for (;;) {
      await this.inFlight?.catch(() => {});
      const version = this.version;
      const status = await this.client.aiStatus();
      if (version === this.version) return {status, config: (this.saved = normalize(status.config))};
    }
  }

  /** Saves the whole form now, or after the save in progress. The latest form wins. */
  save(form: AiConfig): void {
    this.form = form;
    if (this.running) this.resume();
    else void this.run();
  }

  private async run(): Promise<void> {
    this.running = true;
    let sent: AiConfig | null = null;
    let left = false;
    let refused: AiConfig | null = null;
    // What is waiting belongs to the person who left. It must not go out as someone else.
    const stopWatching = watchPerson((changed) => {
      if (changed) {
        if (this.form && this.form !== sent) reportLost();
        this.form = null;
        left = true;
      }
      this.resume();
    });
    while (this.form) {
      // A server token may be enough, and only a save can tell. If it isn't, wait.
      if (this.needsSignIn && (!this.token || this.form === refused)) {
        const back = new Promise<void>((resolve) => { this.resume = resolve; });
        await Promise.race([this.askOwnComputer(), back]);
        if (this.needsSignIn && this.form) {
          this.setHeld(true);
          await back;
        }
        continue;
      }
      this.setHeld(false);
      sent = this.form;
      left = false;
      const signedOut = isAway();
      let accepted = false;
      let status: AiStatus | undefined;
      let error: string | undefined;
      this.version++;
      try {
        this.inFlight = this.client.aiSetConfig(sent);
        await this.inFlight;
        accepted = true;
        this.trusted ||= signedOut;
        // Re-read the redacted config: neither new keys nor explicit-clear nulls
        // should be replayed by a later save.
        if (!left && !this.needsSignIn) status = await this.client.aiStatus();
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        // The server can quote what it refused, and a key must never be on screen.
        if (!accepted && carriesKey(sent)) error = t('ai.saveLost');
        // Something changed elsewhere may be why: the next save starts from what there is now.
        if (!accepted && !left && !this.needsSignIn) status = await this.client.aiStatus().catch(() => undefined);
      }
      this.inFlight = undefined;
      this.version++;
      if (left) {
        if (!accepted) reportLost();
        continue; // Any form here is the new person's.
      }
      if (!accepted && this.needsSignIn) {
        refused = sent;
        sent = null; // Refused for want of a sign-in, so it is waiting again.
        continue;
      }
      if (status) agentConversation(this.client).applyStatus(status);
      if (status) this.saved = normalize(status.config);
      else if (accepted) this.saved = redact(sent);
      const truth: AiConfig = this.saved!;
      const form: AiConfig = this.form;
      const merged = rebase(sent, form, truth);
      const next = merged === truth ? null : merged;
      // Nothing to report if every refused change has been replaced since, or if the
      // next save will read the config back anyway.
      if (form !== sent && (accepted ? next : same(merged, form))) error = undefined;
      this.form = next;
      if (error && !accepted && !this.listeners.size) reportLost();
      const settled = {sent, truth, status, error, saving: next !== null};
      sent = null;
      this.listeners.forEach((listener) => listener(settled));
    }
    this.setHeld(false);
    stopWatching();
    this.running = false;
  }
}

const queues = new WeakMap<DataClient, AiConfigQueue>();

export function aiConfigQueue(client: DataClient): AiConfigQueue {
  const queue = queues.get(client) ?? new AiConfigQueue(client);
  queues.set(client, queue);
  return queue;
}
