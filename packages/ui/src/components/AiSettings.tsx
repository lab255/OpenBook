import {useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode} from 'react';
import {ChevronDown, ChevronRight, Trash2} from 'lucide-react';
import {providerSettings, type AiConfig, type AiEffort, type AiProvider, type AiProviderSettings, type AiSkill, type AiStatus, type AiTranscriptionConfig} from '@book.dev/sdk';
import {ScopeChip, SettingsField, SettingsScreen, SettingsSection, SettingsToggle, SETTINGS_CONTROL_CLASS} from '@/components/settings/primitives';
import {LocalTranscription} from './LocalTranscription';
import {RadioCards} from '@/components/ui/choice-controls';
import {Button} from '@/components/ui/button';
import {IconButton} from '@/components/ui/icon-button';
import {Select} from '@/components/ui/select';
import {useData} from '@/data';
import {aiConfigQueue, rebase} from '@/lib/aiConfigQueue';
import {watchPerson} from '@/lib/person';
import {useLibraryRights} from '@/lib/rights';
import {useConfirm, usePreferences, useTranslation} from '@/providers';
import {AI_FEATURES, type FeatureVisibility} from '@/lib/aiFeatures';
import {cn} from '@/lib/utils';

/** Providers that carry connection settings (everything except off/mock). */
const CONFIGURABLE: AiProvider[] = ['llama', 'mlx', 'openai', 'claude'];

/**
 * Settings → AI: the optional local model engine. Everything here talks to
 * the server's /api/ai surface; nothing runs in the browser. The provider
 * choices cover the cross-platform in-process engine (llama.cpp), Apple
 * Silicon's MLX, and any OpenAI-compatible local server.
 */
export default function AiSettings() {
  const {t} = useTranslation();
  const {settled, change} = useLibraryRights();
  // Somebody whose sign-in is on its way again keeps what they typed.
  if (change || !settled) return <LibraryAi />;
  return <SettingsScreen title={t('ai.title')} scope="device"><AiFeatures /></SettingsScreen>;
}

/** Which AI features show. Everybody's own choice, because it is kept on this device. */
function AiFeatures({chip = false}: {chip?: boolean}) {
  const {t} = useTranslation();
  const {preferences, update: updatePreferences} = usePreferences();
  return (
    <SettingsSection title={t('ai.features')} description={t('ai.featuresHint')}>
      {/* Beside the library's settings, this is the exception. */}
      {chip && <ScopeChip scope="device" />}
      <div className="flex flex-col gap-2">
        {AI_FEATURES.map((f) => (
          <div key={f.id} className="flex items-center justify-between gap-4">
            <span className="text-sm">{t(f.labelKey)}</span>
            <Select
              inputSize="sm"
              value={preferences.features[f.id] ?? 'recommended'}
              wrapperClassName="w-[160px]"
              onChange={(e) => updatePreferences({features: {[f.id]: e.target.value as FeatureVisibility}})}
            >
              <option value="recommended">{t('ai.featureVisibility.recommended')}</option>
              <option value="enabled">{t('ai.featureVisibility.enabled')}</option>
              <option value="disabled">{t('ai.featureVisibility.disabled')}</option>
            </Select>
          </div>
        ))}
      </div>
    </SettingsSection>
  );
}

function LibraryAi() {
  const client = useData();
  const queue = aiConfigQueue(client);
  const {t} = useTranslation();
  const confirm = useConfirm();
  const [status, setStatus] = useState<AiStatus | null>(null);
  // Reopened during a save: carry on from the form being saved.
  const [draft, setDraft] = useState<AiConfig | null>(queue.form);
  const [busy, setBusy] = useState(queue.form !== null);
  const held = useSyncExternalStore(queue.onHeld, () => queue.held);
  const [saveError, setSaveError] = useState<string | null>(null);
  const transcriptionPicker = useRef<HTMLButtonElement>(null);
  const [indexing, setIndexing] = useState(false);
  const [skills, setSkills] = useState<AiSkill[]>([]);
  // Which provider accordions are expanded. The default provider's opens
  // automatically once the config loads (see below).
  const [openProviders, setOpenProviders] = useState<Record<string, boolean>>({});

  const refresh = useCallback(async () => {
    try {
      const next = await queue.read();
      setStatus(next.status);
      setDraft((d) => d ?? next.config);
    } catch {
      setStatus(null);
    }
  }, [queue]);

  const refreshSkills = useCallback(async () => {
    try {
      setSkills(await client.aiSkills());
    } catch {
      setSkills([]);
    }
  }, [client]);

  useEffect(() => {
    void refresh();
    void refreshSkills();
  }, [refresh, refreshSkills]);

  // Open the default provider's accordion once it's known, so the active
  // provider's settings are visible without a click.
  useEffect(() => {
    if (draft && CONFIGURABLE.includes(draft.provider)) {
      setOpenProviders((o) => (draft.provider in o ? o : {...o, [draft.provider]: true}));
    }
  }, [draft]);

  // Poll while a model download is in flight.
  useEffect(() => {
    const provisioning = Object.values(status?.transcription?.runtime?.tools ?? {}).some((tool) => tool.status === 'provisioning');
    if (!provisioning && (!status?.download || status.download.done || status.download.error)) return;
    const timer = setTimeout(() => void refresh(), 1000);
    return () => clearTimeout(timer);
  }, [status, refresh]);

  // Keep whatever changed after the save began, and reset the rest. That also clears
  // a typed key once it is sent.
  useLayoutEffect(() => {
    const unsubscribe = queue.onSettled(({sent, truth, status: next, error, saving}) => {
      setDraft((d) => (d ? rebase(sent, d, truth) : truth));
      if (next) setStatus(next);
      if (error) setSaveError(error);
      setBusy(saving);
    });
    // The save may have ended between the first render and now.
    setDraft((d) => d && queue.current);
    setBusy(queue.form !== null);
    return unsubscribe;
  }, [queue]);

  // Someone else's form, and any key typed in it, must not be saved as the new person.
  useEffect(() => watchPerson((changed) => {
    if (!changed) return;
    setDraft(null);
    setStatus(null);
    setBusy(false);
    setSaveError(null);
    void refresh();
  }), [refresh]);

  const apply = (form: AiConfig) => {
    setDraft(form);
    setBusy(true);
    setSaveError(null);
    queue.save(form);
  };

  if (!draft) {
    return (
      <SettingsScreen title={t('ai.title')} scope="library">
        <p className="text-sm text-muted-foreground">…</p>
      </SettingsScreen>
    );
  }

  const provider = draft.provider;
  const download = status?.download;
  const downloading = Boolean(download && !download.done && !download.error);
  const progress = download?.total ? Math.round((download.received / download.total) * 100) : null;

  const providers: Array<{id: AiProvider; label: string; hint: string}> = [
    {id: 'off', label: t('ai.provider.off'), hint: t('ai.provider.offHint')},
    {id: 'llama', label: t('ai.provider.llama'), hint: t('ai.provider.llamaHint')},
    {id: 'mlx', label: t('ai.provider.mlx'), hint: t('ai.provider.mlxHint')},
    {id: 'openai', label: t('ai.provider.openai'), hint: t('ai.provider.openaiHint')},
    {id: 'claude', label: t('ai.provider.claude'), hint: t('ai.provider.claudeHint')},
  ];

  // Edit one provider's stored settings (merged into draft.providers[p]); apply
  // on blur. Read through providerSettings so a not-yet-migrated config works.
  const set = (p: AiProvider, patch: Partial<AiProviderSettings>): AiConfig => ({
    ...draft,
    providers: {...draft.providers, [p]: {...providerSettings(draft, p), ...patch}},
  });
  const audio: AiTranscriptionConfig = draft.transcription ?? {provider: 'local'};
  const setAudio = (patch: Partial<AiTranscriptionConfig>): AiConfig => ({
    ...draft,
    transcription: {...audio, ...patch},
  });
  const elsewhere = !!status?.changeIn;
  const changeHint = status?.changeIn && t(`ai.changeIn.${status.changeIn}`);
  const showAudioKeySet = Boolean(audio.apiKeySet) && audio.apiKey == null;
  const modelInput = (p: AiProvider, placeholder: string, hint: string, readOnly = false) => (
    <SettingsField label={t('ai.modelName')} hint={hint}>
      <input
        className={SETTINGS_CONTROL_CLASS}
        value={providerSettings(draft, p).model ?? ''}
        placeholder={placeholder}
        readOnly={readOnly}
        onChange={(e) => setDraft(set(p, {model: e.target.value}))}
        onBlur={readOnly ? undefined : () => apply(draft)}
      />
    </SettingsField>
  );

  // Every provider's connection settings, shown together so all are configurable
  // at once (the radio above only picks which is the default).
  const renderProviderConfig = (p: AiProvider) => {
    const s = providerSettings(draft, p);
    return (
      <ProviderAccordion
        key={p}
        id={`ai-section-${p}`}
        title={t(`ai.providerShort.${p}` as Parameters<typeof t>[0])}
        open={openProviders[p] ?? false}
        onToggle={() => setOpenProviders((o) => ({...o, [p]: !(o[p] ?? false)}))}
      >
        {p === 'llama' && (
          <>
            <SettingsField label={t('ai.modelFile')} hint={t('ai.modelFileHint')}>
              <input
                className={SETTINGS_CONTROL_CLASS}
                value={s.model ?? ''}
                placeholder="qwen2.5-1.5b-instruct-q4_k_m.gguf"
                onChange={(e) => setDraft(set(p, {model: e.target.value}))}
                onBlur={() => apply(draft)}
              />
            </SettingsField>
            <div className="flex items-center gap-3">
              <Button size="sm" variant="outline" disabled={downloading || elsewhere} onClick={() => void client.aiDownloadModel().then(() => refresh()).catch((e) => setSaveError(e instanceof Error ? e.message : String(e)))}>
                {downloading
                  ? progress !== null
                    ? t('ai.downloading', {progress: String(progress)})
                    : t('ai.downloadingNoPct')
                  : t('ai.downloadDefault')}
              </Button>
              {changeHint && <span className="text-xs text-muted-foreground">{changeHint}</span>}
              {download?.error && <span className="text-xs text-destructive">{download.error}</span>}
              {download?.done && <span className="text-xs text-muted-foreground">{t('ai.downloadDone')}</span>}
            </div>
          </>
        )}
        {p === 'mlx' && (
          <>
            <SettingsField label={t('ai.baseUrl')} hint={changeHint ?? t('ai.mlxUrlHint')}>
              <input
                className={SETTINGS_CONTROL_CLASS}
                value={s.baseUrl ?? ''}
                placeholder="http://127.0.0.1:8080"
                readOnly={elsewhere}
                onChange={(e) => setDraft(set(p, {baseUrl: e.target.value}))}
                onBlur={elsewhere ? undefined : () => apply(draft)}
              />
            </SettingsField>
            {modelInput(p, 'mlx-community/Qwen2.5-1.5B-Instruct-4bit', changeHint ?? t('ai.mlxModelHint'), elsewhere)}
          </>
        )}
        {p === 'openai' && (
          <>
            <SettingsField label={t('ai.baseUrl')} hint={t('ai.openaiUrlHint')}>
              <input
                className={SETTINGS_CONTROL_CLASS}
                value={s.baseUrl ?? ''}
                placeholder="http://127.0.0.1:11434"
                onChange={(e) => setDraft(set(p, {baseUrl: e.target.value}))}
                onBlur={() => apply(draft)}
              />
            </SettingsField>
            {modelInput(p, 'qwen2.5:1.5b', t('ai.openaiModelHint'))}
          </>
        )}
        {p === 'claude' && (() => {
          // Write-only key field. The server never returns the stored key, so
          // `s.apiKey` is only ever the NEW key being typed (or null on clear); a
          // stored key surfaces as a masked "key set" placeholder over an EMPTY
          // input — the input `value` is never bound to a real key string.
          const typed = typeof s.apiKey === 'string' ? s.apiKey : '';
          const showKeySet = Boolean(s.apiKeySet) && s.apiKey == null;
          const keyFieldId = 'ai-claude-apikey';
          const keyStatusId = 'ai-claude-apikey-status';
          return (
            <>
              <SettingsField label={t('ai.apiKey')} hint={t('ai.apiKeyHint')} htmlFor={keyFieldId}>
                <div className="flex items-center gap-2">
                  <input
                    id={keyFieldId}
                    type="password"
                    autoComplete="off"
                    aria-label={t('ai.apiKey')}
                    aria-describedby={showKeySet ? keyStatusId : undefined}
                    className={SETTINGS_CONTROL_CLASS}
                    value={typed}
                    placeholder={showKeySet ? t('ai.apiKeySet') : 'sk-ant-…'}
                    onChange={(e) => setDraft(set(p, {apiKey: e.target.value}))}
                    onBlur={() => apply(draft)}
                  />
                  {showKeySet && (
                    <Button
                      size="xs"
                      variant="outline"
                      className="shrink-0"
                      onClick={() => apply(set(p, {apiKey: null, apiKeySet: false}))}
                    >
                      {t('ai.apiKeyClear')}
                    </Button>
                  )}
                </div>
                {/* A real, always-rendered status node (not just the placeholder, which drops
                    on focus + is low-contrast) so a screen reader announces the stored-key state
                    and the blank-to-keep affordance. Referenced by the input's aria-describedby. */}
                {showKeySet && (
                  <p id={keyStatusId} className="text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{t('ai.apiKeySetStatus')}</span> · {t('ai.apiKeyKeepHint')}
                  </p>
                )}
              </SettingsField>
              {modelInput(p, 'claude-opus-4-8', t('ai.claudeModelHint'))}
            </>
          );
        })()}
      </ProviderAccordion>
    );
  };

  return (
    <SettingsScreen title={t('ai.title')} description={t('ai.description')} scope="library">
      <SettingsSection title={t('ai.transcription.title')} description={t('ai.transcription.description')} aria-busy={busy && !held}>
        <SettingsField label={t('ai.transcription.provider')} htmlFor="ai-transcription-provider">
          <Select
            id="ai-transcription-provider"
            ref={transcriptionPicker}
            value={audio.provider}
            onChange={(e) => {
              transcriptionPicker.current?.focus();
              apply(setAudio({provider: e.target.value as AiTranscriptionConfig['provider']}));
            }}
          >
            <option value="local">{t('ai.transcription.local')}</option>
            <option value="off">{t('ai.provider.off')}</option>
            <option value="openai-compat">{t('ai.transcription.cloud')}</option>
          </Select>
        </SettingsField>
        {audio.provider === 'openai-compat' && (
          <>
            <p className="text-sm text-muted-foreground">{t('ai.transcription.privacy')}</p>
            <SettingsField label={t('ai.baseUrl')} htmlFor="ai-transcription-url">
              <input
                id="ai-transcription-url"
                className={SETTINGS_CONTROL_CLASS}
                value={audio.baseUrl ?? ''}
                placeholder="https://api.openai.com"
                onChange={(e) => setDraft(setAudio({baseUrl: e.target.value}))}
                onBlur={() => apply(draft)}
              />
            </SettingsField>
            <SettingsField label={t('ai.modelName')} htmlFor="ai-transcription-model">
              <input
                id="ai-transcription-model"
                className={SETTINGS_CONTROL_CLASS}
                value={audio.model ?? ''}
                placeholder="whisper-1"
                onChange={(e) => setDraft(setAudio({model: e.target.value}))}
                onBlur={() => apply(draft)}
              />
            </SettingsField>
            <SettingsField label={t('ai.apiKey')} hint={t('ai.apiKeyHint')} htmlFor="ai-transcription-apikey">
              <div className="flex items-center gap-2">
                <input
                  id="ai-transcription-apikey"
                  type="password"
                  autoComplete="off"
                  aria-label={t('ai.apiKey')}
                  aria-describedby={showAudioKeySet ? 'ai-transcription-apikey-status' : undefined}
                  className={SETTINGS_CONTROL_CLASS}
                  value={typeof audio.apiKey === 'string' ? audio.apiKey : ''}
                  placeholder={showAudioKeySet ? t('ai.apiKeySet') : 'sk-…'}
                  onChange={(e) => setDraft(setAudio({apiKey: e.target.value}))}
                  onBlur={() => apply(draft)}
                />
                {showAudioKeySet && (
                  <Button size="xs" variant="outline" className="shrink-0"
                    onClick={() => apply(setAudio({apiKey: null, apiKeySet: false}))}>
                    {t('ai.apiKeyClear')}
                  </Button>
                )}
              </div>
              {showAudioKeySet && (
                <p id="ai-transcription-apikey-status" className="text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{t('ai.apiKeySetStatus')}</span> · {t('ai.apiKeyKeepHint')}
                </p>
              )}
            </SettingsField>
          </>
        )}
        {audio.provider === 'local' && status?.transcription && <LocalTranscription status={status} refresh={refresh} />}
        {audio.provider !== 'local' && <p className="text-xs text-muted-foreground">{t('ai.transcription.localInactive')}</p>}
        {/* Always there, so a screen reader announces the text when it arrives. */}
        <p role="status" className={held ? 'text-xs text-muted-foreground' : 'sr-only'}>{held && t('ai.saveHeld')}</p>
        {saveError && <p role="alert" className="text-xs text-destructive">{saveError}</p>}
      </SettingsSection>
      <SettingsSection title={t('ai.defaultEngine')} description={t('ai.defaultEngineHint')}>
        <RadioCards
          label={t('ai.providerLabel')}
          options={providers.map((p) => ({value: p.id, label: p.label, hint: p.hint}))}
          value={provider}
          onChange={(id) => apply({...draft, provider: id})}
          busy={busy && !held}
        />

        {/* Engine status line */}
        {provider !== 'off' && status?.config.provider === provider && (
          <p className={cn('text-xs', status.ready ? 'text-muted-foreground' : 'text-destructive')} data-ai-status>
            {status.ready
              ? t('ai.ready', {embeddings: status.embeddings ? t('ai.semantic') : t('ai.lexicalOnly')})
              : (status.detail ?? t('ai.notReady'))}
          </p>
        )}
      </SettingsSection>

      <div className="flex flex-col gap-2">{CONFIGURABLE.map(renderProviderConfig)}</div>

      {provider !== 'off' && (
        <SettingsSection title={t('ai.assistant')} description={t('ai.assistantHint')}>
          <SettingsField label={t('ai.effort')} hint={t('ai.effortHint')}>
            <Select
              inputSize="sm"
              value={draft.effort ?? 'med'}
              wrapperClassName="w-[180px]"
              data-ai-effort
              onChange={(e) => apply({...draft, effort: e.target.value as AiEffort})}
            >
              <option value="low">{t('ai.effortLow')}</option>
              <option value="med">{t('ai.effortMed')}</option>
              <option value="high">{t('ai.effortHigh')}</option>
            </Select>
          </SettingsField>
          <SettingsToggle
            label={t('ai.thinking')}
            hint={t('ai.thinkingHint')}
            checked={draft.thinking ?? true}
            onCheckedChange={(checked) => apply({...draft, thinking: checked})}
          />
        </SettingsSection>
      )}

      <AiFeatures chip />

      <SettingsSection title={t('ai.skills')} description={t('ai.skillsHint')}>
        <SkillsEditor skills={skills} onChange={refreshSkills} confirm={confirm} />
      </SettingsSection>

      <SettingsSection title={t('ai.search')} description={t('ai.searchHint')}>
        <div className="flex items-center gap-3">
          <Button
            size="sm"
            variant="outline"
            disabled={indexing}
            onClick={() => {
              setIndexing(true);
              void client
                .aiIndex()
                .then(() => refresh())
                .finally(() => setIndexing(false));
            }}
          >
            {indexing ? t('ai.indexing') : t('ai.reindex')}
          </Button>
          <span className="text-xs text-muted-foreground">
            {status && (status.index.builtAt || status.index.pages > 0) ? t('ai.indexed', {pages: String(status.index.pages)}) : t('ai.notIndexed')}
          </span>
        </div>
      </SettingsSection>
    </SettingsScreen>
  );
}

/** The prompt/recipe skills list + an inline editor for one new skill. */
function SkillsEditor({
  skills,
  onChange,
  confirm,
}: {
  skills: AiSkill[];
  onChange: () => Promise<void>;
  confirm: ReturnType<typeof useConfirm>;
}) {
  const client = useData();
  const {t} = useTranslation();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [saving, setSaving] = useState(false);

  const reset = (): void => {
    setName('');
    setDescription('');
    setInstructions('');
    setAdding(false);
  };

  const save = async (): Promise<void> => {
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      await client.aiSaveSkill({name, description, instructions});
      await onChange();
      reset();
    } finally {
      setSaving(false);
    }
  };

  const remove = async (skill: AiSkill): Promise<void> => {
    if (!(await confirm({title: t('ai.skillDelete'), description: skill.name, destructive: true, confirmText: t('ai.skillDelete')}))) return;
    await client.aiDeleteSkill(skill.name);
    await onChange();
  };

  return (
    <div className="flex flex-col gap-2" data-ai-skills>
      {skills.length === 0 && !adding && <p className="text-xs text-muted-foreground">{t('ai.skillEmpty')}</p>}
      {skills.map((skill) => (
        <div key={skill.name} className="flex items-start justify-between gap-3 rounded-md border border-border px-3 py-2.5">
          <span className="flex min-w-0 flex-col">
            <span className="font-mono text-sm font-medium">{skill.name}</span>
            {skill.description && <span className="text-xs text-muted-foreground">{skill.description}</span>}
          </span>
          <IconButton onClick={() => void remove(skill)} aria-label={t('ai.skillDelete')}>
            <Trash2 className="size-4" />
          </IconButton>
        </div>
      ))}

      {adding ? (
        <div className="flex flex-col gap-2 rounded-md border border-border px-3 py-3">
          <SettingsField label={t('ai.skillName')}>
            <input className={SETTINGS_CONTROL_CLASS} value={name} placeholder={t('ai.skillNamePlaceholder')} onChange={(e) => setName(e.target.value)} />
          </SettingsField>
          <SettingsField label={t('ai.skillDescription')}>
            <input
              className={SETTINGS_CONTROL_CLASS}
              value={description}
              placeholder={t('ai.skillDescriptionPlaceholder')}
              onChange={(e) => setDescription(e.target.value)}
            />
          </SettingsField>
          <SettingsField label={t('ai.skillInstructions')}>
            <textarea
              className={cn(SETTINGS_CONTROL_CLASS, '!h-auto min-h-24 resize-y')}
              value={instructions}
              placeholder={t('ai.skillInstructionsPlaceholder')}
              onChange={(e) => setInstructions(e.target.value)}
            />
          </SettingsField>
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={!name.trim() || saving} onClick={() => void save()}>
              {t('ai.skillSave')}
            </Button>
            <Button size="sm" variant="outline" onClick={reset}>
              {t('ai.skillCancel')}
            </Button>
          </div>
        </div>
      ) : (
        <Button size="sm" variant="outline" className="self-start" onClick={() => setAdding(true)}>
          {t('ai.skillAdd')}
        </Button>
      )}
    </div>
  );
}

/** A collapsible per-provider settings panel. `id` (`ai-section-<provider>`) is
 *  a stable scroll anchor for the section. */
function ProviderAccordion({
  id,
  title,
  open,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-4 rounded-lg border border-border">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-lg px-3.5 py-2.5 text-left transition-colors hover:bg-hover"
      >
        {open ? (
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        )}
        <span className="text-sm font-medium">{title}</span>
      </button>
      {open && <div className="flex flex-col gap-3 border-t border-border px-3.5 py-3">{children}</div>}
    </section>
  );
}
