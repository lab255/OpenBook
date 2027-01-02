import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {setIdentityToken, setServerToken, type AiConfig, type AiStatus, type DataClient, type InstanceInfo} from '@book.dev/sdk';
import {afterEach, expect, it, vi, type Mock} from 'vitest';
import AiSettings from '@/components/AiSettings';
import {showToast} from '@/components/ui/toast';
import {DataProvider} from '@/data/DataProvider';
import {ConfirmProvider, I18nProvider, PreferencesProvider} from '@/providers';
import {aiConfigQueue} from '../aiConfigQueue';
import {identityUnavailable, personLeft} from '../person';

// Runs without the Able packages: the real controls have their own tests.
vi.mock('@/components/ui/choice-controls', () => ({RadioCards: () => null}));
vi.mock('@/components/ui/toast', async (original) => ({...await original<typeof import('@/components/ui/toast')>(), showToast: vi.fn()}));

afterEach(() => {
  cleanup();
  signOut();
  setServerToken(LIBRARY, null);
  vi.mocked(showToast).mockClear();
});

const LIBRARY = 'https://library.example';
const stored: AiConfig = {provider: 'claude', providers: {claude: {model: 'old', apiKeySet: false}}};
const withClaude = (patch: object, from = stored): AiConfig => ({...from, providers: {claude: {...from.providers?.claude, ...patch}}});
const lost = {message: 'Couldn’t save your AI settings'};

const waiting = 'Will save when you sign in again';

const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '');
/** Another `issue` is the same person with a renewed token. */
const signIn = (sub: string, issue = 1) =>
  act(() => setIdentityToken(`${encode({alg: 'EdDSA', typ: 'JWT'})}.${encode({iss: 'https://id.example', sub, iat: issue, exp: 9e9})}.sig`));

/** The token lapses, as after a laptop wakes. Nobody signed out. */
const lapse = () => act(() => setIdentityToken(null));
/** What AccountProvider does on a sign-out or a switch. */
const signOut = () => act(() => { setIdentityToken(null); personLeft(); });

async function setup() {
  const settle: Array<(error?: string) => Promise<void>> = [];
  const aiStatus = vi.fn(async () => ({config: stored, ready: false, embeddings: false, index: {pages: 0, builtAt: null}}) as unknown as AiStatus);
  const aiSetConfig = vi.fn((config: AiConfig) => new Promise<AiConfig>((resolve, reject) => {
    settle.push((error) => act(async () => { if (error) reject(new Error(error)); else resolve(config); }));
  }));
  const getInstanceInfo = vi.fn(async () => ({localOwner: false, youRole: 'admin', you: {verifiedVia: 'guest'}}) as unknown as InstanceInfo);
  const client = {connectionBaseUrl: LIBRARY, aiStatus, aiSetConfig, getInstanceInfo, aiSkills: async () => []} as unknown as DataClient;
  const queue = aiConfigQueue(client);
  await queue.read();
  const open = () => render(
    <I18nProvider><PreferencesProvider><ConfirmProvider><DataProvider client={client}><AiSettings /></DataProvider></ConfirmProvider></PreferencesProvider></I18nProvider>,
  );
  return {aiStatus, aiSetConfig, getInstanceInfo, queue, settle, open};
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

it('holds a waiting save through a sign-in hiccup, then sends it once', async () => {
  const {aiSetConfig, queue, settle} = await setup();
  signIn('ana');
  queue.save(withClaude({model: 'first'}));
  queue.save(withClaude({model: 'second'}));
  lapse();
  await settle[0]();
  expect(aiSetConfig).toHaveBeenCalledTimes(1);
  signIn('ana', 2);
  await waitFor(() => expect(aiSetConfig).toHaveBeenCalledTimes(2));
  await settle[1]();
  expect(aiSetConfig.mock.calls.map(([sent]) => sent.providers?.claude?.model)).toEqual(['first', 'second']);
  expect(queue.form).toBeNull();
  expect(showToast).not.toHaveBeenCalled();
});

it('tries again after a hiccup when the save was refused during it', async () => {
  const {aiSetConfig, queue, settle} = await setup();
  signIn('ana');
  queue.save(withClaude({model: 'new'}));
  lapse();
  await settle[0]('401');
  expect(aiSetConfig).toHaveBeenCalledTimes(1);
  signIn('ana', 2);
  await waitFor(() => expect(aiSetConfig).toHaveBeenCalledTimes(2));
  expect(aiSetConfig.mock.lastCall?.[0]).toEqual(withClaude({model: 'new'}));
  await settle[1]();
});

it.each([
  ['the desktop app', {localOwner: true, you: {verifiedVia: 'local'}}],
  ['the browser', {you: {verifiedVia: 'local'}}],
])('saves through a hiccup to a library on this computer, in %s', async (_, info) => {
  const {aiSetConfig, aiStatus, getInstanceInfo, queue, settle, open} = await setup();
  getInstanceInfo.mockResolvedValue(info as unknown as InstanceInfo);
  signIn('ana');
  lapse();
  open();
  await screen.findByDisplayValue('old');
  aiStatus.mockClear();
  act(() => queue.save(withClaude({model: 'new'})));
  await waitFor(() => expect(aiSetConfig).toHaveBeenCalledTimes(1));
  expect(screen.queryByText(waiting)).toBeNull();
  await settle[0]();
  expect(aiStatus).toHaveBeenCalledTimes(1);
  // A refusal is about the settings, not the sign-in: say so, and don't try again.
  act(() => queue.save(withClaude({model: 'bad'})));
  await settle[1]('No such model');
  expect(await screen.findByText('No such model')).toBeTruthy();
  expect(queue.form).toBeNull();
  expect(aiSetConfig).toHaveBeenCalledTimes(2);
});

it.each([
  ['checks who you are', () => {}],
  ['can’t be asked', (ask: Mock) => { ask.mockRejectedValue(new Error('offline')); }],
])('says a save is waiting for your sign-in when the server %s', async (_, arrange) => {
  const {aiSetConfig, getInstanceInfo, queue, settle, open} = await setup();
  arrange(getInstanceInfo);
  signIn('ana');
  open();
  await screen.findByDisplayValue('old');
  lapse();
  act(() => queue.save(withClaude({model: 'new'})));
  expect((await screen.findByText(waiting)).getAttribute('role')).toBe('status');
  expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  expect(aiSetConfig).not.toHaveBeenCalled();
  signIn('ana', 2);
  await waitFor(() => expect(aiSetConfig).toHaveBeenCalledTimes(1));
  expect(screen.queryByText(waiting)).toBeNull();
  await settle[0]();
  expect(aiSetConfig).toHaveBeenCalledTimes(1);
});

it('stops waiting when the account service can’t sign anyone in', async () => {
  const {aiSetConfig, queue, settle, open} = await setup();
  signIn('ana');
  open();
  await screen.findByDisplayValue('old');
  lapse();
  act(() => queue.save(withClaude({model: 'new'})));
  await screen.findByText(waiting);
  act(() => identityUnavailable());
  await waitFor(() => expect(aiSetConfig).toHaveBeenCalledTimes(1));
  await settle[0]('Only the owner can change this');
  expect(await screen.findByText('Only the owner can change this')).toBeTruthy();
  expect(screen.queryByText(waiting)).toBeNull();
  // What Ana typed is still hers alone, and signing in counts again.
  act(() => queue.save(withClaude({model: 'ana'})));
  act(() => queue.save(withClaude({model: 'ana 2'})));
  signIn('ben');
  expect(queue.form).toBeNull();
  await settle[1]();
  expect(aiSetConfig).toHaveBeenCalledTimes(2);
  lapse();
  act(() => queue.save(withClaude({model: 'ben'})));
  expect(await screen.findByText(waiting)).toBeTruthy();
});

it('saves at once with a server token, and waits only if that isn’t enough', async () => {
  setServerToken(LIBRARY, 'lan-secret');
  const {aiSetConfig, aiStatus, getInstanceInfo, queue, settle, open} = await setup();
  signIn('ana');
  open();
  await screen.findByDisplayValue('old');
  lapse();
  getInstanceInfo.mockClear(); // the screen has asked who is here; the save doesn't
  act(() => queue.save(withClaude({model: 'first'})));
  expect(aiSetConfig).toHaveBeenCalledTimes(1);
  expect(getInstanceInfo).not.toHaveBeenCalled();
  // The server wants its owner: keep the change, and say why it waits.
  await settle[0]('403');
  expect(await screen.findByText(waiting)).toBeTruthy();
  expect(aiSetConfig).toHaveBeenCalledTimes(1);
  signIn('ana', 2);
  await waitFor(() => expect(aiSetConfig).toHaveBeenCalledTimes(2));
  await settle[1]();
  // Accepted while signed out: from now on the server's answers are about the settings.
  lapse();
  aiStatus.mockClear();
  act(() => queue.save(withClaude({model: 'second'})));
  await settle[2]();
  expect(aiStatus).toHaveBeenCalledTimes(1);
  act(() => queue.save(withClaude({model: 'bad'})));
  await settle[3]('No such model');
  expect(await screen.findByText('No such model')).toBeTruthy();
  expect(screen.queryByText(waiting)).toBeNull();
});

it('never waits for a sign-in with an agent token, which replaces it', async () => {
  setServerToken(LIBRARY, 'obat_abc');
  const {aiSetConfig, queue, settle, open} = await setup();
  signIn('ana');
  open();
  await screen.findByDisplayValue('old');
  lapse();
  act(() => queue.save(withClaude({model: 'new'})));
  await settle[0]('Agent tokens can’t change this');
  expect(await screen.findByText('Agent tokens can’t change this')).toBeTruthy();
  expect(screen.queryByText(waiting)).toBeNull();
  expect(aiSetConfig).toHaveBeenCalledTimes(1);
});

it('drops a held save, and its message, when the person signs out', async () => {
  const {aiSetConfig, queue, open} = await setup();
  signIn('ana');
  open();
  await screen.findByDisplayValue('old');
  lapse();
  act(() => queue.save(withClaude({apiKey: 'sk-secret'})));
  await screen.findByText(waiting);
  signOut();
  await waitFor(() => expect(screen.queryByText(waiting)).toBeNull());
  expect(vi.mocked(showToast).mock.calls).toEqual([[lost]]);
  signIn('ben');
  expect(queue.form).toBeNull();
  expect(aiSetConfig).not.toHaveBeenCalled();
});

it('says so when a save refused during a hiccup is dropped by a sign-out', async () => {
  const {queue, settle} = await setup();
  signIn('ana');
  queue.save(withClaude({model: 'new'}));
  lapse();
  await settle[0]('401');
  await waitFor(() => expect(queue.held).toBe(true));
  signOut();
  expect(vi.mocked(showToast).mock.calls).toEqual([[lost]]);
});

it('still knows this computer when an earlier question fails late', async () => {
  const {aiSetConfig, getInstanceInfo, queue, settle} = await setup();
  let fail: (reason: Error) => void = () => {};
  getInstanceInfo.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }))
    .mockResolvedValueOnce({localOwner: true, you: {verifiedVia: 'local'}} as unknown as InstanceInfo);
  signIn('ana');
  lapse();
  queue.save(withClaude({model: 'first'}));
  queue.save(withClaude({model: 'second'}));
  await waitFor(() => expect(aiSetConfig).toHaveBeenCalledTimes(1));
  await act(async () => fail(new Error('timeout')));
  await settle[0]('No such model');
  expect(aiSetConfig).toHaveBeenCalledTimes(1);
  expect(queue.form).toBeNull();
});

it.each([
  ['someone else signs in after a hiccup', () => { lapse(); signIn('ben'); }],
  ['the account is switched', () => { signOut(); signIn('ben'); }],
  ['the person signs out', () => signOut()],
  ['the person signs out after a hiccup', () => { lapse(); signOut(); }],
])('drops a waiting save when %s', async (_, leave) => {
  const {aiSetConfig, queue, settle} = await setup();
  signIn('ana');
  queue.save(withClaude({model: 'first'}));
  queue.save(withClaude({model: 'second', apiKey: 'sk-secret'}));
  leave();
  expect(queue.form).toBeNull();
  expect(vi.mocked(showToast).mock.calls).toEqual([[lost]]);
  await settle[0]();
  expect(aiSetConfig).toHaveBeenCalledTimes(1);
});

it('sends the next person’s save only after the one in flight', async () => {
  const {aiSetConfig, queue, settle} = await setup();
  signIn('ana');
  queue.save(withClaude({model: 'ana'}));
  signOut();
  signIn('ben');
  queue.save(withClaude({model: 'ben'}));
  expect(aiSetConfig).toHaveBeenCalledTimes(1);
  await settle[0]();
  expect(aiSetConfig).toHaveBeenCalledTimes(2);
  expect(aiSetConfig.mock.lastCall?.[0]).toEqual(withClaude({model: 'ben'}));
  await settle[1]();
});

it('keeps what is typed through a hiccup, and clears it for the next person', async () => {
  const {aiSetConfig, open} = await setup();
  signIn('ana');
  open();
  const key = () => screen.findByLabelText('API key') as Promise<HTMLInputElement>;
  fireEvent.change(await key(), {target: {value: 'sk-secret'}});
  lapse();
  signIn('ana', 2);
  expect((await key()).value).toBe('sk-secret');
  lapse();
  signIn('ben');
  expect((await key()).value).toBe('');
  fireEvent.blur(await key());
  expect(JSON.stringify(aiSetConfig.mock.calls)).not.toContain('sk-secret');
});

it('shows the server’s reason for a refusal, unless a key was sent', async () => {
  const {queue, settle} = await setup();
  const errors: Array<string | undefined> = [];
  queue.onSettled(({error}) => errors.push(error));
  queue.save(withClaude({model: 'bad'}));
  await settle[0]('No such model');
  queue.save(withClaude({apiKey: 'sk-secret'}));
  await settle[1]('Bad key sk-secret');
  expect(errors).toEqual(['No such model', lost.message]);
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

it('reads the settings again after a refusal, so the next save starts from them', async () => {
  const {aiSetConfig, aiStatus, queue, settle} = await setup();
  const changed: AiConfig = {...stored, providers: {...stored.providers, mlx: {model: 'changed-there'}}};
  aiStatus.mockResolvedValue({config: changed, ready: false} as unknown as AiStatus);
  queue.save({...stored, effort: 'high'});
  await settle[0]('refused');
  expect(queue.current).toEqual(expect.objectContaining({providers: changed.providers}));
  queue.save({...queue.current!, effort: 'high'});
  expect(aiSetConfig.mock.lastCall?.[0]).toMatchObject({effort: 'high', providers: changed.providers});
  await settle[1]();
});

it.each([
  ['app', 'Change this in the OpenBook app on the computer with the library.'], ['computer', 'Change this on the computer with the library.'], [undefined, null],
])('says where to change what runs on the library\'s computer (%s)', async (changeIn, hint) => {
  const {aiSetConfig, aiStatus, open} = await setup();
  const config: AiConfig = {provider: 'mlx', transcription: {provider: 'local'}, providers: {mlx: {model: 'saved', baseUrl: 'http://127.0.0.1:8080'}}};
  aiStatus.mockResolvedValue({config, changeIn, ready: false, embeddings: false, index: {pages: 0, builtAt: null},
    transcription: {model: 'whisper', modelPresent: false, runtimeAvailable: false, ready: false, downloadUrl: 'https://models.example/whisper'}} as unknown as AiStatus);
  open();
  for (const value of ['saved', 'http://127.0.0.1:8080']) {
    const field = await screen.findByDisplayValue<HTMLInputElement>(value);
    expect(field.readOnly).toBe(!!hint);
    if (hint) fireEvent.blur(field);
  }
  expect(screen.getByRole<HTMLButtonElement>('button', {name: /^Enable/}).disabled).toBe(!!hint);
  expect(screen.queryAllByText(/^Change this/).map(({textContent}) => textContent)).toEqual(hint ? [hint, hint, hint] : []);
  expect(aiSetConfig).not.toHaveBeenCalled();
});
