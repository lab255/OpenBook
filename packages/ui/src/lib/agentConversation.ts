/** The conversation with the assistant. It belongs to the library's client, not to the panel,
 *  so closing the panel neither loses it nor stops a reply. It lives in memory only, and
 *  AgentConversationHost clears it when the person or the library changes. */
import {
  isLocalModelProvider,
  providerSettings,
  type AgentChange,
  type AgentChatEvent,
  type AgentChatMessage,
  type AgentProposal,
  type AiConfig,
  type AiEffort,
  type AiProvider,
  type AiStatus,
  type DataClient,
  type InterviewStep,
  type StoredSuggestion,
} from '@book.dev/sdk';
import {t} from '@/i18n';
import {aiBridge, routeAiSuggestions} from '@/lib/aiBridge';

/** What the person has entered in an interview so far. */
export interface InterviewDraft {
  step: number;
  picks: Record<string, string[]>;
  texts: Record<string, string>;
}

/** The page and selection a message is about. */
export interface AgentContext {
  pageId?: string;
  selection?: string;
}

/** What the agent was working on when it asked something. The answer goes back to exactly
 *  this: not to the page open by then, nor to messages sent since. */
interface Asked {
  context: AgentContext;
  turns: AgentChatMessage[];
}

/** One rendered entry in the thread (richer than the wire conversation). The
 *  `streaming` flag marks the assistant/reasoning item currently being filled in
 *  token-by-token, so the next chunk appends to it instead of starting a new one. */
export type ThreadItem =
  | {kind: 'user'; text: string}
  | {kind: 'assistant'; text: string; streaming?: boolean}
  | {kind: 'reasoning'; text: string; expanded?: boolean; streaming?: boolean}
  | {kind: 'tool'; name: string; detail?: string; running: boolean; result?: string; expanded?: boolean}
  | {kind: 'suggestions'; suggestions: StoredSuggestion[]}
  /** The agent asked for a sticky permission (direct edits, or external tools);
   *  awaiting allow/deny. `pageId` is the page it is for, whichever is open by then. */
  | {kind: 'permission'; summary: string; permKind: 'direct_edits' | 'external_tools'; pageId?: string; pageTitle?: string; asked: Asked; resolved?: 'allowed' | 'denied' | 'no_page' | 'gone'}
  /** The agent wants to make exactly these changes; the server keeps them under `id`. */
  | {kind: 'changes'; id: string; changes: AgentChange[]; asked: Asked; resolved?: 'allowed' | 'denied' | 'gone'}
  /** The agent posed a multi-step interview; `resolved` once answers were sent. */
  | {kind: 'interview'; title?: string; steps: InterviewStep[]; draft: InterviewDraft; asked: Asked; resolved?: boolean}
  /** Edits the agent applied directly (granted access). */
  | {kind: 'applied'; text: string}
  | {kind: 'error'; text: string};

/** What the assistant is doing, for someone who can't see its panel. */
export type AgentActivity = 'idle' | 'running' | 'finished' | 'approval';

/** Whether an entry waits for the person to allow something. An interview waits for answers. */
const needsApproval = (item: ThreadItem): boolean => 'asked' in item && item.kind !== 'interview' && !item.resolved;

/** Clear the `streaming` flag on any in-progress assistant/reasoning items. */
const settle = (items: ThreadItem[]): ThreadItem[] =>
  items.map((it) => ((it.kind === 'assistant' || it.kind === 'reasoning') && it.streaming ? {...it, streaming: false} : it));

/**
 * Append a streamed chunk to the trailing item of `kind` when it is still
 * streaming, else start a new streaming item — settling any in-progress item of
 * the other kind first (answer and reasoning never interleave within a turn).
 */
const appendStream = (items: ThreadItem[], kind: 'assistant' | 'reasoning', text: string): ThreadItem[] => {
  const base = items.map((it) =>
    (it.kind === 'assistant' || it.kind === 'reasoning') && it.streaming && it.kind !== kind ? {...it, streaming: false} : it,
  );
  const last = base[base.length - 1];
  if (last && last.kind === kind && last.streaming) {
    return [...base.slice(0, -1), {...last, text: last.text + text}];
  }
  return [...base, kind === 'assistant' ? {kind: 'assistant', text, streaming: true} : {kind: 'reasoning', text, streaming: true}];
};

const appliedText = (count: number): string => (count === 1 ? t('agent.appliedOne') : t('agent.applied', {count}));

/** A one-line human summary of a tool call's arguments. */
const argSummary = (args: Record<string, unknown>): string | undefined => {
  const value = args.query ?? args.title ?? args.name ?? args.pageId;
  return typeof value === 'string' && value.trim() ? value : undefined;
};

export interface AgentConversationState {
  /** Goes up each time someone else takes over, so an open panel asks for the engine again. */
  session: number;
  thread: ThreadItem[];
  /** The conversation as the server gets it. */
  turns: AgentChatMessage[];
  /** The message being typed. */
  draft: string;
  busy: boolean;
  /** Published with the busy → idle transition, even while the panel is closed. */
  outcome: 'finished' | 'failed' | 'stopped' | null;
  /** A reply finished or failed while the panel was closed, and hasn't been looked at. */
  unseen: boolean;
  /** Pages where the person let the agent apply changes directly, until the panel closes. */
  directPages: string[];
  /** The person let the agent use external tools, until the panel closes. */
  externalTools: boolean;
  engineReady: boolean;
  config: AiConfig | null;
  provider: AiProvider;
  model: string;
  effort: AiEffort;
  thinking: boolean;
}

const EMPTY: AgentConversationState = {
  session: 0,
  thread: [],
  turns: [],
  draft: '',
  busy: false,
  outcome: null,
  unseen: false,
  directPages: [],
  externalTools: false,
  engineReady: true,
  config: null,
  provider: 'off',
  model: '',
  effort: 'med',
  thinking: true,
};

/** One reply. `current` ends with Stop; `chat` with New chat; `person` with a sign-out
 *  or a change of library. A reply writes only to what it still belongs to. */
interface Run extends Asked {
  /** The one page this reply may change directly. */
  directPage?: string;
  /** The page of the question this answers. Changes elsewhere wait for review. */
  answerPage?: string;
  /** The person said no: every change waits for review. */
  denied: boolean;
  /** The request whose changes this reply makes. */
  approvalId?: string;
  /** Where this reply starts in the thread. */
  from: number;
  /** The server has begun to answer. */
  heard?: boolean;
  /** It did something, or said something other than an error. */
  started?: boolean;
  failed?: boolean;
  abort: AbortController;
  edits: Promise<void>[];
  chat: object;
  person: object;
}

export class AgentConversation {
  state = EMPTY;
  /** Where the thread was scrolled to; null keeps it at the bottom. */
  scrollTop: number | null = null;
  private listeners = new Set<() => void>();
  private run: Run | null = null;
  private chat = {};
  private person = {};
  private panelOpen = false;
  /** The person chose an engine here, so Settings no longer decides it. */
  private picked = false;
  /** The person the engine was last heard about for. */
  private answered: object | null = null;
  /** Sticky once ANY external (mcp__*) tool has actually run this conversation — so
   *  taint (edits routed through review) persists across turns, not just the run
   *  that made the external call. Re-sent to the server each turn. */
  private externalUsed = false;

  constructor(private client: DataClient) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getState = (): AgentConversationState => this.state;

  /** Someone who may ask it, and an engine chosen in Settings. */
  isAvailable = (): boolean => !!this.state.config && this.state.config.provider !== 'off';

  getActivity = (): AgentActivity => {
    const {thread, busy, unseen} = this.state;
    return thread.some(needsApproval) ? 'approval' : busy ? 'running' : unseen ? 'finished' : 'idle';
  };

  private set(change: Partial<AgentConversationState>): void {
    this.state = {...this.state, ...change};
    this.listeners.forEach((listener) => listener());
  }

  private setThread(update: (items: ThreadItem[]) => ThreadItem[]): void {
    this.set({thread: update(this.state.thread)});
  }

  /** Whether an engine is ready, and the defaults from Settings → AI. A check that fails,
   *  as when offline, changes nothing this person was already told. */
  loadEngine = async (asked: Promise<AiStatus> = this.client.aiStatus()): Promise<void> => {
    const {person} = this;
    const status = await asked.catch(() => null);
    if (person !== this.person) return;
    if (status) this.applyStatus(status);
    else if (this.answered !== person) this.set({engineReady: false});
  };

  applyStatus({ready, config}: AiStatus): void {
    this.answered = this.person;
    // Every server sends one, but whatever else reads the status must survive a bad answer.
    if (!config) return this.set({engineReady: ready});
    const {provider, model, config: before} = this.state;
    // The saved model is still that after it changed. Only another one is the person's own pick.
    const follows = !before || model === (providerSettings(before, provider).model ?? '');
    this.set({
      engineReady: ready,
      config,
      ...(this.picked && follows && {model: providerSettings(config, provider).model ?? ''}),
      ...(!this.picked && {
        provider: config.provider,
        model: providerSettings(config, config.provider).model ?? '',
        effort: config.effort ?? this.state.effort,
        thinking: config.thinking ?? this.state.thinking,
      }),
    });
  }

  pickEngine(change: Partial<Pick<AgentConversationState, 'provider' | 'model' | 'effort' | 'thinking'>>): void {
    this.picked = true;
    this.set(change);
  }

  setDraft(draft: string): void {
    this.set({draft});
  }

  stop(): void {
    if (this.run) this.interrupt(this.run);
  }

  private interrupt(run: Run, failure?: string): void {
    this.run = null;
    run.abort.abort();
    if (!run.heard) this.reopen(run);
    const thread = settle(this.state.thread).map(item =>
      item.kind === 'tool' && item.running ? {...item, running: false} : item);
    if (failure === undefined || run.started) thread.push({kind: 'assistant', text: t('agent.stopped')});
    if (failure !== undefined) thread.push({kind: 'error', text: t('agent.error', {error: failure})});
    const failed = failure !== undefined;
    this.set({busy: false, outcome: failed ? 'failed' : 'stopped', unseen: failed && !this.panelOpen, thread});
  }

  /** An answer that never got through can be given again. */
  private reopen(run: Run): void {
    if (!run.approvalId) return;
    this.set({
      turns: this.state.turns.slice(0, -1),
      thread: this.state.thread.map((it) => (it.kind === 'changes' && it.id === run.approvalId ? {...it, resolved: undefined} : it)),
    });
  }

  /** New chat: keeps the typed message and the chosen engine. */
  reset(): void {
    this.stop();
    this.chat = {};
    this.externalUsed = false;
    this.scrollTop = null;
    this.set({thread: [], turns: [], outcome: null, directPages: [], externalTools: false});
  }

  /** Someone signed in: the text stays, but nothing allowed or started before may go on as them. */
  signedIn(): void {
    this.person = {};
    this.stop();
    this.endPermissions();
    // The server only takes an answer from the person it asked.
    this.setThread((items) => items.map((it) => (it.kind === 'changes' && !it.resolved ? {...it, resolved: 'gone'} : it)));
    this.set({session: this.state.session + 1});
  }

  /** The person or the library changed: nothing here may reach the next one. */
  clear(): void {
    this.person = {};
    this.picked = false;
    this.reset();
    this.set({...EMPTY, session: this.state.session + 1});
  }

  /** The panel is on screen, until the returned function is called. */
  opened = (): (() => void) => {
    this.panelOpen = true;
    if (this.state.unseen) this.set({unseen: false});
    return () => {
      this.panelOpen = false;
      this.endPermissions();
    };
  };

  /** The panel closed: what the person allowed ends with it. A reply already running keeps
   *  what it started with. */
  endPermissions(): void {
    this.set({directPages: [], externalTools: false});
  }

  /** Send a new message about the open page. */
  send(text: string, context: AgentContext): void {
    if (this.state.busy) return;
    this.start(text, {context, turns: this.state.turns});
  }

  private start(text: string, asked: Asked, answer?: ({to: 'question'; approvalId?: string} | {to: 'approval'; pageId?: string}) & {denied?: boolean}): void {
    const message: AgentChatMessage = {role: 'user', content: text};
    const {context} = asked;
    const turns = [...asked.turns, message];
    this.scrollTop = null;
    const approvalId = answer?.to === 'question' ? answer.approvalId : undefined;
    this.set({turns: [...this.state.turns, message], busy: true, outcome: null,
      // A card for changes already shows the answer.
      ...(!approvalId && {thread: [...this.state.thread, {kind: 'user', text}]})});
    const {config, provider, model, effort, thinking, directPages, externalTools} = this.state;
    // Without a name the server uses the one saved for it, as it is by then.
    const another = !!config && !!model && !isLocalModelProvider(provider) && model !== providerSettings(config, provider).model;
    const editPage = answer?.to === 'approval' ? answer.pageId : context.pageId;
    const denied = answer?.denied === true;
    const direct = !denied && editPage !== undefined && directPages.includes(editPage);
    const run: Run = {
      abort: new AbortController(), edits: [], chat: this.chat, person: this.person, context, turns,
      directPage: direct ? editPage : undefined, answerPage: answer && editPage,
      denied, approvalId, from: this.state.thread.length,
    };
    this.run = run;
    void this.client
      .agentChat(turns, (event) => {
        run.heard = true;
        if (this.run === run) this.handle(event, run);
      }, {
        signal: run.abort.signal,
        // Until the settings have loaded, the server uses its own.
        ...(config && {provider, model: another ? model : undefined, effort, thinking}),
        // The agent grounds replies in this page and selection, on top of
        // whatever they typed.
        ...context,
        allowDirectEdits: direct,
        directEditPageId: answer?.to === 'approval' || direct ? editPage : undefined,
        answering: answer?.to,
        asksFirst: true,
        approvalId,
        denied,
        allowExternalTools: externalTools,
        externalToolsUsed: this.externalUsed,
      })
      .catch((err: unknown) => {
        if (this.run !== run) return;
        this.interrupt(run, err instanceof Error ? err.message : String(err));
      })
      .finally(async () => {
        await Promise.allSettled(run.edits);
        if (this.run !== run) return;
        this.run = null;
        this.set({busy: false, outcome: run.failed ? 'failed' : 'finished', unseen: !this.panelOpen});
      });
  }

  /** Resolve the agent's sticky-permission request, then resume it: with the new
   *  grant, or with the safe default on decline. */
  resolvePermission(index: number, allow: boolean): void {
    const item = this.state.thread[index];
    if (this.state.busy || item?.kind !== 'permission' || item.resolved) return;
    const external = item.permKind === 'external_tools';
    // An older server doesn't say which page it wants to edit, so there is none to allow.
    const noPage = allow && !external && !item.pageId;
    this.setThread((items) => items.map((it) => (it === item ? {...item, resolved: noPage ? 'no_page' : allow ? 'allowed' : 'denied'} : it)));
    if (noPage) return;
    if (external) {
      if (allow) this.set({externalTools: true});
    } else {
      const others = this.state.directPages.filter((id) => id !== item.pageId);
      this.set({directPages: allow && item.pageId ? [...others, item.pageId] : others});
    }
    this.start(
      t(!allow ? 'agent.permissionDeniedMsg' : external ? 'agent.permissionExternalGrantedMsg' : 'agent.permissionGrantedMsg'),
      item.asked,
      {...(external ? {to: 'question'} : {to: 'approval', pageId: item.pageId}), denied: !allow},
    );
  }

  /** Answer a request for changes. Allowing it covers exactly what the card shows. */
  resolveChanges(index: number, allow: boolean): void {
    const item = this.state.thread[index];
    if (this.state.busy || item?.kind !== 'changes' || item.resolved) return;
    this.setThread((items) => items.map((it) => (it === item ? {...item, resolved: allow ? 'allowed' : 'denied'} : it)));
    this.start(t(allow ? 'agent.changesAllowedMsg' : 'agent.changesDeniedMsg'), item.asked, {to: 'question', approvalId: item.id, denied: !allow});
  }

  /** Keep what the person has entered in an interview so far. */
  draftInterview(index: number, change: (draft: InterviewDraft) => Partial<InterviewDraft>): void {
    this.setThread((items) =>
      items.map((it, i) => (i === index && it.kind === 'interview' ? {...it, draft: {...it.draft, ...change(it.draft)}} : it)),
    );
  }

  /** The person finished the interview: send their answers back as a tidy message. */
  submitInterview(index: number, answers: Array<{question: string; answer: string}>): void {
    const item = this.state.thread[index];
    if (this.state.busy || item?.kind !== 'interview' || item.resolved) return;
    this.setThread((items) => items.map((it) => (it === item ? {...item, resolved: true} : it)));
    const body = answers.map((a) => `- ${a.question}\n  ${a.answer || '(no answer)'}`).join('\n');
    this.start(`${t('agent.interviewAnswersHeader')}\n${body}`, item.asked, {to: 'question'});
  }

  toggleExpand(index: number): void {
    this.setThread((items) =>
      items.map((item, i) =>
        i === index && (item.kind === 'tool' || item.kind === 'reasoning') ? {...item, expanded: !item.expanded} : item,
      ),
    );
  }

  /** Report on edits, unless New chat has since started another thread. */
  private report(run: Run, ...items: ThreadItem[]): void {
    if (run.chat === this.chat && run.person === this.person && items.length > 0) this.setThread((thread) => [...thread, ...items]);
  }

  // AGED-4: route AI-authored suggestions through the resolved agent-edits policy.
  // `direct` pages apply immediately (and lose their review row); `suggest` pages
  // keep the review card. A policy/apply failure falls back to the safe default —
  // showing the suggestions for review.
  private async routeSuggestions(suggestions: StoredSuggestion[], run: Run): Promise<void> {
    const suggested: StoredSuggestion[] = [];
    let applied = 0;
    let failed = 0;
    // One at a time: the rest must not be applied as the next person.
    for (const suggestion of suggestions) {
      if (run.person !== this.person) return;
      if (run.abort.signal.aborted) break;
      if (run.denied || run.answerPage && ![suggestion.pageId, suggestion.target.rowId].includes(run.answerPage)) {
        suggested.push(suggestion);
        continue;
      }
      try {
        const routing = await routeAiSuggestions(this.client, [suggestion], run.abort.signal);
        applied += routing.applied;
        failed += routing.failed.length;
        suggested.push(...routing.suggested);
      } catch {
        suggested.push(suggestion);
      }
    }
    const items: ThreadItem[] = [];
    if (applied > 0) items.push({kind: 'applied', text: appliedText(applied)});
    if (suggested.length > 0) items.push({kind: 'suggestions', suggestions: suggested});
    if (failed > 0) items.push({kind: 'error', text: t('agent.applyFailed')});
    this.report(run, ...items);
  }

  // The user granted direct edits: replay the proposals through the editor
  // bridge (CRDT-first, server fallback) — the same path an accepted
  // suggestion takes — and report how many landed.
  private async applyProposals(proposals: AgentProposal[], run: Run): Promise<void> {
    let applied = 0;
    let failed = 0;
    try {
      for (const proposal of proposals) {
        if (run.person !== this.person) return;
        if (run.abort.signal.aborted) break;
        // The server keeps to the approved page too, but an older one may not.
        const pages = [proposal.payload.pageId ?? proposal.pageId, proposal.payload.rowId];
        if (!run.directPage || !pages.includes(run.directPage)) {
          failed += 1;
          continue;
        }
        const result = await aiBridge.applyProposals([proposal], run.abort.signal);
        applied += result.applied;
        failed += result.failed.length;
      }
      if (run.abort.signal.aborted && !applied) return;
      this.report(run, {
        kind: 'applied',
        text: failed > 0 ? t('agent.appliedPartial', {applied, failed}) : appliedText(applied),
      });
    } catch {
      this.report(run, {kind: 'error', text: t('agent.applyFailed')});
    }
  }

  private handle(event: AgentChatEvent, run: Run): void {
    if (event.type === 'error') run.failed = true;
    else run.started = true;
    if (event.type === 'token') {
      // A live answer chunk — append to the streaming assistant bubble.
      this.setThread((items) => appendStream(items, 'assistant', event.text));
    } else if (event.type === 'tool') {
      // An external tool actually ran → taint the conversation (sticky, re-sent so
      // later turns route edits through review too).
      if (event.name.startsWith('mcp__')) this.externalUsed = true;
      this.setThread((items) => [...settle(items), {kind: 'tool', name: event.name, detail: argSummary(event.args), running: true}]);
    } else if (event.type === 'tool_result') {
      this.setThread((items) => {
        const next = [...items];
        for (let i = next.length - 1; i >= 0; i -= 1) {
          const item = next[i];
          if (item.kind === 'tool' && item.running) {
            next[i] = {...item, running: false, result: event.result};
            break;
          }
        }
        return next;
      });
    } else if (event.type === 'reasoning') {
      // Reasoning arrives whole (JSON protocol) or chunked (streaming); either
      // way accumulate into a single collapsible block per burst.
      this.setThread((items) => appendStream(items, 'reasoning', event.text));
    } else if (event.type === 'suggestions') {
      // AGED-4: the built-in AI's writes follow the resolved agent-edits policy.
      // The AI runs under the user's own session identity, so this suggest-vs-
      // direct choice is enforced HERE on the client (the server can't tell an AI
      // write from a human one). Under `direct` the change is applied at once and
      // its review row dropped; under `suggest` the review card shows unchanged.
      if (event.suggestions.length > 0) run.edits.push(this.routeSuggestions(event.suggestions, run));
    } else if (event.type === 'permission_request') {
      const {context, turns} = run;
      this.setThread((items) => [...settle(items), {
        kind: 'permission', summary: event.summary, permKind: event.kind ?? 'direct_edits',
        pageId: event.pageId ?? context.pageId, pageTitle: event.pageTitle, asked: {context, turns},
      }]);
    } else if (event.type === 'change_request') {
      const {context, turns} = run;
      this.setThread((items) => [...settle(items), {kind: 'changes', id: event.id, changes: event.changes, asked: {context, turns}}]);
    } else if (event.type === 'changed') {
      const {applied, failed} = event;
      this.setThread((items) => [...settle(items), {
        kind: failed > 0 ? 'error' : 'applied',
        text: failed > 0 ? t('agent.changesPartial', {applied, failed}) : appliedText(applied),
      }]);
    } else if (event.type === 'interview') {
      const draft = {step: 0, picks: {}, texts: {}};
      const {context, turns} = run;
      this.setThread((items) => [...settle(items), {kind: 'interview', title: event.title, steps: event.steps, draft, asked: {context, turns}}]);
    } else if (event.type === 'apply') {
      run.edits.push(this.applyProposals(event.proposals, run));
    } else if (event.type === 'final') {
      // Replace the streamed answer with the authoritative final text (it was
      // streamed live on the native path; on the JSON path it arrives only now).
      this.setThread((items) => {
        const settled = settle(items);
        for (let i = settled.length - 1; i >= run.from; i -= 1) {
          if (settled[i].kind === 'assistant') {
            const next = [...settled];
            next[i] = {kind: 'assistant', text: event.text};
            return next;
          }
          // A non-answer step (tool/suggestions), or the start of this reply, between us and
          // any streamed bubble means this turn produced no streamed answer — append fresh.
          if (settled[i].kind === 'tool' || settled[i].kind === 'reasoning') break;
        }
        return [...settled, {kind: 'assistant', text: event.text}];
      });
      this.set({turns: [...this.state.turns, {role: 'assistant', content: event.text}]});
    } else if (event.code) {
      // Nothing ran, so take back the permission, and the answer nobody read.
      this.set({
        ...(event.code === 'page_unavailable' && {directPages: this.state.directPages.filter((id) => id !== run.answerPage)}),
        turns: this.state.turns.slice(0, -1),
      });
      this.setThread((items) => [
        ...settle(items).map((it) => (it.kind === 'changes' && it.id === run.approvalId ? {...it, resolved: 'gone' as const} : it.kind === 'permission' && it.permKind === 'direct_edits' && it.pageId === run.answerPage && it.resolved === 'allowed' ? {...it, resolved: 'gone' as const} : it)),
        {kind: 'error', text: t(event.code === 'page_unavailable' ? 'agent.pageUnavailable' : event.code === 'approval_used' ? 'agent.changesAnswered' : event.code === 'approval_busy' ? 'agent.changesBusy' : 'agent.changesUnavailable')},
      ]);
    } else {
      // It failed before it got to the answer.
      if (!run.started && !run.denied) this.reopen(run);
      this.setThread((items) => [...settle(items), {kind: 'error', text: t('agent.error', {error: event.error})}]);
    }
  }
}

const conversations = new WeakMap<DataClient, AgentConversation>();

export function agentConversation(client: DataClient): AgentConversation {
  const conversation = conversations.get(client) ?? new AgentConversation(client);
  conversations.set(client, conversation);
  return conversation;
}
