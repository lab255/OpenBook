import {DATA_CHIP_CLASS} from '@/lib/dataColorVars';
import {useEffect, useLayoutEffect, useRef, useSyncExternalStore} from 'react';
import {ArrowUp, Bot, Brain, Check, ChevronDown, ChevronRight, ClipboardCheck, Copy, Loader2, Pencil, Plus, Sparkles, Square} from 'lucide-react';
import {
  isLocalModel,
  isLocalModelProvider,
  providerSettings,
  type AiEffort,
  type AiProvider,
  type InterviewStep,
  type StoredSuggestion,
} from '@book.dev/sdk';
import {Button} from '@/components/ui/button';
import {IconButton} from '@/components/ui/icon-button';
import {ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger} from '@/components/ui/context-menu';
import {Input, inputVariants} from '@/components/ui/input';
import {Markdown} from '@/components/ui/markdown';
import {MENU_WIDTH_SM} from '@/components/ui/menu-components';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {useData} from '@/data';
import type {TKey} from '@/i18n';
import {useHud, useNavigation, useTranslation} from '@/providers';
import {HOME_PAGE_ID, REVIEW_PANE_ID} from '@/lib/homePage';
import {setReviewTarget} from '@/lib/reviewPane';
import {ApprovalCard, ChangeList} from './AgentApproval';
import {agentConversation, type InterviewDraft} from '@/lib/agentConversation';
import {isComposing} from '@/lib/composing';
import {shownName} from '@/lib/shownName';
import {useInstanceAnswer} from '@/lib/useCanWrite';
import {lastSelection} from '@/lib/selection';
import {copyText} from '@/lib/pageActions';
import {cn} from '@/lib/utils';

/**
 * The library assistant: a docked chat panel over the server's agent
 * harness. Each reply streams as steps — tool calls render as chips while
 * they run (click one to see what the tool returned), reasoning lands as a
 * collapsible block, and the grounded answer lands as an assistant bubble.
 * When the agent proposes WRITES, it persists them as SUGGESTIONS (never
 * applied) and a summary card appears with a "Review" button that opens the
 * Review side pane to accept/reject them. The agent needs a configured AI
 * engine; with none, the panel links straight to Settings → AI.
 *
 * The conversation itself lives in lib/agentConversation, so it goes on while
 * the panel is closed.
 */

const SUGGESTION_KEYS: TKey[] = ['agent.suggestion1', 'agent.suggestion2', 'agent.suggestion3'];
const EFFORTS: Array<{value: AiEffort; key: TKey}> = [
  {value: 'low', key: 'agent.effortLow'},
  {value: 'med', key: 'agent.effortMed'},
  {value: 'high', key: 'agent.effortHigh'},
];

/** Friendly model presets per provider for the conversation picker. Providers
 *  with free-form model ids (openai) have none — the custom field below the
 *  presets covers them. A model that the server runs itself (llama/mlx) is chosen in Settings only. */
const MODEL_PRESETS: Partial<Record<AiProvider, Array<{value: string; label: string}>>> = {
  claude: [
    {value: 'claude-opus-4-8', label: 'Opus 4.8'},
    {value: 'claude-sonnet-5', label: 'Sonnet 5'},
    {value: 'claude-haiku-4-5', label: 'Haiku 4.5'},
  ],
};

/** The bottom of the thread, or the top of a list of changes that waits there: a long one
 *  must be read from its start, not from its buttons. */
const restTop = (el: HTMLElement): number => {
  const card = el.querySelector('[data-agent-read-first]');
  return card ? el.scrollTop + card.getBoundingClientRect().top - el.getBoundingClientRect().top - 12 : el.scrollHeight;
};

export function AgentPanel() {
  const {setHud} = useHud();
  const {t} = useTranslation();
  const client = useData();
  const {info, said} = useInstanceAnswer(false);
  const atComputer = info?.localOwner === true;
  // Act on the PRIMARY (left) pane's document, not the focused pane — opening
  // the assistant focuses its own (secondary) pane, so `currentPageId` would be
  // the agent pane itself. The home pseudo-page carries no document.
  const {openInSplit, closeSplit, primaryPageId, pageLabel} = useNavigation();
  const targetPageId = primaryPageId && primaryPageId !== HOME_PAGE_ID ? primaryPageId : undefined;
  const chat = agentConversation(client);
  const {thread, draft, busy, engineReady, config, provider, model, effort, thinking, session} =
    useSyncExternalStore(chat.subscribe, chat.getState, chat.getState);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const close = () => closeSplit();
  const openAiSettings = () =>
    setHud((draft) => {
      draft.settings.open = true;
      draft.settings.tab = 'ai';
      return draft;
    });

  // Start typing where the draft left off.
  useEffect(() => {
    const box = inputRef.current;
    box?.focus();
    box?.setSelectionRange(box.value.length, box.value.length);
  }, []);

  // Surface a "no engine" hint up front, and adopt the configured agent
  // defaults (effort / thinking) so the controls reflect Settings → AI.
  useEffect(() => void chat.loadEngine(), [chat, session]);

  // What the person allowed lasts until they close the panel.
  useEffect(() => chat.opened(), [chat]);

  // Come back to where the thread was left.
  const lastTop = useRef(0);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = chat.scrollTop ?? restTop(el);
    lastTop.current = el.scrollTop;
  }, [chat]);
  // Scrolling up stays put; the bottom follows the reply. The smooth scroll below also
  // lands here, but only ever moves down.
  const onScroll = (): void => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    if (atBottom) chat.scrollTop = null;
    else if (chat.scrollTop !== null || el.scrollTop < lastTop.current) chat.scrollTop = el.scrollTop;
    lastTop.current = el.scrollTop;
  };

  // Keep the latest step in view as the run streams.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current && chat.scrollTop === null) scrollRef.current?.scrollTo({top: restTop(scrollRef.current), behavior: 'smooth'});
    opened.current = true;
  }, [chat, thread, busy]);

  const reset = (): void => {
    chat.reset();
    inputRef.current?.focus();
  };

  const send = (): void => {
    const text = draft.trim();
    if (!text || busy) return;
    chat.setDraft('');
    // About the page in the primary pane and what was last selected there.
    chat.send(text, {pageId: targetPageId, selection: lastSelection(targetPageId) || undefined});
  };

  // The agent persists WRITES as suggestions (never applied). Open the Review
  // side pane to accept/reject them, focusing the first of the batch.
  const openReview = (suggestions: StoredSuggestion[]): void => {
    if (suggestions.length === 0) return;
    setReviewTarget(suggestions[0].pageId, {suggestionId: suggestions[0].id});
    openInSplit(REVIEW_PANE_ID);
  };

  // The providers worth offering in the drawer: the configured default plus any
  // other provider that has a model (or a Claude key) set up in Settings → AI.
  const providerOptions: AiProvider[] = (() => {
    if (!config) return provider === 'off' ? [] : [provider];
    const picks = new Set<AiProvider>();
    if (config.provider !== 'off') picks.add(config.provider);
    for (const p of ['llama', 'mlx', 'openai', 'claude'] as AiProvider[]) {
      const s = providerSettings(config, p);
      // The status config is redacted (the key never leaves the server) — key
      // presence is signalled by `apiKeySet`, not the value.
      if (s.model || (p === 'claude' && s.apiKeySet)) picks.add(p);
    }
    return [...picks];
  })();
  // Switching provider in the drawer pre-fills that provider's configured model.
  const changeProvider = (p: AiProvider): void =>
    chat.pickEngine({provider: p, model: config ? providerSettings(config, p).model ?? '' : ''});

  // The compact "provider · model (effort) · Reasoning" summary on the footer
  // bar, which opens the picker popover. Short provider name falls back to the
  // full label for providers without a short form (e.g. mock).
  const providerShortLabel = (p: AiProvider): string => {
    const short = t(`ai.providerShort.${p}` as TKey);
    return short === `ai.providerShort.${p}` ? t(`ai.provider.${p}` as TKey) : short;
  };
  const presets = MODEL_PRESETS[provider];
  // The server takes another name only for a model elsewhere, or from the person at its computer.
  const namesModel = !isLocalModelProvider(provider) && (atComputer || !config || !isLocalModel(config, provider));
  // Where there is no field for it, another name would only be refused.
  const unnamed = said && config && !namesModel ? providerSettings(config, provider).model ?? '' : model;
  useEffect(() => {
    if (unnamed !== model) chat.pickEngine({model: unnamed});
  }, [chat, unnamed, model]);
  const effortLabel = t(EFFORTS.find((e) => e.value === effort)?.key ?? 'agent.effortMed');
  const modelLabel = presets?.find((m) => m.value === model)?.label ?? (model || t('agent.modelAuto'));
  const barSummary = [providerShortLabel(provider), `${modelLabel} (${effortLabel})`, ...(thinking ? [t('agent.thinkingToggle')] : [])].join('  ·  ');

  return (
    <div data-agent-panel aria-label={t('agent.title')} className="flex h-full flex-col bg-muted">
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Bot className="size-4 text-muted-foreground" aria-hidden />
        <h2 className="flex-1 truncate text-sm font-medium">{t('agent.title')}</h2>
        <IconButton onClick={reset} title={t('agent.reset')} aria-label={t('agent.reset')}>
          <Plus className="size-4" />
        </IconButton>
      </header>

      <div
        ref={scrollRef}
        onScroll={onScroll}
        className={cn('flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-3', thread.length === 0 && 'justify-center')}
      >
        {!engineReady && (
          <div data-agent-not-ready className="flex flex-col gap-2 rounded-md border border-border bg-accent/30 px-3 py-2.5">
            <p className="text-xs text-muted-foreground">{t('agent.notReady')}</p>
            <Button size="sm" variant="outline" className="self-start" onClick={openAiSettings}>
              {t('agent.openSettings')}
            </Button>
          </div>
        )}
        {thread.length === 0 && (
          <div className="flex flex-col gap-2 py-4">
            <p className="px-1 text-center text-sm text-muted-foreground">{t('agent.hint')}</p>
            <div className="mt-2 flex flex-col gap-1.5">
              {SUGGESTION_KEYS.map((key) => (
                <button
                  key={key}
                  type="button"
                  data-agent-suggestion
                  onClick={() => {
                    chat.setDraft(t(key));
                    inputRef.current?.focus();
                  }}
                  className="rounded-md border border-border px-3 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
                >
                  {t(key)}
                </button>
              ))}
            </div>
          </div>
        )}
        {thread.map((item, i) => {
          if (item.kind === 'tool') {
            const Chevron = item.expanded ? ChevronDown : ChevronRight;
            return (
              <div key={i} className="flex max-w-full flex-col gap-1 self-start">
                <button
                  type="button"
                  data-agent-tool={item.name}
                  onClick={() => chat.toggleExpand(i)}
                  disabled={item.result === undefined}
                  aria-expanded={item.expanded ?? false}
                  className={cn(
                    'inline-flex max-w-full items-center gap-1.5 self-start rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground',
                    item.result !== undefined && 'transition-colors hover:bg-hover hover:text-foreground',
                  )}
                >
                  {item.running ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <Chevron className="size-3" aria-hidden />}
                  {/* External MCP tools (`mcp__server__tool`) have no built-in
                      label; show a generic "External tool" name + the tool's own
                      name, with an "external" badge so its provenance is obvious. */}
                  {item.name.startsWith('mcp__') ? (
                    <span className="flex min-w-0 items-center gap-1.5 truncate">
                      <span className={cn('rounded-[4px] px-1 py-px text-[10px] font-medium', DATA_CHIP_CLASS.yellow)} data-agent-tool-external>
                        {t('agent.externalBadge')}
                      </span>
                      <span className="truncate">
                        {t('agent.externalTool')}
                        {` · ${item.name.split('__').slice(2).join('__') || item.name}`}
                        {item.detail ? ` · ${item.detail}` : ''}
                      </span>
                    </span>
                  ) : (
                    <span className="truncate">
                      {t(`agent.tool.${item.name}` as TKey)}
                      {item.detail ? ` · ${item.detail}` : ''}
                    </span>
                  )}
                </button>
                {item.expanded && item.result !== undefined && (
                  <pre
                    data-agent-tool-result
                    className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-background/60 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-muted-foreground"
                  >
                    {item.result}
                  </pre>
                )}
              </div>
            );
          }
          if (item.kind === 'reasoning') {
            const Chevron = item.expanded ? ChevronDown : ChevronRight;
            return (
              <div key={i} className="flex max-w-full flex-col gap-1 self-start">
                <button
                  type="button"
                  data-agent-reasoning
                  onClick={() => chat.toggleExpand(i)}
                  aria-expanded={item.expanded ?? false}
                  className="inline-flex max-w-full items-center gap-1.5 self-start rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
                >
                  <Brain className="size-3" aria-hidden />
                  <Chevron className="size-3" aria-hidden />
                  <span className="truncate">{t('agent.reasoning')}</span>
                </button>
                {item.expanded && (
                  <pre
                    data-agent-reasoning-body
                    className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-background/60 px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground"
                  >
                    {item.text}
                  </pre>
                )}
              </div>
            );
          }
          if (item.kind === 'suggestions') {
            return (
              <div
                key={i}
                data-agent-suggestions
                className="flex max-w-full flex-col gap-2 self-start rounded-lg border border-border bg-background/60 px-3 py-2.5"
              >
                <p className="text-xs font-medium">{t('agent.suggestionsTitle', {count: item.suggestions.length})}</p>
                <p className="text-[11px] text-muted-foreground">{t('agent.suggestionsHint')}</p>
                <ul className="flex flex-col gap-1.5">
                  {item.suggestions.map((s) => (
                    <li key={s.id} className="rounded-md border border-border bg-muted px-2.5 py-1.5">
                      <p className="text-xs font-medium">
                        {typeof s.payload.summary === 'string' ? s.payload.summary : s.kind}
                      </p>
                      {(s.before || s.after) && (
                        <p className="mt-0.5 break-words font-mono text-[10px] leading-relaxed text-muted-foreground">
                          {s.before && <span className="text-[var(--data-red-chip-fg)]">- {s.before}</span>}
                          {s.before && s.after && ' '}
                          {s.after && <span className="text-[var(--data-green-chip-fg)]">+ {s.after}</span>}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
                <Button size="sm" data-agent-review className="self-start" onClick={() => openReview(item.suggestions)}>
                  <ClipboardCheck className="size-3.5" />
                  {t('agent.review')}
                </Button>
              </div>
            );
          }
          if (item.kind === 'permission') {
            const page = item.pageId ? shownName(item.pageTitle || pageLabel(item.pageId)) : '';
            const summary = shownName(item.summary, Infinity);
            const elsewhere = item.pageId && item.pageId !== targetPageId;
            return (
              <ApprovalCard
                key={i}
                title={item.permKind === 'external_tools' ? t('agent.permissionExternalTitle') : t('agent.permissionTitle')}
                allowLabel={item.permKind === 'external_tools' ? t('agent.permissionExternalAllow') : t('agent.permissionAllow')}
                disabled={busy}
                onAnswer={(allow) => chat.resolvePermission(i, allow)}
                outcome={item.resolved && (item.resolved === 'gone' ? '' : item.resolved === 'no_page' ? t('agent.permissionNoPage') : item.resolved === 'allowed'
                  ? item.permKind === 'external_tools'
                    ? t('agent.permissionExternalAllowed')
                    : t('agent.permissionAllowed', {page})
                  : item.permKind === 'external_tools'
                    ? t('agent.permissionExternalDeclined')
                    : t('agent.permissionDeclined'))}
              >
                <p className="text-[11px] text-muted-foreground">
                  {item.permKind === 'external_tools'
                    ? t('agent.permissionExternalHint', {summary})
                    // The assistant's own words tend to say "this page".
                    : elsewhere ? t('agent.permissionHintElsewhere') : t('agent.permissionHint', {summary})}
                  {item.permKind === 'direct_edits' && ` ${t('agent.permissionScope')}`}
                </p>
                {elsewhere && !item.resolved && (
                  <p data-agent-permission-page className="break-words text-[11px] font-medium">{t('agent.permissionPage', {page})}</p>
                )}
              </ApprovalCard>
            );
          }
          if (item.kind === 'changes') {
            return (
              <ApprovalCard
                key={i}
                readFirst={i === thread.length - 1 && !item.resolved}
                title={item.changes.length > 1 ? t('agent.changesTitle', {count: item.changes.length}) : t('agent.changeTitle')}
                allowLabel={t('agent.changesAllow')}
                disabled={busy}
                onAnswer={(allow) => chat.resolveChanges(i, allow)}
                outcome={item.resolved && (item.resolved === 'gone' ? '' : t(item.resolved === 'allowed' ? 'agent.changesAllowed' : 'agent.changesDeclined'))}
              >
                <ChangeList changes={item.changes} />
              </ApprovalCard>
            );
          }
          if (item.kind === 'interview') {
            return (
              <InterviewCard
                key={i}
                title={item.title}
                steps={item.steps}
                draft={item.draft}
                onDraft={(change) => chat.draftInterview(i, change)}
                resolved={item.resolved}
                disabled={busy}
                onSubmit={(answers) => chat.submitInterview(i, answers)}
                onClose={close}
              />
            );
          }
          if (item.kind === 'applied') {
            return (
              <div
                key={i}
                data-agent-applied
                className={cn('inline-flex items-center gap-1.5 self-start rounded-md px-2.5 py-1 text-[11px]', DATA_CHIP_CLASS.green)}
              >
                <Check className="size-3.5" aria-hidden />
                {item.text}
              </div>
            );
          }
          return (
            <ContextMenu key={i}>
              <ContextMenuTrigger asChild>
                <div
                  data-agent-item={item.kind}
                  className={cn(
                    'max-w-[90%] rounded-lg px-3 py-2 text-sm',
                    item.kind === 'user' && 'self-end whitespace-pre-wrap bg-primary text-primary-foreground',
                    item.kind === 'assistant' && 'self-start bg-accent/50',
                    item.kind === 'error' && 'self-start whitespace-pre-wrap border border-destructive/40 text-destructive',
                  )}
                >
                  {item.kind === 'assistant' ? <Markdown content={item.text} /> : item.text}
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent className={MENU_WIDTH_SM}>
                <ContextMenuItem onSelect={() => void copyText(item.text)}>
                  <Copy className="mr-2 h-4 w-4" />
                  {t('menu.copyMessage')}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
        {busy && (
          <span className="inline-flex items-center gap-1.5 self-start px-1 text-xs text-muted-foreground" data-agent-busy>
            <Loader2 className="size-3 animate-spin" aria-hidden />
            {t('agent.thinking')}
          </span>
        )}
      </div>

      <footer className="flex flex-col gap-1.5 border-t border-border p-2">
        <textarea
          ref={inputRef}
          data-agent-input
          rows={2}
          value={draft}
          onChange={(e) => chat.setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (isComposing(e.nativeEvent)) return;
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            } else if (e.key === 'Escape') {
              // Nothing is lost: the draft and any answers are here on reopening.
              close();
            }
          }}
          placeholder={t('agent.placeholder')}
          aria-label={t('agent.placeholder')}
          className={cn(inputVariants(), '!h-auto min-h-control-md resize-none')}
        />
        <div className="flex items-center gap-2">
          {providerOptions.length > 0 && (
            <Popover>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  data-agent-modelbar
                  aria-label={t('agent.modelSettings')}
                  title={t('agent.modelSettings')}
                  className="inline-flex h-control-sm min-w-0 items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
                >
                  <Sparkles className="size-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{barSummary}</span>
                  <ChevronDown className="size-3 shrink-0" aria-hidden />
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" side="top" className="w-64 p-2 text-sm">
                <div className="flex flex-col gap-0.5" data-agent-provider aria-label={t('agent.provider')}>
                  <p className="px-1 pb-0.5 text-[10px] font-medium text-muted-foreground">{t('agent.provider')}</p>
                  {providerOptions.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => changeProvider(p)}
                      className={cn(
                        'flex items-center justify-between gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-hover',
                        p === provider && 'bg-accent/50',
                      )}
                    >
                      <span className="truncate">{providerShortLabel(p)}</span>
                      {p === provider && <Check className="size-3.5 shrink-0" aria-hidden />}
                    </button>
                  ))}
                </div>
                {namesModel && presets && presets.length > 0 && (
                  <div className="mt-2 flex flex-col gap-0.5">
                    <p className="px-1 pb-0.5 text-[10px] font-medium text-muted-foreground">{t('agent.model')}</p>
                    {presets.map((m) => (
                      <button
                        key={m.value}
                        type="button"
                        onClick={() => chat.pickEngine({model: m.value})}
                        className={cn(
                          'flex items-center justify-between gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-hover',
                          m.value === model && 'bg-accent/50',
                        )}
                      >
                        <span className="truncate">{m.label}</span>
                        {m.value === model && <Check className="size-3.5 shrink-0" aria-hidden />}
                      </button>
                    ))}
                  </div>
                )}
                {namesModel && (
                  <div className="mt-2 flex flex-col gap-1">
                    <p className="px-1 text-[10px] font-medium text-muted-foreground">
                      {presets ? t('agent.modelCustom') : t('agent.model')}
                    </p>
                    <Input
                      inputSize="sm"
                      value={model}
                      onChange={(e) => chat.pickEngine({model: e.target.value})}
                      placeholder={t('agent.modelPlaceholder')}
                      data-agent-model
                      aria-label={t('agent.model')}
                      className="text-xs"
                    />
                  </div>
                )}
                <div className="mt-2 flex flex-col gap-1">
                  <p className="px-1 text-[10px] font-medium text-muted-foreground">{t('ai.effort')}</p>
                  <div className="flex gap-1" data-agent-effort aria-label={t('ai.effort')}>
                    {EFFORTS.map((e) => (
                      <button
                        key={e.value}
                        type="button"
                        onClick={() => chat.pickEngine({effort: e.value})}
                        className={cn(
                          'h-control-sm flex-1 rounded-md border px-2.5 py-1.5 text-xs transition-colors',
                          effort === e.value ? 'border-ring bg-accent/40 text-foreground' : 'border-border text-muted-foreground hover:bg-hover',
                        )}
                      >
                        {t(e.key)}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  data-agent-thinking
                  aria-pressed={thinking}
                  onClick={() => chat.pickEngine({thinking: !thinking})}
                  className={cn(
                    'mt-2 flex h-control-sm w-full items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs transition-colors',
                    thinking ? 'border-ring bg-accent/40 text-foreground' : 'border-border text-muted-foreground hover:bg-hover',
                  )}
                >
                  <Brain className="size-3.5 shrink-0" aria-hidden />
                  <span className="flex-1 text-left">{t('agent.thinkingToggle')}</span>
                  {thinking && <Check className="size-3.5 shrink-0" aria-hidden />}
                </button>
              </PopoverContent>
            </Popover>
          )}
          <span className="flex-1" />
          {busy ? (
            <Button size="sm" variant="outline" className="ob-compact w-7 p-0" onClick={() => chat.stop()} title={t('agent.stop')} aria-label={t('agent.stop')}>
              <Square className="size-3.5" />
            </Button>
          ) : (
            <Button
              size="sm"
              className="ob-compact w-7 p-0"
              data-agent-send
              onClick={send}
              disabled={!draft.trim()}
              title={t('agent.send')}
              aria-label={t('agent.send')}
            >
              <ArrowUp className="size-4" />
            </Button>
          )}
        </div>
      </footer>
    </div>
  );
}

/**
 * The agent's `ask_user` interview: one question per step, each with options
 * (single or multi-select) and/or a typed answer. The panel keeps the answers so
 * far, and gets them back on the last step — the panel sends them as the user's
 * next message so the agent can continue.
 */
function InterviewCard({
  title,
  steps,
  draft: {step: stepIdx, picks, texts},
  onDraft,
  resolved,
  disabled,
  onSubmit,
  onClose,
}: {
  title?: string;
  steps: InterviewStep[];
  draft: InterviewDraft;
  onDraft: (change: (draft: InterviewDraft) => Partial<InterviewDraft>) => void;
  resolved?: boolean;
  disabled?: boolean;
  onSubmit: (answers: Array<{question: string; answer: string}>) => void;
  onClose: () => void;
}) {
  const {t} = useTranslation();

  if (resolved) {
    return (
      <div data-agent-interview className="self-start rounded-lg border border-border bg-background/60 px-3 py-2 text-[11px] text-muted-foreground">
        {t('agent.interviewSent')}
      </div>
    );
  }

  const step = steps[stepIdx];
  const sel = picks[step.id] ?? [];
  const choose = (value: string): void =>
    onDraft(({picks: prev}) => {
      const cur = prev[step.id] ?? [];
      if (step.multiple) return {picks: {...prev, [step.id]: cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value]}};
      return {picks: {...prev, [step.id]: cur.includes(value) ? [] : [value]}}; // single-select toggle/replace
    });
  const answerFor = (s: InterviewStep): string => {
    const chosen = (s.options ?? []).filter((o) => (picks[s.id] ?? []).includes(o.value)).map((o) => o.label);
    const typed = (texts[s.id] ?? '').trim();
    return [chosen.join(', '), typed].filter(Boolean).join(' — ');
  };
  const last = stepIdx === steps.length - 1;
  const advance = (): void => {
    if (last) onSubmit(steps.map((s) => ({question: s.question, answer: answerFor(s)})));
    else onDraft((d) => ({step: d.step + 1}));
  };

  return (
    <div data-agent-interview className="flex w-full max-w-full flex-col gap-2 self-start rounded-lg border border-border bg-background/60 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs font-medium">
          <Pencil className="size-3.5 text-primary" aria-hidden />
          {title || t('agent.interviewTitle')}
        </p>
        <span className="shrink-0 text-[10px] text-muted-foreground">{t('agent.interviewStep', {current: stepIdx + 1, total: steps.length})}</span>
      </div>
      <p className="text-sm">{step.question}</p>
      {step.options && step.options.length > 0 && (
        <div className="flex flex-col gap-1">
          {step.options.map((o) => {
            const picked = sel.includes(o.value);
            return (
              <button
                key={o.value}
                type="button"
                data-agent-interview-option
                onClick={() => choose(o.value)}
                className={cn(
                  'flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-sm transition-colors',
                  picked ? 'border-primary bg-primary/10' : 'border-border hover:bg-hover',
                )}
              >
                <span
                  className={cn(
                    'flex size-3.5 shrink-0 items-center justify-center border',
                    step.multiple ? 'rounded-[4px]' : 'rounded-full',
                    picked ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/40',
                  )}
                >
                  {picked && <Check className="size-2.5" />}
                </span>
                <span className="truncate">{o.label}</span>
              </button>
            );
          })}
        </div>
      )}
      {step.freeText && (
        <textarea
          rows={2}
          value={texts[step.id] ?? ''}
          onChange={(e) => onDraft((d) => ({texts: {...d.texts, [step.id]: e.target.value}}))}
          onKeyDown={(e) => { if (e.key === 'Escape' && !isComposing(e.nativeEvent)) onClose(); }}
          placeholder={t('agent.interviewPlaceholder')}
          aria-label={step.question}
          className={cn(inputVariants(), '!h-auto min-h-control-md resize-none')}
        />
      )}
      <div className="flex items-center justify-between gap-2">
        <Button size="sm" variant="ghost" disabled={stepIdx === 0 || disabled} onClick={() => onDraft((d) => ({step: Math.max(0, d.step - 1)}))}>
          {t('agent.interviewBack')}
        </Button>
        <Button size="sm" data-agent-interview-next disabled={disabled} onClick={advance}>
          {last ? t('agent.interviewSubmit') : t('agent.interviewNext')}
        </Button>
      </div>
    </div>
  );
}

export default AgentPanel;
