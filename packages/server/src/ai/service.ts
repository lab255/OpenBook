import {existsSync, lstatSync, mkdirSync, realpathSync} from 'node:fs';
import path from 'node:path';
import {isHttps, isLocalModel, isLocalModelProvider, providerSettings, type AiConfig, type AiProvider, type AiProviderSettings, type AiSearchResponse, type AiStatus, type AiTasksResponse} from '@book.dev/sdk';
import type {Db} from '../db';
import {createEngine, MockEngine, OpenAiCompatEngine, type TranscriptionEngine, type AiEngine, type GenerateOptions} from './providers';
import {INDEXABLE_PAGES_SQL, assembleSearchResults, bm25Scores, buildIndex, cosine, pageRowsToDocs, parseTaskList, type Bm25Index, type SearchablePages} from './search';
import {WHISPER_MODEL} from './whisper';
import {SkillStore} from './skills';
import {downloadFile} from './download';
import {downloadPinned} from './pinnedDownload';
import {WHISPER_MODEL_PIN} from './runtimeManifest';

/**
 * The optional local-AI subsystem: holds the configured engine, the note
 * search index, and model downloads. Everything is best-effort and isolated —
 * a broken engine never affects the document APIs, and lexical search works
 * with no engine at all.
 *
 * Config persists in the `settings` table (works for embedded PGlite and
 * external Postgres alike). Models download into `<modelsDir>` (the data
 * directory on desktop, ~/.openbook/models otherwise).
 */

const DEFAULT_CONFIG: AiConfig = {provider: 'off'};

/**
 * Resolve one incoming API-key field against its stored value. The key is
 * WRITE-ONLY over the wire (the status route never returns it), so the settings
 * form saves back a config with the field blank — which must not wipe the secret.
 * Convention (see {@link AiProviderSettings.apiKey}):
 *   • `undefined` / blank / whitespace-only → PRESERVE the stored key (blank-on-save no-op);
 *   • a non-empty string                    → set the new (trimmed) key;
 *   • explicit `null`                        → CLEAR the stored key.
 */
function resolveKey(prev: string | null | undefined, next: string | null | undefined): string | undefined {
  if (next === null) return undefined; // explicit clear
  if (next === undefined) return prev ?? undefined; // omitted → preserve stored
  const v = next.trim();
  if (v === '') return prev ?? undefined; // blank / whitespace-only → preserve (no unclearable ghost key)
  return v; // new key (trimmed)
}

/**
 * Merge an incoming {@link AiConfig} over the stored one, preserving API keys the
 * client can't see (per {@link resolveKey}) and dropping the response-only
 * `apiKeySet` flags so they never get persisted. Covers the legacy flat `apiKey`
 * and every `providers[*].apiKey`. The provider map is OVERLAID onto the stored
 * one, not rebuilt from `next`: a provider omitted from a partial PUT keeps its
 * stored settings (and secret) untouched, while a provider present in `next`
 * replaces its entry with the incoming settings + its resolved key.
 */
function mergeStoredKeys(prev: AiConfig, next: AiConfig): AiConfig {
  const merged: AiConfig = {...next};
  delete merged.apiKeySet;
  const flat = resolveKey(prev.apiKey, next.apiKey);
  if (flat === undefined) delete merged.apiKey;
  else merged.apiKey = flat;
  const prevProviders = prev.providers ?? {};
  if (next.providers || prev.providers) {
    // Start from the stored providers so an OMITTED provider keeps its key…
    const out: Partial<Record<AiProvider, AiProviderSettings>> = {};
    for (const [p, settings] of Object.entries(prevProviders)) {
      const carried: AiProviderSettings = {...settings};
      delete carried.apiKeySet; // response-only flag never persists
      out[p as AiProvider] = carried;
    }
    // …then overlay each provider present in `next`, resolving its write-only key.
    for (const [p, settings] of Object.entries(next.providers ?? {})) {
      if (!settings || typeof settings !== 'object') continue; // ignore a malformed `{claude: null}` entry
      const safe: AiProviderSettings = {...settings};
      delete safe.apiKeySet;
      const key = resolveKey(prevProviders[p as AiProvider]?.apiKey, settings.apiKey);
      if (key === undefined) delete safe.apiKey;
      else safe.apiKey = key;
      out[p as AiProvider] = safe;
    }
    merged.providers = out as AiConfig['providers'];
  }
  if (next.transcription || prev.transcription) {
    merged.transcription = {...(next.transcription ?? prev.transcription!)};
    delete merged.transcription.apiKeySet;
    const key = resolveKey(prev.transcription?.apiKey, next.transcription?.apiKey);
    if (key === undefined) delete merged.transcription.apiKey;
    else merged.transcription.apiKey = key;
  }
  return merged;
}

/** A small, capable default for the in-process engine (~0.9 GB Q4). */
export const DEFAULT_MODEL_URL =
  'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf';

interface DownloadState {
  url: string;
  received: number;
  total: number | null;
  done: boolean;
  error?: string;
}

export class TranscriptionConfigError extends Error {}
export class ModelDownloadConfigError extends Error {}
/** What decides which model runs on the library's computer is chosen there. */
export class ElsewhereRefused extends Error {}

/** Whether a model file's name stays inside the models folder, also through links. */
function insideFolder(folder: string, name: string): boolean {
  const inside = (root: string, file: string): boolean => {
    const way = path.relative(root, file);
    return way !== '' && way.split(path.sep)[0] !== '..' && !path.isAbsolute(way);
  };
  const file = path.resolve(folder, name);
  if (path.isAbsolute(name) || !inside(path.resolve(folder), file)) return false;
  // What isn't there yet can't be a link. Whatever is there on the way must lead back into the folder.
  let there = file;
  while (there !== path.resolve(folder) && !lstatSync(there, {throwIfNoEntry: false})) there = path.dirname(there);
  if (there === path.resolve(folder)) return true;
  try {
    return inside(realpathSync(folder), realpathSync(there));
  } catch {
    return false; // a link to nothing
  }
}

const onBoth = (a: SearchablePages, b: SearchablePages): SearchablePages =>
  a && b ? new Set([...a].filter((id) => b.has(id))) : a ?? b;

export class AiService {
  private config: AiConfig = DEFAULT_CONFIG;
  private engine: AiEngine | null = null;
  private index: Bm25Index | null = null;
  /** The build under way, and the version of the pages it began with. */
  private building: {version: number; index: Promise<Bm25Index>} | null = null;
  private indexBuiltAt: Date | null = null;
  private indexVersion = 0; // bumped by page writes → stale index rebuilds
  private indexedVersion = -1;
  private download: DownloadState | null = null;
  private loaded = false;
  private readonly downloadsAbort = new AbortController();
  private pendingDownload?: Promise<void>;
  /** User-authored prompt/recipe skills (per-library markdown). */
  readonly skills: SkillStore;

  constructor(
    private readonly db: Db,
    private readonly modelsDir: string,
    /** MEET-3: lazily resolve the managed local audio backend. */
    private readonly localTranscription?: () => Promise<TranscriptionEngine | null>,
    private readonly localLifecycle?: {status(): Promise<NonNullable<AiStatus['transcription']>>; dispose(): Promise<void>; provision?(signal?: AbortSignal): Promise<void>},
  ) {
    this.skills = new SkillStore(db);
  }

  /** Mark the search index stale (call on any page write). */
  invalidateIndex(): void {
    this.indexVersion += 1;
  }

  private async loadConfig(): Promise<void> {
    if (this.loaded) return;
    const rows = await this.db.query<{value: AiConfig}>('SELECT value FROM settings WHERE key = \'ai\'');
    if (rows.length > 0 && rows[0].value && typeof rows[0].value === 'object') {
      this.config = {...DEFAULT_CONFIG, ...rows[0].value};
    }
    this.loaded = true;
    this.engine = createEngine(this.config, this.modelsDir);
    if (this.config.transcription?.provider === 'local') await this.startDownload(WHISPER_MODEL_PIN.url);
  }

  async getConfig(): Promise<AiConfig> {
    await this.loadConfig();
    return this.config;
  }

  /** `elsewhere`: what to tell somebody who isn't at the library's computer. They change nothing
   *  that decides which model runs there. */
  async setConfig(next: AiConfig, elsewhere?: string): Promise<AiConfig> {
    await this.loadConfig();
    const merged = mergeStoredKeys(this.config, {...DEFAULT_CONFIG, ...next});
    const changed = (provider: AiProvider): boolean => (['baseUrl', 'model'] as const)
      .some((field) => (providerSettings(merged, provider)[field] || '') !== (providerSettings(this.config, provider)[field] || ''));
    if (elsewhere && changed('mlx')) throw new ElsewhereRefused(elsewhere);
    if (elsewhere && (['openai', 'claude'] as const).some((provider) => changed(provider) && isLocalModel(merged, provider))) {
      throw new ElsewhereRefused(`From here, the address of an AI service must start with https. ${elsewhere}`);
    }
    const [audio, saved] = [merged.transcription, this.config.transcription];
    if (elsewhere && audio?.baseUrl && !isHttps(audio.baseUrl)
      && (audio.baseUrl !== saved?.baseUrl || (audio.model || '') !== (saved?.model || ''))) {
      throw new ElsewhereRefused(`From here, the address for transcription must start with https. ${elsewhere}`);
    }
    const file = providerSettings(merged, 'llama').model;
    if (elsewhere && file && changed('llama') && !insideFolder(this.modelsDir, file)) {
      throw new ElsewhereRefused(`From here, the model file must be inside the models folder. ${elsewhere}`);
    }
    this.config = merged;
    await this.engine?.dispose().catch(() => undefined);
    await this.db.query(
      `INSERT INTO settings (key, value) VALUES ('ai', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify(this.config)],
    );
    this.engine = createEngine(this.config, this.modelsDir);
    if (this.config.transcription?.provider === 'local') await this.startDownload(WHISPER_MODEL_PIN.url);
    return this.config;
  }

  /** Resolve once per request so config changes cannot bypass the paid gate. */
  async transcriptionBackend(): Promise<{engine: TranscriptionEngine; provider: 'local' | 'mock' | 'openai-compat'; model: string}> {
    const config = await this.getConfig();
    const audio = config.transcription;
    if (audio?.provider === 'off') {
      throw new TranscriptionConfigError('Transcription is off. Enable it in Settings → AI.');
    }
    if (audio?.provider === 'openai-compat') {
      return {engine: new OpenAiCompatEngine(audio.baseUrl?.trim() || 'https://api.openai.com', audio.model?.trim() || 'whisper-1', 'openai', audio.apiKey), provider: 'openai-compat', model: audio.model?.trim() || 'whisper-1'};
    }
    const local = await this.localTranscription?.();
    if (local) return {engine: local, provider: 'local', model: WHISPER_MODEL};
    if (config.provider === 'mock') return {engine: new MockEngine(), provider: 'mock', model: 'mock'};
    throw new TranscriptionConfigError('Local transcription is unavailable. Download the Whisper model and check the local runtime in Settings → AI.');
  }

  /** `pages` are the ones the caller may find ({@link PageStore.listablePageIds}). */
  async status(pages: SearchablePages): Promise<AiStatus> {
    await this.loadConfig();
    let ready = false;
    let detail: string | undefined;
    let embeddings = false;
    if (this.engine) {
      try {
        await (this.engine.check?.() ?? this.engine.ensureReady());
        ready = true;
        embeddings = typeof this.engine.embed === 'function';
      } catch (err) {
        detail = err instanceof Error ? err.message : String(err);
      }
    }
    return {
      config: this.config,
      transcription: await this.localLifecycle?.status(),
      ready,
      embeddings,
      detail,
      index: {
        pages: this.index ? new Set(this.index.docs.map((d) => d.pageId).filter((id) => !pages || pages.has(id))).size : 0,
        // This covers the whole library, so only somebody who may open all of it sees it.
        builtAt: pages ? null : (this.indexBuiltAt?.toISOString() ?? null),
      },
      download: this.download ?? undefined,
    };
  }

  // ── Note search ────────────────────────────────────────────────────────────

  /** The index, unless a page changed since it was built. */
  private currentIndex(): Bm25Index | null {
    return this.indexedVersion === this.indexVersion ? this.index : null;
  }

  /**
   * Build (or reuse) the lexical index over every live page. Whoever waits for the same
   * build shares it, but nobody gets one that began before a change they came after.
   */
  async ensureIndex(force = false): Promise<Bm25Index> {
    await this.loadConfig();
    const current = !force && this.currentIndex();
    if (current) return current;
    const version = this.indexVersion;
    if (!force && this.building?.version === version) return this.building.index;
    const building = {version, index: this.readPages(version)};
    this.building = building;
    try {
      return await building.index;
    } finally {
      if (this.building === building) this.building = null;
    }
  }

  private async readPages(version: number): Promise<Bm25Index> {
    // Every live page — including database rows (they're pages too).
    const rows = await this.db.query<{id: string; name: string | null; data: unknown}>(
      INDEXABLE_PAGES_SQL,
    );
    const index = buildIndex(pageRowsToDocs(rows));
    // A newer build may have finished first.
    if (version >= this.indexedVersion) {
      this.index = index;
      this.indexBuiltAt = new Date();
      this.indexedVersion = version;
    }
    return index;
  }

  /**
   * Rank the pages the caller may open and find for a query. `findable` asks for them
   * ({@link PageStore.listablePageIds}). Everything here (counts, scores, the cut, what
   * is embedded, `mode`) uses those pages only.
   *
   * A page counts when it was on the list before its text was read and still is
   * afterwards. After the model call, a page that has left the list is dropped.
   * Without `byMeaning` no model runs. A search never starts one: whoever types a query doesn't
   * wait for that.
   */
  async search(query: string, limit: number, findable: () => Promise<SearchablePages>, signal?: AbortSignal, byMeaning = true): Promise<AiSearchResponse> {
    await this.loadConfig();
    let pages = await findable();
    let index = this.currentIndex();
    if (!index) {
      index = await this.ensureIndex();
      pages = onBoth(pages, await findable());
    }
    const lexical = bm25Scores(index, query, pages).slice(0, limit * 4);

    let mode: AiSearchResponse['mode'] = 'lexical';
    let ranked = lexical;

    // Hybrid: embed the query + the lexical candidates and blend the scores.
    if (byMeaning && this.engine?.embed && lexical.length > 0 && (await this.engine.running?.() ?? true)) {
      try {
        signal?.throwIfAborted();
        await this.engine.ensureReady(signal);
        signal?.throwIfAborted();
        const texts = [query, ...lexical.map(({i}) => index.docs[i].text)];
        const vectors = await this.engine.embed(texts, signal);
        const queryVec = vectors[0];
        const maxLex = lexical[0]?.score || 1;
        ranked = lexical
          .map(({i, score}, at) => ({
            i,
            score: 0.5 * (score / maxLex) + 0.5 * cosine(queryVec, vectors[at + 1]),
          }))
          .sort((a, b) => b.score - a.score);
        mode = 'hybrid';
      } catch {
        // engine hiccup → lexical results still stand
      }
      const now = await findable();
      ranked = ranked.filter(({i}) => !now || now.has(index.docs[i].pageId));
    }

    // One result per page (best chunk wins).
    return {results: assembleSearchResults(index, ranked, query, limit), mode};
  }

  // ── Generation ─────────────────────────────────────────────────────────────

  private async readyEngine(signal?: AbortSignal): Promise<AiEngine> {
    await this.loadConfig();
    if (!this.engine) throw new Error('AI is turned off — pick a provider in Settings → AI.');
    signal?.throwIfAborted();
    await this.engine.ensureReady(signal);
    return this.engine;
  }

  /**
   * Resolve the engine for an agent run. With no override (or one that matches
   * the configured default) returns the cached default engine. A per-conversation
   * override builds a TRANSIENT engine from that provider's stored settings —
   * the caller must `dispose()` it when `transient` is true. Either way the
   * engine is readied (so a bad key / unreachable endpoint surfaces here).
   * A model that may run on this computer is the saved one. Only `atComputer`, for the person
   * who sits there, can name another at an address of their own, as for Ollama.
   */
  async engineForRequest(override?: {provider?: AiProvider; model?: string; atComputer?: boolean}, signal?: AbortSignal): Promise<{engine: AiEngine; transient: boolean}> {
    await this.loadConfig();
    const provider = override?.provider;
    const model = override?.model;
    const defaultModel = providerSettings(this.config, this.config.provider).model ?? '';
    const usesDefault = (!provider || provider === this.config.provider) && (!model || model === defaultModel);
    if (usesDefault) {
      return {engine: await this.readyEngine(signal), transient: false};
    }
    const used = provider ?? this.config.provider;
    const mayName = !isLocalModel(this.config, used) || (override?.atComputer === true && !isLocalModelProvider(used));
    if (model && !mayName && model !== providerSettings(this.config, used).model) {
      throw new Error('Only the local model saved in Settings → AI can be used. Choose another one there.');
    }
    const engine = createEngine(this.config, this.modelsDir, {provider, model});
    if (!engine) throw new Error('That AI provider is turned off — configure it in Settings → AI.');
    try {
      signal?.throwIfAborted();
      await engine.ensureReady(signal);
      return {engine, transient: true};
    } catch (error) {
      await engine.dispose().catch(() => undefined);
      throw error;
    }
  }

  async generate(prompt: string, opts: GenerateOptions): Promise<string> {
    const engine = await this.readyEngine();
    return engine.generate(prompt, opts);
  }

  /** Whether the active engine can do native (OpenAI-style) tool-calling. */
  async supportsTools(): Promise<boolean> {
    try {
      const engine = await this.readyEngine();
      return engine.supportsTools ? await engine.supportsTools() : false;
    } catch {
      return false;
    }
  }

  /** Break a goal into a clean list of actionable tasks. */
  async tasks(goal: string, context?: string): Promise<AiTasksResponse> {
    const engine = await this.readyEngine();
    const raw = await engine.generate(
      `Goal: ${goal}\n${context ? `Context:\n${context.slice(0, 2000)}\n` : ''}Break this goal into its concrete tasks.`,
      {
        system:
          'You turn a goal into a short checklist of concrete, doable tasks.\n' +
          'Reply with ONLY a numbered list of 3–8 tasks — nothing else (no title, no preamble, no explanation, no sub-bullets).\n' +
          'Each task is one short line that starts with an imperative verb and names a specific, independently-doable step.\n' +
          'Example — for the goal "Launch the beta":\n' +
          '1. Finalize the beta feature list\n2. Write the landing page copy\n3. Set up the sign-up form\n4. Email the waitlist',
        maxTokens: 400,
        temperature: 0.4,
        onToken: () => undefined,
      },
    );
    return {tasks: parseTaskList(raw)};
  }

  /** Continue a document from its current text (streamed via onToken). */
  async complete(text: string, instruction: string | undefined, opts: GenerateOptions): Promise<string> {
    const engine = await this.readyEngine();
    return engine.generate(
      `${instruction ? `Instruction: ${instruction}\n\n` : ''}Document so far:\n---\n${text.slice(-4000)}\n---\nContinue the document from exactly where it ends.`,
      {
        ...opts,
        system:
          opts.system ??
          'You continue the user\'s document from where it stops.\n' +
            'Write ONLY the next part of the text — no preamble, no labels, no surrounding quotes, no markdown code fences.\n' +
            'Match the document\'s language, tone, formatting, and point of view, and pick up the current sentence or section naturally.',
      },
    );
  }

  // ── Model downloads (llama provider) ───────────────────────────────────────

  async startDownload(url = DEFAULT_MODEL_URL): Promise<DownloadState> {
    this.downloadsAbort.signal.throwIfAborted();
    await this.loadConfig();
    if (this.download && !this.download.done && !this.download.error) return this.download;
    let fileName: string;
    try {
      fileName = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'model.gguf');
    } catch {
      throw new ModelDownloadConfigError('Invalid model download URL or filename encoding.');
    }
    if (fileName !== path.basename(fileName) || fileName === '.' || fileName === '..' || fileName.includes('\\')) throw new ModelDownloadConfigError('Invalid model filename');
    mkdirSync(this.modelsDir, {recursive: true});
    const dest = path.join(this.modelsDir, fileName);
    const state: DownloadState = {url, received: 0, total: null, done: false};
    this.download = state;

    this.pendingDownload = (async () => {
      try {
        if (fileName === WHISPER_MODEL) {
          // Never allow an arbitrary URL to populate the managed Whisper filename.
          const runtimeError = await this.localLifecycle?.provision?.(this.downloadsAbort.signal).then(() => undefined, (e: unknown) => e);
          this.downloadsAbort.signal.throwIfAborted();
          await downloadPinned(WHISPER_MODEL_PIN, dest, (progress) => Object.assign(state, progress), this.downloadsAbort.signal);
          state.done = true;
          if (runtimeError) state.error = runtimeError instanceof Error ? runtimeError.message : String(runtimeError);
        } else if (existsSync(dest)) {
          state.done = true;
          state.received = state.total ?? 0;
        } else {
          await downloadFile(url, dest, (progress) => Object.assign(state, progress), undefined, this.downloadsAbort.signal);
          state.done = true;
        }
        // Auto-select the downloaded model for the llama provider.
        if (fileName !== WHISPER_MODEL && this.config.provider === 'llama' && !this.config.model) {
          await this.setConfig({...this.config, model: fileName});
        }
      } catch (err) {
        state.error = err instanceof Error ? err.message : String(err);
      }
    })();

    return state;
  }

  async dispose(): Promise<void> {
    this.downloadsAbort.abort();
    await Promise.all([this.pendingDownload, this.engine?.dispose().catch(() => undefined), this.localLifecycle?.dispose()]);
  }
}
