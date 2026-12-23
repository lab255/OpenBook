import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {setIdentityToken, type AiConfig, type AiStatus, type DataClient} from '@book.dev/sdk';
import {afterEach, expect, it, vi} from 'vitest';
import AiSettings from '@/components/AiSettings';
import {showToast} from '@/components/ui/toast';
import {DataProvider} from '@/data/DataProvider';
import {ConfirmProvider, I18nProvider, PreferencesProvider} from '@/providers';
import {aiConfigQueue} from '../aiConfigQueue';

// Runs without the Able packages: the real controls have their own tests.
vi.mock('@/components/ui/choice-controls', () => ({RadioCards: () => null}));
vi.mock('@/components/ui/toast', async (original) => ({...await original<typeof import('@/components/ui/toast')>(), showToast: vi.fn()}));

afterEach(() => {
  cleanup();
  act(() => setIdentityToken(null));
  vi.mocked(showToast).mockClear();
});

const stored: AiConfig = {provider: 'claude', providers: {claude: {model: 'old', apiKeySet: false}}};
const withClaude = (patch: object, from = stored): AiConfig => ({...from, providers: {claude: {...from.providers?.claude, ...patch}}});
const lost = {message: 'Couldn’t save your AI settings'};

const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '');
/** Another `issue` is the same person with a renewed token. */
const signIn = (sub: string, issue = 1) =>
  act(() => setIdentityToken(`${encode({alg: 'EdDSA', typ: 'JWT'})}.${encode({iss: 'https://id.example', sub, iat: issue, exp: 9e9})}.sig`));

async function setup() {
  const settle: Array<(error?: string) => Promise<void>> = [];
  const aiStatus = vi.fn(async () => ({config: stored, ready: false, embeddings: false, index: {pages: 0, builtAt: null}}) as unknown as AiStatus);
  const aiSetConfig = vi.fn((config: AiConfig) => new Promise<AiConfig>((resolve, reject) => {
    settle.push((error) => act(async () => { if (error) reject(new Error(error)); else resolve(config); }));
  }));
  const client = {aiStatus, aiSetConfig, aiSkills: async () => []} as unknown as DataClient;
  const queue = aiConfigQueue(client);
  await queue.read();
  const open = () => render(
    <I18nProvider><PreferencesProvider><ConfirmProvider><DataProvider client={client}><AiSettings /></DataProvider></ConfirmProvider></PreferencesProvider></I18nProvider>,
  );
  return {aiStatus, aiSetConfig, queue, settle, open};
}

it('says a key is stored when the save worked but could not be read back', async () => {
  const {aiStatus, queue, settle} = await setup();
  queue.save(withClaude({apiKey: 'sk-secret'}));
  aiStatus.mockRejectedValueOnce(new Error('offline'));
  await settle[0]();
  expect(queue.current).toEqual(withClaude({apiKeySet: true}));
  // It was saved, so there is nothing to report.
  expect(showToast).not.toHaveBeenCalled();
});

it('reports a save refused after Settings closes, without quoting it', async () => {
  const {queue, settle} = await setup();
  queue.save(withClaude({apiKey: 'sk-secret'}));
  await settle[0]('Bad key sk-secret');
  expect(vi.mocked(showToast).mock.calls).toEqual([[lost]]);
  expect(queue.current).toEqual(stored);
});

it('drops a waiting save when the account changes, but not when a token is renewed', async () => {
  const {aiSetConfig, queue, settle} = await setup();
  signIn('ana');
  queue.save(withClaude({model: 'first'}));
  queue.save(withClaude({model: 'second'}));
  signIn('ana', 2);
  await settle[0]();
  expect(aiSetConfig).toHaveBeenCalledTimes(2);

  queue.save(withClaude({model: 'third', apiKey: 'sk-secret'}));
  signIn('ben');
  expect(JSON.stringify(queue.current)).not.toContain('sk-secret');
  expect(vi.mocked(showToast).mock.calls).toEqual([[lost]]);
  await settle[1]();
  expect(aiSetConfig).toHaveBeenCalledTimes(2);

  // The next person can save straight away.
  queue.save(withClaude({model: 'ben'}));
  expect(aiSetConfig.mock.lastCall?.[0]).toEqual(withClaude({model: 'ben'}));
});

it('clears what was typed when the account changes with Settings open', async () => {
  const {aiSetConfig, open} = await setup();
  signIn('ana');
  open();
  fireEvent.change(await screen.findByLabelText('API key'), {target: {value: 'sk-secret'}});
  signIn('ben');
  const key = await screen.findByLabelText('API key') as HTMLInputElement;
  expect(key.value).toBe('');
  fireEvent.blur(key);
  expect(JSON.stringify(aiSetConfig.mock.calls)).not.toContain('sk-secret');
});

it('catches up when a save ends while Settings is opening', async () => {
  const {queue, open} = await setup();
  queue.save(withClaude({model: 'refused'}));
  const subscribe = queue.onSettled.bind(queue);
  vi.spyOn(queue, 'onSettled').mockImplementationOnce((listener) => {
    queue.form = null; // Refused after the first render, before the screen was listening.
    return subscribe(listener);
  });
  open();
  await waitFor(() => expect(screen.getByDisplayValue('old')).toBeTruthy());
  expect(screen.queryByDisplayValue('refused')).toBeNull();
  expect(document.querySelector('[aria-busy="true"]')).toBeNull();
});
