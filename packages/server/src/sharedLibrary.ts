import {
  LedgerError,
  PageRevisionConflictError,
  PageTrashedError,
  RowLinksError,
  TrashOperationBlockedError,
  type DataClient,
} from '@book.dev/sdk';
import {LocalDataClient} from './localClient';

/**
 * One in-browser library, shared by every tab of the same browser.
 *
 * PGlite keeps the whole database in memory and copies changed files to
 * IndexedDB after each write. Two tabs that each open it overwrite one another's
 * files: rows vanish, and writes at the same moment leave a database that no
 * longer opens. So exactly one tab, the owner, opens it. The owner holds a Web
 * Lock for as long as it lives; the other tabs send it their {@link DataClient}
 * calls, as they would to a server, and queue for the lock. When the owner
 * closes, reloads or crashes, the browser gives the lock to the next tab.
 *
 * The tabs share whole client calls, not SQL. A transaction therefore runs
 * entirely inside the owner and dies with it. (`@electric-sql/pglite/worker`
 * forwards single statements: when its leader goes away in the middle of a
 * transaction, the remaining statements commit on their own at the next one.)
 */

/** Why the library can't be used right now; `null` when nothing is wrong. */
export type LibraryProblem =
  /** Without Web Locks: another tab has the library, and tabs can't share it. */
  | 'open-elsewhere'
  /** A tab from a release without this lock still has the database open. */
  | 'old-tab'
  /** The owner holds the lock but doesn't answer (its tab is suspended, say). */
  | 'not-responding'
  /** The database itself failed to open. */
  | 'failed';

export interface OpenLibrary {
  client: LocalDataClient;
  close(): Promise<void>;
}

export interface SharedLibraryOptions {
  /** Names the lock and channels; tabs with the same name share one library. */
  name: string;
  /** Open and migrate the database. Only ever called while holding the lock. */
  open(report: (problem: LibraryProblem | null) => void): Promise<OpenLibrary>;
  onProblem?(problem: LibraryProblem | null): void;
  /** What errors say to the person, in their language. English when left out. */
  messages?(): LibraryMessages;
}

export interface LibraryMessages {
  /** The owner went away with this change unanswered. */
  handover: string;
  /** The owner is on a release that doesn't know this call. */
  outdated: string;
}

export interface SharedLibrary {
  /** Resolves when the library first answers, here or in another tab. */
  client: Promise<DataClient>;
  /** Finish running calls, close the database if this tab owns it, let go. */
  close(): Promise<void>;
}

/** The owner went away before it answered, so the outcome is unknown. */
export class LibraryHandoverError extends Error {
  override readonly name = 'LibraryHandoverError';
}

const OUTDATED = 'LibraryOutdatedError';
const ENGLISH: LibraryMessages = {
  handover: 'The OpenBook tab that was saving this change was closed. Check the change and try again.',
  outdated: 'Another OpenBook tab is running an older version. Reload your OpenBook tabs.',
};

/** How often a tab that is waiting asks again, and how many silent asks mean trouble. */
const ASK_AGAIN_MS = 2_000;
const SILENT_ASKS = 5;

/** How long an answer from an owner that has just gone may still be on its way. */
const LATE_ANSWER_MS = 500;

/** `LocalDataClient`'s public methods, which are those of {@link DataClient} it has. */
type SharedMethod = Exclude<keyof LocalDataClient, 'close' | 'supportsTranscription'>;

/**
 * What happens to each call when the owner goes away before answering. The type
 * makes a new method choose; when in doubt it is a `write`.
 *
 * - `read` changes nothing, so the next owner is asked again.
 * - `write` may already be saved, and repeating it could apply it twice: it fails.
 * - `live` is a subscription, renewed with the next owner.
 * - `here` is answered in the calling tab. The AI calls take callbacks, which
 *   can't be sent, and are never available without a server.
 */
export const SHARED_METHODS: Record<SharedMethod, 'read' | 'write' | 'live' | 'here'> = {
  // Pages
  listPages: 'read', getPage: 'read', listBacklinks: 'read', pageGraph: 'read',
  savePage: 'write', renamePage: 'write', setPageProperties: 'write', movePage: 'write', deletePage: 'write',
  listVersions: 'read', getVersion: 'read', restoreVersion: 'write',
  listTrash: 'read', restorePage: 'write', purgePage: 'write', emptyTrash: 'write', emptyTrashDetails: 'write',
  exportLibrary: 'write' /* notes it in the ledger's audit log */, importLibrary: 'write', compact: 'write',
  subscribePage: 'live', subscribePages: 'live', subscribeReconnect: 'here',
  // Live editing
  applyPageUpdate: 'write', postPageUpdate: 'write', syncPageUpdates: 'read', subscribePageUpdates: 'live',
  postPageAwareness: 'write', syncPageAwareness: 'read', subscribePageAwareness: 'live',
  // Files
  putAsset: 'write', getAsset: 'read',
  // Databases
  getDatabase: 'read', getPageDatabase: 'read', createDatabase: 'write', updateDatabase: 'write', deleteDatabase: 'write',
  listRows: 'read', createRow: 'write', updateRow: 'write', linkRows: 'write', reorderRows: 'write', subscribeRows: 'live',
  // Ledger
  ledgerInfo: 'read', ledgerInit: 'write', ledgerRestoreSection: 'write',
  ledgerListAccounts: 'read', ledgerGetAccount: 'read', ledgerCreateAccount: 'write', ledgerUpdateAccount: 'write',
  ledgerListTransactions: 'read', ledgerGetTransaction: 'read', ledgerCreateDraft: 'write', ledgerUpdateDraft: 'write',
  ledgerDeleteDraft: 'write', ledgerPostTransaction: 'write', ledgerReverseTransaction: 'write', ledgerSetPostingCleared: 'write',
  ledgerListReconciliations: 'read', ledgerGetReconciliation: 'read', ledgerStartReconciliation: 'write',
  ledgerAmendReconciliation: 'write', ledgerAbandonReconciliation: 'write', ledgerToggleReconciliationPosting: 'write',
  ledgerFinishReconciliation: 'write', ledgerReopenReconciliation: 'write',
  ledgerListPeriods: 'read', ledgerClosePeriod: 'write', ledgerReopenPeriod: 'write',
  ledgerListAudit: 'read', ledgerExportCsv: 'read', ledgerExportBeancount: 'read', ledgerVerify: 'read',
  // Review
  listSuggestions: 'read', createSuggestion: 'write', updateSuggestion: 'write', deleteSuggestion: 'write',
  listProposals: 'read', getProposal: 'read', createProposal: 'write', acceptProposal: 'write', rejectProposal: 'write',
  listComments: 'read', createComment: 'write', deleteComment: 'write',
  // Sharing and settings
  getInstanceInfo: 'read', setInstancePolicy: 'write', listPageEdits: 'read',
  getMyPageAccess: 'read', getPageVisibility: 'read', setPageVisibility: 'write', getPageSharing: 'read', getMoveAccess: 'read',
  getPageAgentEdits: 'read', getEffectiveAgentEdits: 'read', setPageAgentEdits: 'write',
  listPageAcl: 'read', sharePage: 'write', unsharePage: 'write', stopSharing: 'write',
  getAccessSummary: 'read',
  listMembers: 'read', inviteMember: 'write', updateMember: 'write', removeMember: 'write',
  listAgentTokens: 'read', setAgentApiEnabled: 'write', createAgentToken: 'write', revokeAgentToken: 'write', setAgentTokenWebPages: 'write', listAgentWebPages: 'read', removeDevice: 'write',
  getBackupStatus: 'read', setBackupConfig: 'write', runBackup: 'write',
  listPlugins: 'read', installPlugin: 'write', setPluginEnabled: 'write', removePlugin: 'write',
  // AI
  aiStatus: 'read', aiSetConfig: 'write', aiIndex: 'read', aiSearch: 'read', aiTasks: 'read', aiDownloadModel: 'write',
  transcribeAsset: 'write', aiComplete: 'here', aiGenerate: 'here', agentChat: 'here',
  aiSkills: 'read', aiSaveSkill: 'write', aiDeleteSkill: 'write',
  getAiPricing: 'read', setAiPricing: 'write', getAiUsage: 'read', setAiUsageRetention: 'write',
  getMcpConfig: 'read', putMcpConfig: 'write', testMcpServer: 'read',
};

type Args = unknown[];
type Method = (...args: Args) => unknown;
type WireError = {name: string; message: string; fields: Record<string, unknown>};

type ToOwner =
  | {type: 'call'; id: number; method: string; args: Args}
  | {type: 'subscribe'; id: number; method: string; args: Args}
  | {type: 'unsubscribe'; id: number};
type ToTab =
  | {type: 'owner'; owner: string; ready: boolean; problem: LibraryProblem | null}
  | {type: 'result'; id: number; value: unknown}
  | {type: 'error'; id: number; error: WireError}
  | {type: 'event'; id: number; handler: string; args: Args};
/** Heard by every tab: somebody looks for the owner, or the owner is ready. */
type ToAll = {type: 'hello'; tab: string} | {type: 'owner'; owner: string};

interface Call {
  id: number;
  method: string;
  args: Args;
  /** Handed to the current owner, which may already have acted on it. */
  sent: boolean;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

interface Subscription {
  id: number;
  method: string;
  args: Args;
  deliver(handler: string, args: Args): void;
  /** Set while this tab owns the library and listens to it directly. */
  stop?: () => void;
}

// Structured clone drops an error's class and fields, and callers test both.
const ERROR_TYPES: Record<string, {prototype: object}> = {
  LedgerError, PageRevisionConflictError, PageTrashedError, RowLinksError, TrashOperationBlockedError,
};

function toWire(error: unknown): WireError {
  return error instanceof Error
    ? {name: error.name, message: error.message, fields: {...error}}
    : {name: 'Error', message: String(error), fields: {}};
}

function fromWire({name, message, fields}: WireError): Error {
  const error = Object.assign(new Error(message), {name}, fields);
  return Object.hasOwn(ERROR_TYPES, name) ? Object.setPrototypeOf(error, ERROR_TYPES[name].prototype) : error;
}

class LibraryTab {
  private readonly tab = crypto.randomUUID();
  private readonly everyone: BroadcastChannel;
  /** This tab's line to whichever tab owns the library. */
  private readonly line: BroadcastChannel;
  private readonly closing = new AbortController();
  private letGo!: () => void;
  private readonly closed = new Promise<void>((resolve) => { this.letGo = resolve; });

  // As a client of the library, wherever it lives.
  private serial = 0;
  private readonly calls = new Map<number, Call>();
  private readonly subscriptions = new Map<number, Subscription>();
  private readonly reconnects = new Set<() => void>();
  private owner: string | null = null;
  /** The owner has answered this tab, so calls can go out. */
  private linked = false;
  private everLinked = false;
  private silentAsks = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private problem: LibraryProblem | null = null;
  private failure: unknown = null;

  // As the owner. `owning` starts with the lock, `library` once it is open.
  private owning = false;
  private library: OpenLibrary | null = null;
  private readonly running = new Set<Promise<unknown>>();
  private readonly served = new Map<string, BroadcastChannel>();

  private ready!: (client: DataClient) => void;
  readonly client = new Promise<DataClient>((resolve) => { this.ready = resolve; });

  constructor(private readonly options: SharedLibraryOptions) {
    this.everyone = new BroadcastChannel(options.name);
    this.line = new BroadcastChannel(this.lockOf(this.tab));
    this.everyone.onmessage = ({data}: MessageEvent<ToAll>) => {
      if (data.type === 'hello') this.serve(data.tab);
      else if (!this.owning) { this.follow(data.owner); this.ask(); }
    };
    this.line.onmessage = ({data}: MessageEvent<ToTab>) => this.receive(data);
    // Every tab holds a lock of its own, which tells the others when it is gone.
    // Hold it before saying hello: they start waiting for it as soon as they hear.
    void this.hold(this.lockOf(this.tab), async () => {
      void this.hold(options.name, () => this.own());
      this.ask();
      this.watch();
      await this.closed;
    });
  }

  private finished: Promise<void> | null = null;
  close(): Promise<void> {
    return this.finished ??= this.finish();
  }

  private async finish(): Promise<void> {
    // A page that is being frozen may never run another timer or event, so with
    // nothing running this gets as far as closing the database without waiting.
    this.closing.abort();
    if (this.timer) clearInterval(this.timer);
    while (this.running.size) await Promise.allSettled([...this.running]);
    this.everyone.close();
    this.line.close();
    for (const channel of this.served.values()) channel.close();
    try {
      await this.library?.close();
    } finally {
      this.letGo();
    }
  }

  private get messages(): LibraryMessages {
    return this.options.messages?.() ?? ENGLISH;
  }

  // ── Locks ──────────────────────────────────────────────────────────────────

  private lockOf(tab: string): string {
    return `${this.options.name}:${tab}`;
  }

  /** Queue for a lock and keep it until `whileHeld` settles. */
  private async hold(name: string, whileHeld: () => Promise<void>, mode: LockMode = 'exclusive'): Promise<void> {
    try {
      await navigator.locks.request(name, {mode, signal: this.closing.signal}, whileHeld);
    } catch (error) {
      if (!this.closing.signal.aborted) console.error('OpenBook: lost a library lock', error);
    }
  }

  /** Run `then` once `tab` has closed, reloaded or crashed. */
  private whenGone(tab: string, then: () => void): void {
    void this.hold(this.lockOf(tab), async () => then(), 'shared');
  }

  // ── Owning the library ─────────────────────────────────────────────────────

  private async own(): Promise<void> {
    this.owning = true;
    this.follow(null);
    try {
      this.report(null);
      const library = await this.options.open((problem) => this.report(problem));
      if (this.closing.signal.aborted) return await library.close();
      this.library = library;
    } catch (error) {
      console.error('OpenBook: failed to open the local store', error);
      this.owning = false;
      this.failure = error;
      this.report('failed');
      for (const call of this.calls.values()) call.reject(error);
      this.calls.clear();
      return; // Give up the lock. If another tab manages to open it, follow that one.
    }
    this.everyone.postMessage({type: 'owner', owner: this.tab} satisfies ToAll);
    this.link();
    await this.closed;
  }

  private invoke(method: string, args: Args): Promise<unknown> {
    const client = this.library!.client as unknown as Record<string, Method | undefined>;
    const work = (async () => {
      const run = client[method];
      // Tabs can be on different releases for a while after an update.
      if (!run) throw Object.assign(new Error(ENGLISH.outdated), {name: OUTDATED});
      return run.apply(client, args);
    })();
    this.running.add(work);
    const finished = (): void => void this.running.delete(work);
    work.then(finished, finished);
    return work;
  }

  private listen({method, args}: Pick<Subscription, 'method' | 'args'>, emit: Subscription['deliver']): () => void {
    const client = this.library!.client as unknown as Record<string, Method>;
    return client[method](...args, method === 'subscribePage'
      ? {onPage: (page: unknown) => emit('onPage', [page]), onDeleted: (id: unknown) => emit('onDeleted', [id])}
      : (...event: Args) => emit('', event)) as () => void;
  }

  /** Answer another tab, and keep answering its calls until it goes away. */
  private serve(tab: string): void {
    if (!this.owning) return;
    let channel = this.served.get(tab);
    if (!channel) {
      channel = new BroadcastChannel(this.lockOf(tab));
      this.served.set(tab, channel);
      this.answer(tab, channel);
    }
    channel.postMessage({type: 'owner', owner: this.tab, ready: !!this.library, problem: this.problem} satisfies ToTab);
  }

  private answer(tab: string, channel: BroadcastChannel): void {
    const stops = new Map<number, () => void>();
    const post = (message: ToTab): void => {
      if (this.served.get(tab) === channel) channel.postMessage(message);
    };
    channel.onmessage = ({data}: MessageEvent<ToOwner>) => {
      // Unanswered from here on: the tab sees this one go and treats it as failed.
      if (!this.library || this.closing.signal.aborted) return;
      const {id} = data;
      if (data.type === 'call') {
        this.invoke(data.method, data.args)
          .then((value) => post({type: 'result', id, value}))
          .catch((error: unknown) => {
            const wire = toWire(error);
            try { post({type: 'error', id, error: wire}); }
            catch { post({type: 'error', id, error: {...wire, fields: {}}}); } // a field that can't be sent
          });
      } else if (data.type === 'subscribe') {
        stops.get(id)?.();
        stops.set(id, this.listen(data, (handler, args) => post({type: 'event', id, handler, args})));
      } else if (data.type === 'unsubscribe') {
        stops.get(id)?.();
        stops.delete(id);
      }
    };
    this.whenGone(tab, () => {
      stops.forEach((stop) => stop());
      this.served.delete(tab);
      channel.close();
    });
  }

  // ── Reaching the library from this tab ─────────────────────────────────────

  call(method: string, args: Args): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.failure) return reject(this.failure);
      const call: Call = {id: ++this.serial, method, args, sent: false, resolve, reject};
      this.calls.set(call.id, call);
      // Between owners a call simply waits for the next one.
      if (this.linked) this.send(call);
    });
  }

  subscribe(method: string, params: Args): () => void {
    const args = params.slice(0, -1);
    const handlers = params.at(-1) as Method | Record<string, Method | undefined>;
    const subscription: Subscription = {
      id: ++this.serial, method, args,
      deliver: (handler, event) => void (typeof handlers === 'function' ? handlers(...event) : handlers[handler]?.(...event)),
    };
    this.subscriptions.set(subscription.id, subscription);
    if (this.linked) this.start(subscription);
    return () => {
      if (!this.subscriptions.delete(subscription.id)) return;
      if (subscription.stop) subscription.stop();
      else if (this.linked) this.line.postMessage({type: 'unsubscribe', id: subscription.id} satisfies ToOwner);
    };
  }

  onReconnect(listener: () => void): () => void {
    this.reconnects.add(listener);
    return () => void this.reconnects.delete(listener);
  }

  private send(call: Call): void {
    const {id, method, args} = call;
    if (this.library) {
      this.calls.delete(id);
      this.invoke(method, args).then(call.resolve, call.reject);
      return;
    }
    try {
      this.line.postMessage({type: 'call', id, method, args} satisfies ToOwner);
      call.sent = true;
      this.watch();
    } catch (error) { // an argument that can't be sent
      this.calls.delete(id);
      call.reject(error);
    }
  }

  private start(subscription: Subscription): void {
    const {id, method, args} = subscription;
    if (this.library) subscription.stop = this.listen(subscription, subscription.deliver);
    else this.line.postMessage({type: 'subscribe', id, method, args} satisfies ToOwner);
  }

  private receive(message: ToTab): void {
    // Even the next owner takes late answers from the last one, but nothing else.
    if (this.owning && (message.type === 'owner' || message.type === 'event')) return;
    this.silentAsks = 0;
    if (message.type === 'owner') {
      this.follow(message.owner);
      this.report(message.problem);
      if (message.ready && !this.linked) this.link();
      return;
    }
    if (this.problem === 'not-responding') this.report(null);
    if (message.type === 'event') {
      this.subscriptions.get(message.id)?.deliver(message.handler, message.args);
      return;
    }
    const call = this.calls.get(message.id);
    this.calls.delete(message.id);
    if (message.type === 'result') call?.resolve(message.value);
    else call?.reject(fromWire(message.error.name === OUTDATED
      ? {...message.error, message: this.messages.outdated}
      : message.error));
  }

  /** Turn to a new owner, or to nobody (`null`) until the next one answers. */
  private follow(owner: string | null): void {
    if (owner === this.owner) return;
    this.owner = owner;
    this.linked = false;
    const unanswered: Call[] = [];
    for (const call of this.calls.values()) {
      if (!call.sent) continue;
      if (SHARED_METHODS[call.method as SharedMethod] === 'read') call.sent = false; // asked again by link()
      else unanswered.push(call);
    }
    // An owner can answer and go, and the news that it went can overtake the
    // answer. Two waits, because opening the library here can block this tab for
    // longer than one, and the answers that came in meanwhile are read after it.
    if (unanswered.length) setTimeout(() => setTimeout(() => {
      for (const call of unanswered) {
        if (this.calls.delete(call.id)) call.reject(new LibraryHandoverError(this.messages.handover));
      }
    }, LATE_ANSWER_MS), LATE_ANSWER_MS);
    if (!owner) return;
    if (this.failure) { // opening failed here, but not there: queue again behind it
      this.failure = null;
      void this.hold(this.options.name, () => this.own());
    }
    this.whenGone(owner, () => {
      if (this.owner !== owner) return;
      this.follow(null);
      this.ask();
      this.watch();
    });
  }

  /** The library answers: catch up as a client does after its server restarts. */
  private link(): void {
    this.linked = true;
    for (const subscription of this.subscriptions.values()) this.start(subscription);
    for (const call of [...this.calls.values()]) if (!call.sent) this.send(call);
    if (!this.everLinked) {
      this.everLinked = true;
      this.ready(createClient(this));
      return;
    }
    // Lists and rows replay by themselves when subscribed; pages do not.
    for (const {id, method, args, deliver} of this.subscriptions.values()) {
      if (method !== 'subscribePage') continue;
      this.call('getPage', args)
        .then((page) => { if (page && this.subscriptions.has(id)) deliver('onPage', [page]); })
        .catch(() => undefined); // the next event heals it
    }
    for (const listener of [...this.reconnects]) {
      try { listener(); } catch (error) { console.error(error); }
    }
  }

  private ask(): void {
    this.everyone.postMessage({type: 'hello', tab: this.tab} satisfies ToAll);
  }

  /** Keep asking while something depends on the owner, and say so if it stays silent. */
  private watch(): void {
    if (this.timer) return;
    this.silentAsks = 0;
    this.timer = setInterval(() => {
      if (this.owning || this.failure || (this.linked && this.calls.size === 0)) {
        clearInterval(this.timer!);
        this.timer = null;
        return;
      }
      if (++this.silentAsks > SILENT_ASKS) this.report('not-responding');
      this.ask();
    }, ASK_AGAIN_MS);
  }

  private report(problem: LibraryProblem | null): void {
    if (problem === this.problem) return;
    this.problem = problem;
    this.options.onProblem?.(problem);
  }
}

/** The same methods as {@link LocalDataClient}, answered by the owning tab. */
function createClient(tab: LibraryTab): DataClient {
  const client: Record<string, unknown> = {supportsTranscription: false};
  for (const [method, kind] of Object.entries(SHARED_METHODS)) {
    if (kind === 'live') client[method] = (...params: Args) => tab.subscribe(method, params);
    else if (kind === 'here') client[method] = () => LocalDataClient.prototype[method as 'aiComplete']();
    else client[method] = (...args: Args) => tab.call(method, args);
  }
  client.subscribeReconnect = (listener: () => void) => tab.onReconnect(listener);
  return client as unknown as DataClient;
}

/** Plain http addresses have no Web Locks, and neither do old browsers. */
export const canShareLibrary = (): boolean => !!globalThis.navigator?.locks && typeof BroadcastChannel !== 'undefined';

export function openSharedLibrary(options: SharedLibraryOptions): SharedLibrary {
  const tab = new LibraryTab(options);
  return {client: tab.client, close: () => tab.close()};
}
