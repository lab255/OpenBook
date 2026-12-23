import {afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import type {AiConfig, AiStatus, DataClient} from '@book.dev/sdk';
import AiSettings from '../AiSettings';
import {loadChoiceControls} from '@/components/ui/choice-controls';
import {aiConfigQueue} from '@/lib/aiConfigQueue';
import {DataProvider} from '@/data/DataProvider';
import {ConfirmProvider, I18nProvider, PreferencesProvider} from '@/providers';

beforeAll(loadChoiceControls);
afterEach(cleanup);

const chat: AiConfig = {provider: 'claude', providers: {claude: {model: 'chat-model', apiKeySet: true}}, effort: 'high', thinking: false};
const cloud: AiConfig['transcription'] = {provider: 'openai-compat', baseUrl: 'https://audio.example', model: 'audio-model', apiKeySet: true};

function setup(initial: AiConfig = chat, state: Partial<AiStatus> = {}) {
  let config = structuredClone(initial);
  const aiStatus = vi.fn(async (): Promise<AiStatus> => ({
    config: structuredClone(config), ready: false, embeddings: false, index: {pages: 0, builtAt: null},
    transcription: {model: 'base', modelPresent: false, runtimeAvailable: false, ready: false, downloadUrl: 'https://example.com/base.bin'},
    ...state,
  }));
  const aiSetConfig = vi.fn(async (next: AiConfig) => {
    // Simulate the server's redaction and preserve/set/clear key contract.
    const saved = structuredClone(next);
    const redact = (s: {apiKey?: string | null; apiKeySet?: boolean}, previous?: {apiKeySet?: boolean}) => {
      s.apiKeySet = s.apiKey === null ? false : Boolean(s.apiKey?.trim()) || Boolean(previous?.apiKeySet);
      delete s.apiKey;
    };
    if (saved.transcription) redact(saved.transcription, config.transcription);
    for (const [p, settings] of Object.entries(saved.providers ?? {})) {
      redact(settings, config.providers?.[p as keyof NonNullable<AiConfig['providers']>]);
    }
    config = saved;
    return structuredClone(config);
  });
  const aiDownloadModel = vi.fn<(_url?: string) => Promise<void>>(async () => {});
  const client = {aiStatus, aiSetConfig, aiDownloadModel, aiSkills: async () => []} as unknown as DataClient;
  const mount = () => render(
    <I18nProvider><PreferencesProvider><ConfirmProvider><DataProvider client={client}>
      <AiSettings />
    </DataProvider></ConfirmProvider></PreferencesProvider></I18nProvider>,
  );
  const view = mount();
  return {client, aiStatus, aiSetConfig, aiDownloadModel, view, mount};
}

async function section() {
  const picker = await screen.findByLabelText('Transcription provider') as HTMLButtonElement;
  return {picker, audio: within(picker.closest('section')!)};
}

describe('AI transcription settings', () => {
  it('defaults to local, shows cloud fields only for cloud, and round-trips all picker choices through status', async () => {
    const {aiSetConfig, view, mount} = setup();
    let {picker, audio} = await section();
    expect(picker.dataset.value).toBe('local');
    expect(audio.queryByLabelText('API key')).toBeNull();
    expect(audio.getByRole('button', {name: 'Enable local transcription'})).toBeTruthy();
    for (const provider of ['openai-compat', 'off', 'local']) {
      fireEvent.click(picker);
      fireEvent.click(await screen.findByRole('option', {name: provider === 'local' ? 'Default (local)' : provider === 'off' ? 'Off' : 'Cloud (OpenAI-compatible)'}));
      await waitFor(() => expect(picker.closest('section')?.getAttribute('aria-busy')).toBe('false'));
      expect(aiSetConfig.mock.lastCall?.[0]).toEqual({...chat, transcription: expect.objectContaining({provider})});
      expect(Boolean(audio.queryByLabelText('API key'))).toBe(provider === 'openai-compat');
      expect(Boolean(audio.queryByRole('button', {name: 'Enable local transcription'}))).toBe(provider === 'local');
      expect(Boolean(audio.queryByText(/Whisper model: Not downloaded/))).toBe(provider === 'local');
      if (provider !== 'local') expect(audio.getByText('Local Whisper is not used with this provider.')).toBeTruthy();
      if (provider === 'openai-compat') {
        expect((audio.getByLabelText('Server URL') as HTMLInputElement).value).toBe('');
        expect((audio.getByLabelText('Model') as HTMLInputElement).value).toBe('');
        expect((audio.getByLabelText('Server URL') as HTMLInputElement).placeholder).toBe('https://api.openai.com');
        expect((audio.getByLabelText('Model') as HTMLInputElement).placeholder).toBe('whisper-1');
        expect(audio.getByText(/sends meeting audio to the configured endpoint/)).toBeTruthy();
      }
    }
    view.unmount();
    const mounted = mount();
    ({picker, audio} = await section());
    expect(picker.dataset.value).toBe('local');
    mounted.unmount();
  });

  it.each(['', '   ', 'replacement-secret'])('keeps keys write-only on blur (%j)', async (typed) => {
    const {aiSetConfig} = setup({...chat, transcription: cloud});
    const {audio, picker} = await section();
    const input = audio.getByLabelText('API key') as HTMLInputElement;
    expect(input.value).toBe('');
    expect(input.getAttribute('aria-describedby')).toBe('ai-transcription-apikey-status');
    expect(audio.getByText(/Leave blank to keep the current key/)).toBeTruthy();
    fireEvent.change(input, {target: {value: typed}});
    fireEvent.blur(input);
    await waitFor(() => expect(picker.closest('section')?.getAttribute('aria-busy')).toBe('false'));
    expect(aiSetConfig.mock.lastCall?.[0].transcription?.apiKey ?? '').toBe(typed);
    expect(input.value).toBe('');
    expect(audio.getByRole('button', {name: 'Clear key'})).toBeTruthy();
  });

  it('clears only with explicit null and never replays the clear on subsequent saves', async () => {
    const {aiSetConfig} = setup({...chat, transcription: cloud});
    const {audio, picker} = await section();
    fireEvent.click(audio.getByRole('button', {name: 'Clear key'}));
    await waitFor(() => expect(picker.closest('section')?.getAttribute('aria-busy')).toBe('false'));
    expect(aiSetConfig.mock.lastCall?.[0]).toEqual({...chat, transcription: {...cloud, apiKey: null, apiKeySet: false}});
    expect(audio.queryByRole('button', {name: 'Clear key'})).toBeNull();
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole('option', {name: 'Off'}));
    await waitFor(() => expect(picker.closest('section')?.getAttribute('aria-busy')).toBe('false'));
    expect(aiSetConfig.mock.lastCall?.[0].transcription?.apiKey).toBeUndefined();
  });

  it('preserves chat config in transcription saves and transcription config in chat saves', async () => {
    const {aiSetConfig, view, mount} = setup({...chat, transcription: cloud});
    const {audio, picker} = await section();
    const url = audio.getByLabelText('Server URL');
    fireEvent.change(url, {target: {value: 'https://new.example'}});
    fireEvent.blur(url);
    await waitFor(() => expect(picker.closest('section')?.getAttribute('aria-busy')).toBe('false'));
    const updated = {...cloud, baseUrl: 'https://new.example'};
    expect(aiSetConfig.mock.lastCall?.[0]).toEqual({...chat, transcription: updated});
    const model = audio.getByLabelText('Model');
    fireEvent.change(model, {target: {value: 'new-model'}});
    fireEvent.blur(model);
    await waitFor(() => expect(picker.closest('section')?.getAttribute('aria-busy')).toBe('false'));
    updated.model = 'new-model';
    expect(aiSetConfig.mock.lastCall?.[0]).toEqual({...chat, transcription: updated});
    fireEvent.click(screen.getByRole('radio', {name: 'Off', description: /^No model/}));
    await waitFor(() => expect(picker.closest('section')?.getAttribute('aria-busy')).toBe('false'));
    expect(aiSetConfig.mock.lastCall?.[0]).toEqual({...chat, provider: 'off', transcription: updated});
    view.unmount();
    mount();
    const reloaded = await section();
    expect(reloaded.picker.dataset.value).toBe('openai-compat');
    expect((reloaded.audio.getByLabelText('Server URL') as HTMLInputElement).value).toBe(updated.baseUrl);
    expect((reloaded.audio.getByLabelText('Model') as HTMLInputElement).value).toBe(updated.model);
  });
  it.each(['ftp://audio.example', 'https://user:password@audio.example'])('surfaces rejected URL %s and restores the saved draft', async (baseUrl) => {
    const {aiSetConfig} = setup({...chat, transcription: cloud});
    const {audio, picker} = await section();
    const error = 'Transcription baseUrl must be an HTTP(S) URL without embedded credentials';
    aiSetConfig.mockRejectedValueOnce(new Error(error));
    const input = audio.getByLabelText('Server URL') as HTMLInputElement;
    fireEvent.change(input, {target: {value: baseUrl}});
    fireEvent.blur(input);
    expect((await audio.findByRole('alert')).textContent).toBe(error);
    expect(input.value).toBe(cloud?.baseUrl);
    expect(picker.closest('section')?.getAttribute('aria-busy')).toBe('false');

    fireEvent.change(input, {target: {value: 'https://valid.example'}});
    fireEvent.blur(input);
    await waitFor(() => expect(picker.closest('section')?.getAttribute('aria-busy')).toBe('false'));
    expect(audio.queryByRole('alert')).toBeNull();
    expect(input.value).toBe('https://valid.example');
  });

  it.each([
    ['transcription', 'save'],
    ['transcription', 'status'],
    ['chat', 'save'],
    ['chat', 'status'],
  ])('scrubs the %s key when the %s request rejects, and says a key is set only if it was accepted', async (target, failure) => {
    const {aiSetConfig, aiStatus} = setup({
      ...chat, providers: {claude: {model: 'chat-model', apiKeySet: false}},
      transcription: {...cloud!, apiKeySet: false},
    });
    const {audio, picker} = await section();
    const keySection = target === 'transcription' ? audio : within(document.getElementById('ai-section-claude')!);
    const input = keySection.getByLabelText('API key') as HTMLInputElement;
    if (failure === 'save') aiSetConfig.mockRejectedValueOnce(new Error('Save rejected'));
    else aiStatus.mockRejectedValueOnce(new Error('Status unavailable'));
    fireEvent.change(input, {target: {value: 'new-secret'}});
    fireEvent.blur(input);
    expect((await audio.findByRole('alert')).textContent).toBe(failure === 'save' ? 'Couldn’t save your AI settings' : 'Status unavailable');
    expect(input.value).toBe('');
    expect(Boolean(keySection.queryByRole('button', {name: 'Clear key'}))).toBe(failure === 'status');
    expect(picker.closest('section')?.getAttribute('aria-busy')).toBe('false');

    fireEvent.blur(audio.getByLabelText('Server URL'));
    await waitFor(() => expect(picker.closest('section')?.getAttribute('aria-busy')).toBe('false'));
    expect(aiSetConfig.mock.lastCall?.[0].transcription?.apiKey).toBeUndefined();
    expect(aiSetConfig.mock.lastCall?.[0].providers?.claude?.apiKey).toBeUndefined();
  });

  it('retains picker focus while saving, then saves the later selection', async () => {
    const {aiSetConfig} = setup({...chat, transcription: cloud});
    const {picker} = await section();
    const persist = aiSetConfig.getMockImplementation()!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    aiSetConfig.mockImplementationOnce(async (config) => {
      await pending;
      return persist(config);
    });
    picker.focus();
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole('option', {name: 'Off'}));
    expect(picker.disabled).toBe(false);
    expect(picker.closest('section')?.getAttribute('aria-busy')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(picker));
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole('option', {name: 'Default (local)'}));
    expect(aiSetConfig).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(document.activeElement).toBe(picker));

    release();
    await waitFor(() => expect(picker.closest('section')?.getAttribute('aria-busy')).toBe('false'));
    expect(aiSetConfig.mock.calls.map(([sent]) => sent.transcription?.provider)).toEqual(['off', 'local']);
    expect(picker.dataset.value).toBe('local');
    expect(document.activeElement).toBe(picker);
  });

});

describe('saving while a save is running', () => {
  const engine = (name: string) => screen.getByRole('radio', {name}) as HTMLInputElement;
  /** Holds each save until the test settles it. */
  const hold = ({aiSetConfig}: ReturnType<typeof setup>) => {
    const persist = aiSetConfig.getMockImplementation()!;
    const settle: Array<(error?: string) => void> = [];
    aiSetConfig.mockImplementation((next) => new Promise((resolve, reject) => {
      settle.push((error) => (error ? reject(new Error(error)) : resolve(persist(next))));
    }));
    return settle;
  };
  const idle = () => waitFor(() => expect(screen.getByRole('radiogroup').getAttribute('aria-busy')).not.toBe('true'));
  const key = () => within(document.getElementById('ai-section-claude')!).getByLabelText('API key') as HTMLInputElement;

  it('saves the last engine chosen during a save, and shows it all along', async () => {
    const view = setup();
    const settle = hold(view);
    await section();
    fireEvent.click(engine('Off'));
    expect(engine('Off').checked).toBe(true);
    fireEvent.click(engine('MLX (Apple Silicon)'));
    fireEvent.click(engine('Built-in (llama.cpp)'));
    expect(engine('Built-in (llama.cpp)').checked).toBe(true);
    expect(view.aiSetConfig).toHaveBeenCalledTimes(1);

    settle[0]();
    await waitFor(() => expect(view.aiSetConfig).toHaveBeenCalledTimes(2));
    expect(engine('Built-in (llama.cpp)').checked).toBe(true);
    expect(view.aiSetConfig.mock.lastCall?.[0].provider).toBe('llama');
    settle[1]();
    await idle();
    expect(engine('Built-in (llama.cpp)').checked).toBe(true);
    expect(view.aiSetConfig).toHaveBeenCalledTimes(2);
  });

  it('goes back to the engine in use when the last choice fails', async () => {
    const view = setup();
    const settle = hold(view);
    await section();
    fireEvent.click(engine('Off'));
    fireEvent.click(engine('Built-in (llama.cpp)'));
    settle[0]();
    await waitFor(() => expect(settle).toHaveLength(2));
    settle[1]('Rejected');
    expect((await screen.findByRole('alert')).textContent).toBe('Rejected');
    // The first save went through.
    expect(engine('Off').checked).toBe(true);
    expect(view.aiSetConfig).toHaveBeenCalledTimes(2);
  });

  it('keeps an engine chosen while a field saves, even if that save fails', async () => {
    const view = setup({...chat, transcription: cloud});
    const settle = hold(view);
    const {audio} = await section();
    const url = audio.getByLabelText('Server URL');
    fireEvent.change(url, {target: {value: 'ftp://bad.example'}});
    fireEvent.blur(url);
    fireEvent.click(engine('Off'));
    settle[0]('Bad URL');
    await waitFor(() => expect(settle).toHaveLength(2));
    // Built on what the server has, not on the rejected edit.
    expect(view.aiSetConfig.mock.lastCall?.[0]).toEqual({...chat, provider: 'off', transcription: cloud});
    settle[1]();
    await idle();
    expect(engine('Off').checked).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe('Bad URL');
  });

  it('reports nothing when the engine that was refused has been replaced', async () => {
    const view = setup();
    const settle = hold(view);
    await section();
    fireEvent.click(engine('Off'));
    fireEvent.click(engine('Built-in (llama.cpp)'));
    settle[0]('Rejected');
    await waitFor(() => expect(settle).toHaveLength(2));
    settle[1]();
    await idle();
    expect(engine('Built-in (llama.cpp)').checked).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('saves in order when Settings is closed and reopened', async () => {
    const view = setup();
    const settle = hold(view);
    await section();
    fireEvent.click(engine('Off'));
    fireEvent.click(engine('MLX (Apple Silicon)'));
    view.view.unmount();
    view.mount();
    await section();
    // The new screen shows what is on its way, not what the server still has.
    expect(engine('MLX (Apple Silicon)').checked).toBe(true);
    fireEvent.click(engine('Built-in (llama.cpp)'));
    settle[0]();
    await waitFor(() => expect(settle).toHaveLength(2));
    settle[1]();
    await idle();
    expect(view.aiSetConfig.mock.calls.map(([sent]) => sent.provider)).toEqual(['off', 'llama']);
    expect(engine('Built-in (llama.cpp)').checked).toBe(true);
  });

  it('keeps and saves text entered during a save, and leaves unfinished text alone', async () => {
    const view = setup({...chat, transcription: cloud});
    const settle = hold(view);
    const {audio} = await section();
    fireEvent.click(engine('Off'));
    const model = screen.getByDisplayValue('chat-model') as HTMLInputElement;
    fireEvent.change(model, {target: {value: 'new-model'}});
    fireEvent.blur(model);
    fireEvent.change(audio.getByLabelText('Model'), {target: {value: 'half-ty'}});
    settle[0]();
    await waitFor(() => expect(settle).toHaveLength(2));
    expect(view.aiSetConfig.mock.lastCall?.[0]).toEqual({
      ...chat, provider: 'off', providers: {claude: {model: 'new-model', apiKeySet: true}}, transcription: cloud,
    });
    settle[1]();
    await idle();
    expect(model.value).toBe('new-model');
    expect((audio.getByLabelText('Model') as HTMLInputElement).value).toBe('half-ty');
    expect(view.aiSetConfig).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, 'Rejected'])('sends a typed key once and then forgets it (%s)', async (failure) => {
    const view = setup();
    const settle = hold(view);
    await section();
    fireEvent.change(key(), {target: {value: 'new-secret'}});
    fireEvent.blur(key());
    fireEvent.click(engine('Off'));
    settle[0](failure);
    await waitFor(() => expect(settle).toHaveLength(2));
    expect(JSON.stringify(view.aiSetConfig.mock.calls[0])).toContain('new-secret');
    expect(JSON.stringify(view.aiSetConfig.mock.calls[1])).not.toContain('new-secret');
    expect(JSON.stringify({...aiConfigQueue(view.client), client: null})).not.toContain('new-secret');
    settle[1]();
    await idle();
    expect(aiConfigQueue(view.client).form).toBeNull();
    expect(key().value).toBe('');
    // A lost key is worth saying, even though the engine was saved.
    expect(screen.queryByRole('alert')?.textContent).toBe(failure && 'Couldn’t save your AI settings');
  });

  it('builds on a save that went through but could not be read back', async () => {
    const view = setup({...chat, transcription: cloud});
    const settle = hold(view);
    const {audio} = await section();
    const url = audio.getByLabelText('Server URL') as HTMLInputElement;
    fireEvent.change(url, {target: {value: 'https://new.example'}});
    fireEvent.blur(url);
    fireEvent.click(engine('Off'));
    view.aiStatus.mockRejectedValueOnce(new Error('Status unavailable'));
    settle[0]();
    await waitFor(() => expect(settle).toHaveLength(2));
    expect(view.aiSetConfig.mock.lastCall?.[0]).toEqual({...chat, provider: 'off', transcription: {...cloud, baseUrl: 'https://new.example'}});
    settle[1]();
    await idle();
    expect(url.value).toBe('https://new.example');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the saved engine when it cannot be read back', async () => {
    const view = setup();
    await section();
    view.aiStatus.mockRejectedValueOnce(new Error('Status unavailable'));
    fireEvent.click(engine('Off'));
    expect((await screen.findByRole('alert')).textContent).toBe('Status unavailable');
    expect(engine('Off').checked).toBe(true);
  });
});

const fresh: NonNullable<AiStatus['transcription']> = {
  model: 'base', modelPresent: false, runtimeAvailable: false, ready: false, downloadUrl: 'https://example.com/base.bin',
  runtime: {target: 'fixture', tools: {'whisper-cli': {status: 'missing'}, ffmpeg: {status: 'missing'}}},
};

it('enables once, polls runtime then model progress, and finishes ready', async () => {
  const state: Partial<AiStatus> = {transcription: structuredClone(fresh)};
  const {aiDownloadModel} = setup(chat, state);
  const {audio} = await section();
  aiDownloadModel.mockImplementation(async () => {
    state.transcription!.runtime!.tools['whisper-cli'].status = 'provisioning';
    state.download = {url: fresh.downloadUrl, received: 0, total: null, done: false};
  });
  fireEvent.click(audio.getByRole('button', {name: 'Enable local transcription'}));
  expect(await audio.findByText('whisper-cli: Preparing runtime…')).toBeTruthy();
  expect((audio.getByRole('button', {name: 'Setting up local transcription…'}) as HTMLButtonElement).disabled).toBe(true);
  expect(aiDownloadModel).toHaveBeenCalledExactlyOnceWith(fresh.downloadUrl);
  state.transcription!.runtime!.tools = {'whisper-cli': {status: 'provisioned'}, ffmpeg: {status: 'provisioned'}};
  state.download = {url: fresh.downloadUrl, received: 50, total: 100, done: false};
  expect(await audio.findByText('Whisper model: Downloading 50%', {}, {timeout: 2500})).toBeTruthy();
  state.transcription = {...state.transcription!, modelPresent: true, runtimeAvailable: true, ready: true};
  state.download.done = true;
  expect(await audio.findByText('Ready to transcribe.', {}, {timeout: 2500})).toBeTruthy();
  expect(audio.queryByRole('button', {name: /local transcription/})).toBeNull();
});

it.each(['model', 'runtime'])('offers an update for stale %s receipts', async (stage) => {
  const transcription = structuredClone(fresh);
  if (stage === 'model') Object.assign(transcription, {modelPresent: true, modelUpdateAvailable: true});
  else transcription.runtime!.tools.ffmpeg = {status: 'missing', installedVersion: '1', version: '2'};
  setup(chat, {transcription});
  const {audio} = await section();
  expect(audio.getByRole('button', {name: 'Update local transcription'})).toBeTruthy();
  expect(audio.getByText(`${stage === 'model' ? 'Whisper model' : 'FFmpeg'}: Update available`)).toBeTruthy();
});

it('keeps partial unsupported runtime informative and names active and broken overrides', async () => {
  const transcription = structuredClone(fresh);
  transcription.runtime!.tools = {'whisper-cli': {status: 'unsupported'}, ffmpeg: {status: 'provisioned'}};
  const {view} = setup(chat, {transcription});
  let {audio} = await section();
  expect(audio.getByText(/whisper-cli: Built-in runtime unavailable.*OPENBOOK_WHISPER_BIN/)).toBeTruthy();
  expect(audio.queryByRole('alert')).toBeNull();
  expect(audio.getByText('FFmpeg: Installed')).toBeTruthy();
  expect(audio.getByRole('button', {name: 'Download available components'})).toBeTruthy();
  view.unmount();
  transcription.runtime!.tools = {
    'whisper-cli': {status: 'unsupported', override: 'OPENBOOK_WHISPER_BIN', available: true},
    ffmpeg: {status: 'missing', override: 'OPENBOOK_FFMPEG_BIN', available: false},
  };
  setup(chat, {transcription});
  ({audio} = await section());
  expect(audio.getByText('whisper-cli: Using OPENBOOK_WHISPER_BIN.')).toBeTruthy();
  expect(audio.getByText(/FFmpeg: OPENBOOK_FFMPEG_BIN is set, but/)).toBeTruthy();
});

it.each(['runtime', 'model', 'request'])('names the failing %s stage and allows retry', async (stage) => {
  const transcription = structuredClone(fresh);
  const state: Partial<AiStatus> = {transcription};
  if (stage === 'runtime') {
    transcription.runtime!.tools.ffmpeg = {status: 'failed', detail: 'offline'};
    state.download = {url: fresh.downloadUrl, received: 100, total: 100, done: true, error: 'ffmpeg: offline'};
  }
  if (stage === 'model') state.download = {url: fresh.downloadUrl, received: 0, total: 100, done: false, error: 'checksum mismatch'};
  const {aiDownloadModel} = setup(chat, state);
  const {audio} = await section();
  if (stage === 'request') {
    aiDownloadModel.mockRejectedValueOnce(new Error('Forbidden'));
    fireEvent.click(audio.getByRole('button', {name: 'Enable local transcription'}));
  }
  expect((await audio.findByRole('alert')).textContent).toBe(stage === 'runtime' ? 'FFmpeg: Failed: offline' : stage === 'model' ? 'Whisper model: checksum mismatch' : 'Could not start local transcription setup: Forbidden');
  expect((audio.getByRole('button', {name: 'Enable local transcription'}) as HTMLButtonElement).disabled).toBe(false);
});
