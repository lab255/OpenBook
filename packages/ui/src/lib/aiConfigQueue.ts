/** Saves AI settings one at a time. The queue belongs to the library's client, not to the
 *  Settings screen, so closing and reopening Settings mid-save can't reorder two saves. */
import type {AiConfig, AiProvider, AiProviderSettings, AiStatus, DataClient} from '@book.dev/sdk';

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

const withoutKeys = (config: AiConfig): AiConfig =>
  JSON.parse(JSON.stringify(config, (key, value) => (key === 'apiKey' ? undefined : value)));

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
  private listeners = new Set<(save: SettledSave) => void>();

  constructor(private client: DataClient) {}

  onSettled(listener: (save: SettledSave) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Reads the status again if a save began or ended meanwhile: the answer may predate it. */
  async read(): Promise<{status: AiStatus; config: AiConfig}> {
    for (;;) {
      const version = this.version;
      const status = await this.client.aiStatus();
      if (version === this.version) return {status, config: (this.saved = normalize(status.config))};
    }
  }

  /** Saves the whole form now, or after the save in progress. The latest form wins. */
  save(form: AiConfig): void {
    const idle = !this.form;
    this.form = form;
    if (idle) void this.run(form);
  }

  private async run(first: AiConfig): Promise<void> {
    let next: AiConfig | null = first;
    while (next) {
      const sent: AiConfig = next;
      let accepted = false;
      let status: AiStatus | undefined;
      let error: string | undefined;
      this.version++;
      try {
        await this.client.aiSetConfig(sent);
        accepted = true;
        // Re-read the redacted config: neither new keys nor explicit-clear nulls
        // should be replayed by a later save.
        status = await this.client.aiStatus();
        this.saved = normalize(status.config);
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        if (accepted) this.saved = withoutKeys(sent);
      }
      this.version++;
      const truth = this.saved!;
      const form = this.form!;
      const merged = rebase(sent, form, truth);
      next = merged === truth ? null : merged;
      // Nothing to report if every refused change has been replaced since, or if the
      // next save will read the config back anyway.
      if (form !== sent && (accepted ? next : same(merged, form))) error = undefined;
      this.form = next;
      this.listeners.forEach((listener) => listener({sent, truth, status, error, saving: next !== null}));
    }
  }
}

const queues = new WeakMap<DataClient, AiConfigQueue>();

export function aiConfigQueue(client: DataClient): AiConfigQueue {
  const queue = queues.get(client) ?? new AiConfigQueue(client);
  queues.set(client, queue);
  return queue;
}
