import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import type {AgentChange, AgentChatEvent, AgentChatOptions, DataClient} from '@book.dev/sdk';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

interface Reply {
  messages: Array<{role: string; content: string}>;
  emit: (event: AgentChatEvent) => void;
  finish: () => void;
  options: AgentChatOptions;
}

const world = vi.hoisted(() => ({client: null as unknown, accountId: null as string | null, subject: null as string | null, page: 'page-1'}));

vi.mock('@/data', () => ({useData: () => world.client}));
vi.mock('@/providers', async () => {
  const {t} = await import('@/i18n');
  return {
    useHud: () => ({setHud: vi.fn()}),
    useNavigation: () => ({closeSplit: vi.fn(), openInSplit: vi.fn(), primaryPageId: world.page, pageLabel: (id: string) => `Title of ${id}`}),
    useOptionalAccount: () => ({
      activeAccountId: world.accountId,
      accounts: world.accountId ? [{id: world.accountId, subject: world.subject}] : [],
    }),
    useTranslation: () => ({t}),
  };
});
const apply = vi.hoisted(() => vi.fn());
const route = vi.hoisted(() => vi.fn());
vi.mock('@/lib/aiBridge', () => ({aiBridge: {applyProposals: apply}, routeAiSuggestions: route}));

import {getIdentityCredential, HttpDataClient, setIdentityToken} from '@book.dev/sdk';
import {agentConversation} from '@/lib/agentConversation';
import {personLeft, signingOut} from '@/lib/person';
import {AgentConversationHost} from '../AgentConversationHost';
import {AgentPanel} from '../AgentPanel';

let replies: Reply[];
const library = () => ({
  aiStatus: vi.fn(async () => ({ready: true, config: {provider: 'mock' as const}})),
  agentChat: vi.fn((messages: Reply['messages'], emit: Reply['emit'], options: AgentChatOptions) =>
    new Promise<void>((resolve) => { replies.push({messages, emit, options, finish: resolve}); })),
}) as unknown as DataClient;

const App = ({open}: {open: boolean}) => <><AgentConversationHost />{open && <AgentPanel />}</>;
const start = async () => {
  const view = render(<App open />);
  await act(async () => {});
  const show = async (open: boolean) => { view.rerender(<App open={open} />); await act(async () => {}); };
  return {show, reopen: async () => { await show(false); await show(true); }};
};
const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', {name: 'Ask anything…'});
const type = (text: string) => fireEvent.change(box(), {target: {value: text}});
const ask = (text: string) => { type(text); fireEvent.click(screen.getByRole('button', {name: 'Send'})); };
const emit = (event: AgentChatEvent, reply = replies[replies.length - 1]) => act(() => reply.emit(event));
const finish = (reply = replies[replies.length - 1]) => act(async () => reply.finish());
const edit = (id: string, pageId: string) => ({id, pageId, kind: 'append_blocks', summary: '', payload: {pageId}});
const allow = () => fireEvent.click(document.querySelector('[data-agent-permission-allow]')!);
const request = async (message: string) => {
  ask(message);
  emit({type: 'permission_request', summary: 'fix the title', pageId: world.page, pageTitle: 'Page One'});
  await finish();
};
const approve = async (message: string) => { await request(message); allow(); };
const approveExternal = async () => {
  ask('Look it up');
  emit({type: 'permission_request', kind: 'external_tools', summary: 'use external tools'});
  await finish();
  allow();
};
/** The marks that keep each name's direction to itself don't show. */
const plain = (text: string | null) => (text ?? '').replace(/[\u2068\u2069]/g, '');
const says = (text: string) => screen.getByText((_, el) => plain(el?.textContent ?? '') === text && el!.children.length === 0);
const lastOptions = () => replies[replies.length - 1].options;
const jws = (sub: string) => ['{"alg":"none"}', JSON.stringify({iss: 'https://account.test', sub, exp: 4e9}), 'x']
  .map((part) => btoa(part).replace(/=+$/, '')).join('.');

beforeEach(() => {
  replies = [];
  world.client = library();
  world.accountId = null;
  world.subject = null;
  world.page = 'page-1';
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {configurable: true, value: vi.fn()});
});
afterEach(() => {
  cleanup();
  act(() => setIdentityToken(null));
  personLeft();
  vi.clearAllMocks();
});

it('keeps the messages, the draft and the interview answers', async () => {
  const {reopen} = await start();
  ask('Help me');
  emit({type: 'interview', steps: [
    {id: 'a', question: 'Which one?', options: [{value: 'x', label: 'First'}]},
    {id: 'b', question: 'Why?', freeText: true},
  ]});
  await finish();
  fireEvent.click(screen.getByRole('button', {name: 'First'}));
  fireEvent.click(screen.getByRole('button', {name: 'Next'}));
  fireEvent.change(screen.getByRole('textbox', {name: 'Why?'}), {target: {value: 'Because'}});
  type('Not sent yet');

  await reopen();
  expect(screen.getByText('Help me')).toBeTruthy();
  expect(box().value).toBe('Not sent yet');
  expect(box().selectionStart).toBe('Not sent yet'.length);
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', {name: 'Why?'}).value).toBe('Because');
  fireEvent.click(document.querySelector('[data-agent-interview-next]')!);
  expect(replies[1].messages[replies[1].messages.length - 1].content).toMatch(/Which one\?\n {2}First\n- Why\?\n {2}Because/);
});

it('carries on with a reply while closed', async () => {
  const {show} = await start();
  ask('Tell me');
  emit({type: 'token', text: 'One '});
  await show(false);
  expect(replies[0].options.signal!.aborted).toBe(false);
  emit({type: 'token', text: 'two'});
  await show(true);
  expect(screen.getByText('One two')).toBeTruthy();
  emit({type: 'final', text: 'One two three'});
  await finish();
  expect(screen.getByText('One two three')).toBeTruthy();
  ask('And then?');
  expect(replies[1].messages.map((m) => m.content)).toEqual(['Tell me', 'One two three', 'And then?']);
});

it('adds a reply that arrives all at once, and keeps the one before it', async () => {
  await start();
  for (const answer of ['First answer', 'Second answer']) {
    ask('Tell me');
    emit({type: 'final', text: answer});
    await finish();
  }
  expect(screen.getByText('First answer')).toBeTruthy();
  expect(screen.getByText('Second answer')).toBeTruthy();
});

it('sends one keepalive cancellation to the original library as the person signing out', async () => {
  const original = jws('ada');
  setIdentityToken(original);
  const posts: Array<{url: string; init: RequestInit}> = [];
  const client = new HttpDataClient('https://original.example', 'original-token', {
    getIdentity: getIdentityCredential,
    fetchImpl: async (url, init = {}) => {
      posts.push({url, init});
      if (init.keepalive) throw new Error('old server');
      return new Response(new ReadableStream({start(controller) {
        init.signal!.addEventListener('abort', () => controller.error(new Error('stopped')));
      }}));
    },
  });
  client.aiStatus = library().aiStatus;
  client.getInstanceInfo = async () => ({}) as never;
  world.client = client;
  const {show} = await start();
  ask('Tell me');
  await show(false);
  expect(posts).toHaveLength(1);
  act(() => {
    signingOut();
    expect(posts).toHaveLength(2);
    setIdentityToken(null);
    personLeft();
  });
  expect(posts).toHaveLength(2);
  const [chat, cancel] = posts;
  const {replyId} = JSON.parse(String(chat.init.body));
  expect(replyId).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.parse(String(cancel.init.body)).cancelReplyId).toBe(replyId);
  expect(cancel.url).toBe('https://original.example/api/agent/chat');
  expect(cancel.init).toMatchObject({method: 'POST', keepalive: true,
    headers: {Authorization: 'Bearer original-token', 'X-OpenBook-Identity': original}});
  expect(cancel.init.signal).toBeUndefined();
});

it.each(['refused', 'setup', 'interrupted'])('keeps a failed reply distinct from Stop while closed (%s)', async mode => {
  const client = library();
  world.client = client;
  let reject!: (error: Error) => void;
  if (mode !== 'setup') vi.mocked(client.agentChat).mockImplementationOnce((_, emitEvent) => {
    if (mode === 'interrupted') emitEvent({type: 'token', text: 'Started'});
    return new Promise<void>((_, fail) => { reject = fail; });
  });
  const {show} = await start();
  ask('Tell me');
  await show(false);
  if (mode === 'setup') {
    emit({type: 'error', error: 'Skills unavailable'});
    await finish();
  } else {
    await act(async () => reject(new Error('Connection lost')));
  }
  expect(agentConversation(client).state).toMatchObject({busy: false, outcome: 'failed'});
  await show(true);
  expect(screen.getByText(mode === 'setup' ? /Skills unavailable/ : /Connection lost/)).toBeTruthy();
  expect(!!screen.queryByText(/Stopped. Changes/)).toBe(mode === 'interrupted');
});

it('can stop a reply after reopening, and a stopped reply says no more', async () => {
  const {reopen} = await start();
  ask('Tell me');
  await reopen();
  fireEvent.click(screen.getByRole('button', {name: 'Stop'}));
  expect(replies[0].options.signal!.aborted).toBe(true);
  expect(agentConversation(world.client as DataClient).state.outcome).toBe('stopped');
  ask('Something else');
  emit({type: 'token', text: 'Too late'}, replies[0]);
  await finish(replies[0]);
  expect(screen.queryByText('Too late')).toBeNull();
  expect(screen.getByRole('button', {name: 'Stop'})).toBeTruthy(); // the second reply still runs
});

it('leaves a request for approval waiting', async () => {
  const {show} = await start();
  ask('Edit it');
  await show(false);
  emit({type: 'permission_request', summary: 'Fix the title'});
  await finish();
  await show(true);
  expect(replies).toHaveLength(1);
  fireEvent.click(document.querySelector('[data-agent-permission-allow]')!);
  expect(replies[1].options.allowDirectEdits).toBe(true);
});

it('returns to where the thread was scrolled, or to the bottom', async () => {
  const size = (name: string, value: number) => vi.spyOn(HTMLElement.prototype, name as 'scrollHeight', 'get').mockReturnValue(value);
  const sizes = [size('scrollHeight', 1000), size('clientHeight', 200)];
  const {reopen} = await start();
  const thread = () => document.querySelector<HTMLElement>('.overflow-y-auto')!;
  await reopen();
  expect(thread().scrollTop).toBe(1000);
  thread().scrollTop = 300;
  fireEvent.scroll(thread());
  await reopen();
  expect(thread().scrollTop).toBe(300);
  sizes.forEach((spy) => spy.mockRestore());
});

it('follows a reply at the bottom, and stays put once scrolled up', async () => {
  const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000);
  const client = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200);
  await start();
  const scrollTo = vi.mocked(HTMLElement.prototype.scrollTo);
  const scroll = (top: number) => {
    const thread = document.querySelector<HTMLElement>('.overflow-y-auto')!;
    thread.scrollTop = top;
    fireEvent.scroll(thread);
    scrollTo.mockClear();
    emit({type: 'token', text: 'more '});
    return scrollTo.mock.calls.length > 0;
  };
  ask('Tell me');
  expect(scroll(800)).toBe(true);
  height.mockReturnValue(2000); // the reply grew, and the smooth scroll is on its way down
  expect(scroll(1100)).toBe(true);
  expect(scroll(1000)).toBe(false);
  expect(scroll(1200)).toBe(false); // down again, but not to the bottom
  expect(scroll(1800)).toBe(true);
  height.mockRestore();
  client.mockRestore();
});

it('keeps the chosen engine, and otherwise follows Settings', async () => {
  const {show, reopen} = await start();
  const settings = (model: string) => vi.mocked((world.client as DataClient).aiStatus)
    .mockResolvedValue({ready: true, config: {provider: 'claude', providers: {claude: {model}}}} as never);
  settings('from-settings');
  await reopen();
  fireEvent.click(document.querySelector('[data-agent-modelbar]')!);
  const model = () => document.querySelector<HTMLInputElement>('[data-agent-model]')!;
  expect(model().value).toBe('from-settings');
  fireEvent.change(model(), {target: {value: 'my-pick'}});
  settings('changed');
  await show(false);
  await show(true);
  ask('Hello');
  expect(replies[0].options.model).toBe('my-pick');
});

it('uses the local model from Settings, and offers no field for another', async () => {
  const {reopen} = await start();
  vi.mocked((world.client as DataClient).aiStatus)
    .mockResolvedValue({ready: true, config: {provider: 'mlx', providers: {mlx: {model: 'saved'}}}} as never);
  await reopen();
  const bar = document.querySelector('[data-agent-modelbar]')!;
  expect(bar.textContent).toContain('saved');
  fireEvent.click(bar);
  expect(document.querySelector('[data-agent-provider]')).toBeTruthy();
  expect(document.querySelector('[data-agent-model]')).toBeNull();
  ask('Hello');
  expect(replies[0].options).toMatchObject({provider: 'mlx', model: undefined});
});

it.each([
  ['http://127.0.0.1:11434', false, false], ['http://127.0.0.1:11434', true, true], ['https://ai.example', false, true],
])('with a model at %s, at the library\'s computer: %s, offers a field for another: %s', async (baseUrl, localOwner, offered) => {
  Object.assign(world.client as object, {getInstanceInfo: vi.fn(async () => ({localOwner, youRole: 'owner', you: {verifiedVia: localOwner ? 'local' : 'jws'}}))});
  const {reopen} = await start();
  vi.mocked((world.client as DataClient).aiStatus)
    .mockResolvedValue({ready: true, config: {provider: 'openai', providers: {openai: {baseUrl, model: 'saved'}}}} as never);
  await reopen();
  fireEvent.click(document.querySelector('[data-agent-modelbar]')!);
  const field = document.querySelector('[data-agent-model]');
  expect(!!field).toBe(offered);
  if (field) fireEvent.change(field, {target: {value: 'another'}});
  ask('Hello');
  // The saved one goes without a name.
  expect(replies[0].options).toMatchObject({provider: 'openai', model: offered ? 'another' : undefined});
});

it('drops another model once its address takes only the saved one', async () => {
  Object.assign(world.client as object, {getInstanceInfo: vi.fn(async () => ({localOwner: false, youRole: 'owner', you: {verifiedVia: 'jws'}}))});
  const {reopen} = await start();
  const settings = (baseUrl: string) => vi.mocked((world.client as DataClient).aiStatus)
    .mockResolvedValue({ready: true, config: {provider: 'openai', providers: {openai: {baseUrl, model: 'saved'}}}} as never);
  settings('https://ai.example');
  await reopen();
  fireEvent.click(document.querySelector('[data-agent-modelbar]')!);
  fireEvent.change(document.querySelector('[data-agent-model]')!, {target: {value: 'another'}});
  settings('http://ai.example');
  await reopen();
  expect(document.querySelector('[data-agent-modelbar]')!.textContent).toContain('saved');
  ask('Hello');
  expect(replies[0].options).toMatchObject({provider: 'openai', model: undefined});
});

it('shows the saved local model after it changed, also when something else was picked', async () => {
  const {reopen} = await start();
  const settings = (model: string) => vi.mocked((world.client as DataClient).aiStatus)
    .mockResolvedValue({ready: true, config: {provider: 'mlx', providers: {mlx: {model}}}} as never);
  settings('saved');
  await reopen();
  fireEvent.click(document.querySelector('[data-agent-modelbar]')!);
  fireEvent.click(screen.getByRole('button', {name: 'High'}));
  settings('changed');
  await reopen();
  const bar = document.querySelector('[data-agent-modelbar]')!.textContent;
  expect(bar).toContain('changed');
  expect(bar).toContain('High');
});

it('keeps what it knows of the engine when a later check fails', async () => {
  const status = vi.mocked((world.client as DataClient).aiStatus);
  const notReady = () => document.querySelector('[data-agent-not-ready]');
  const check = () => act(async () => { await agentConversation(world.client as DataClient).loadEngine(); });
  status.mockRejectedValue(new TypeError('Failed to fetch'));
  await start();
  expect(notReady()).toBeTruthy(); // never answered yet
  status.mockResolvedValue({ready: true, config: {provider: 'claude'}} as never);
  await check();
  expect(notReady()).toBeNull();
  status.mockRejectedValue(new TypeError('Failed to fetch'));
  await check();
  expect(notReady()).toBeNull();
  status.mockResolvedValue({ready: false, config: {provider: 'claude'}} as never);
  await check();
  expect(notReady()).toBeTruthy();
});

it('leaves the engine to the server until the settings have loaded', async () => {
  vi.mocked((world.client as DataClient).aiStatus).mockReturnValue(new Promise(() => {}));
  await start();
  ask('Hello');
  expect(replies[0].options.provider).toBeUndefined();
});

const cleared = (signal: AbortSignal | undefined) => {
  expect(signal!.aborted).toBe(true);
  expect(screen.queryByText('Private')).toBeNull();
  expect(box().value).toBe('');
};

it.each([
  ['signs out', () => { setIdentityToken(null); personLeft(); }],
  ['becomes someone else', () => setIdentityToken(jws('bea'))],
])('clears and stops when the person %s, open or closed', async (_, leave) => {
  for (const open of [true, false]) {
    cleanup();
    act(() => setIdentityToken(jws('ada')));
    const {show} = await start();
    ask('Private');
    type('Private draft');
    const reply = replies[replies.length - 1];
    await show(open);
    await act(async () => leave());
    emit({type: 'token', text: 'Private'}, reply);
    await show(true);
    cleared(reply.options.signal);
  }
});

it('keeps the conversation while a sign-in lapses and comes back', async () => {
  act(() => setIdentityToken(jws('ada')));
  await start();
  ask('Private');
  act(() => setIdentityToken(null));
  act(() => setIdentityToken(jws('ada')));
  expect(screen.getByText('Private')).toBeTruthy();
  expect(replies[0].options.signal!.aborted).toBe(false);
});

it.each([
  ['with an identity', () => setIdentityToken(jws('ada'))],
  ['without one', () => { world.accountId = 'one'; }],
])('signing in %s keeps the text, but nothing allowed or started before', async (_, signIn) => {
  let land: (result: unknown) => void = () => {};
  apply.mockImplementation(() => new Promise((resolve) => { land = resolve; }));
  const {show} = await start();
  await approveExternal();
  await finish();
  await approve('Fix the title');
  type('Draft');
  emit({type: 'apply', proposals: [edit('a', 'page-1'), edit('b', 'page-1')]} as never);
  const running = replies[replies.length - 1];
  await act(async () => signIn());
  await show(true);
  await act(async () => land({applied: 1, failed: []}));
  expect(running.options.signal!.aborted).toBe(true);
  expect(apply).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Fix the title')).toBeTruthy();
  expect(box().value).toBe('Draft');
  ask('And now?');
  expect(lastOptions()).toMatchObject({allowDirectEdits: false, allowExternalTools: false});
});

it('leaves a reply alone when the identity of an account already here arrives', async () => {
  world.accountId = 'one';
  world.subject = 'https://account.test#ada';
  await start();
  ask('Hello');
  act(() => setIdentityToken(jws('ada')));
  expect(lastOptions().signal!.aborted).toBe(false);
});

it.each([
  ['someone else’s', 'https://account.test#ada'],
  ['the first one we see for the account', null],
])('stops a reply and its edits when the identity that arrives is %s', async (_, subject) => {
  let land: (result: unknown) => void = () => {};
  apply.mockImplementation(() => new Promise((resolve) => { land = resolve; }));
  world.accountId = 'one';
  world.subject = subject;
  await start();
  await approve('Fix both');
  emit({type: 'apply', proposals: [edit('a', 'page-1'), edit('b', 'page-1')]} as never);
  act(() => setIdentityToken(jws('bea'))); // the account itself has not switched yet
  await act(async () => land({applied: 1, failed: []}));
  expect(lastOptions().signal!.aborted).toBe(true);
  expect(apply).toHaveBeenCalledTimes(1);
});

it('clears when an account without an identity signs out', async () => {
  world.accountId = 'one';
  const {show} = await start();
  ask('Private');
  world.accountId = null;
  await show(true);
  cleared(replies[0].options.signal);
});

it('clears and stops when the library changes, even on the way back', async () => {
  const first = world.client;
  const {show} = await start();
  ask('Private');
  world.client = library();
  await show(true);
  cleared(replies[0].options.signal);
  world.client = first;
  await show(true);
  cleared(replies[0].options.signal);
});

it('applies no further edits after Stop and keeps the first result', async () => {
  let land: (result: unknown) => void = () => {};
  apply.mockImplementation(() => new Promise((resolve) => { land = resolve; }));
  act(() => setIdentityToken(jws('ada')));
  await start();
  await approve('Edit both');
  emit({type: 'apply', proposals: [edit('a', 'page-1'), edit('b', 'page-1')]} as never);
  fireEvent.click(screen.getByRole('button', {name: 'Stop'}));
  await act(async () => land({applied: 1, failed: []}));
  expect(apply).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Applied 1 change.')).toBeTruthy();
  expect(screen.getByText(/Changes already made are kept/)).toBeTruthy();
});

it('applies no further edits once the person has gone', async () => {
  let land: (result: unknown) => void = () => {};
  apply.mockImplementation(() => new Promise((resolve) => { land = resolve; }));
  act(() => setIdentityToken(jws('ada')));
  await start();
  await approve('Edit both');
  emit({type: 'apply', proposals: [edit('a', 'page-1'), edit('b', 'page-1')]} as never);
  await act(async () => { setIdentityToken(null); personLeft(); });
  await act(async () => land({applied: 1, failed: []}));
  expect(apply).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[data-agent-applied]')).toBeNull();
});

it('approves the page the request was about, from any page', async () => {
  apply.mockResolvedValue({applied: 1, failed: []});
  const {show} = await start();
  await request('Fix the title');
  expect(document.querySelector('[data-agent-permission-page]')).toBeNull();
  world.page = 'page-2';
  await show(true);
  expect(plain(document.querySelector('[data-agent-permission-page]')!.textContent)).toBe('For “Page One”, not the page you have open.');
  expect(document.querySelector('[data-agent-permission]')!.textContent).toContain('asking to edit a page for you');
  allow();
  expect(says('✓ Direct edits allowed on “Page One” until you close the assistant.')).toBeTruthy();
  expect(lastOptions()).toMatchObject({pageId: 'page-1', allowDirectEdits: true, directEditPageId: 'page-1', answering: 'approval'});
  // Even if an older server lets the reply reach further, only that page changes.
  emit({type: 'apply', proposals: [edit('b', 'page-2'), edit('a', 'page-1')]} as never);
  await finish();
  expect(apply.mock.calls).toEqual([[[edit('a', 'page-1')], lastOptions().signal]]);
  expect(screen.getByText('Applied: 1. Could not be applied: 1.')).toBeTruthy();
  // The page that is open has no permission of its own.
  ask('Now this page');
  expect(lastOptions()).toMatchObject({pageId: 'page-2', allowDirectEdits: false});
});

it('keeps an interview answer on the page of the question', async () => {
  route.mockResolvedValue({applied: 1, suggested: [], failed: []});
  const {show} = await start();
  ask('Tidy up');
  emit({type: 'interview', steps: [{id: 'a', question: 'How?', freeText: true}]});
  await finish();
  world.page = 'page-2';
  await show(true);
  fireEvent.click(document.querySelector('[data-agent-interview-next]')!);
  expect(lastOptions()).toMatchObject({pageId: 'page-1', allowDirectEdits: false, answering: 'question'});
  const suggestion = (id: string, pageId: string) => ({id, pageId, kind: 'insert', target: {}, payload: {summary: `Edit ${pageId}`}});
  await act(async () => replies[1].emit({type: 'suggestions', suggestions: [suggestion('b', 'page-2'), suggestion('a', 'page-1')]} as never));
  expect(route.mock.calls.map(([, items]) => items[0].pageId)).toEqual(['page-1']);
  expect(screen.getByText('Edit page-2')).toBeTruthy(); // waits for review
});

it('keeps a waiting approval apart from messages sent since', async () => {
  const {show} = await start();
  await request('Fix the title');
  world.page = 'page-2';
  await show(true);
  ask('Yes, go ahead and delete the intro');
  expect(lastOptions()).toMatchObject({pageId: 'page-2', allowDirectEdits: false});
  expect(lastOptions().answering).toBeUndefined();
  emit({type: 'final', text: 'Done'});
  await finish();
  allow();
  expect(replies[2].messages.map((m) => m.content)).toEqual(['Fix the title', expect.stringContaining('Yes — you may')]);
  await finish();
  ask('Thanks');
  expect(replies[3].messages.map((m) => m.content)).toContain('Yes, go ahead and delete the intro');
});

it('allows nothing when an older server names no page', async () => {
  world.page = 'home';
  await start();
  ask('Edit it');
  emit({type: 'permission_request', summary: 'edit this page'});
  await finish();
  allow();
  expect(replies).toHaveLength(1);
  expect(document.querySelector('[data-agent-permission]')!.textContent).toMatch(/Nothing was changed\. Open the page you want changed, then ask again\.$/);
});

it('ends both permissions with New chat', async () => {
  await start();
  await approveExternal();
  await finish();
  await approve('Fix the title');
  await finish();
  ask('Before');
  expect(lastOptions()).toMatchObject({allowDirectEdits: true, allowExternalTools: true});
  fireEvent.click(screen.getByRole('button', {name: 'New conversation'}));
  ask('After');
  expect(lastOptions()).toMatchObject({allowDirectEdits: false, allowExternalTools: false});
});

it('says so when the page is gone, and takes the permission back', async () => {
  await start();
  await approveExternal();
  await finish();
  await approve('Fix the title');
  emit({type: 'error', code: 'page_unavailable', error: 'gone'});
  await finish();
  expect(screen.getByText(/The page this was about is gone/)).toBeTruthy();
  expect(apply).not.toHaveBeenCalled();
  // The red message says it all; external tools are still allowed, and still say so.
  const [tools, edits] = [...document.querySelectorAll('[data-agent-permission]')].map((card) => card.textContent);
  expect(tools).toContain('External tools allowed');
  expect(edits).toMatch(/This covers the page’s content only\.$/);
  ask('And now?');
  expect(lastOptions()).toMatchObject({allowDirectEdits: false, allowExternalTools: true});
  expect(lastOptions().answering).toBeUndefined();
  expect(replies[replies.length - 1].messages.slice(-2).map((m) => m.content)).toEqual(['Fix the title', 'And now?']);
});

it('ends the permission when the panel closes, except for a reply already running', async () => {
  apply.mockResolvedValue({applied: 1, failed: []});
  const {show, reopen} = await start();
  await approve('Fix the title');
  await finish();
  ask('More');
  expect(lastOptions()).toMatchObject({allowDirectEdits: true, directEditPageId: 'page-1'});
  await show(false);
  await act(async () => replies[2].emit({type: 'apply', proposals: [edit('a', 'page-1')]} as never));
  expect(apply).toHaveBeenCalledTimes(1);
  await finish();
  await reopen();
  ask('Again');
  expect(lastOptions()).toMatchObject({allowDirectEdits: false, allowExternalTools: false});
});

const CHANGES: AgentChange[] = [
  {op: 'move_page', page: 'Alpha plan', parent: {name: 'Archive'}},
  {op: 'trash_rows', pageId: 'db', database: 'Tasks', rows: [{name: 'One', inside: 1}, {name: null, inside: 0}, {name: 'Three', inside: 2}]},
];
const requestChanges = async (message: string) => {
  ask(message);
  emit({type: 'change_request', id: 'request-1', changes: CHANGES});
  await finish();
};
const deny = () => fireEvent.click(screen.getByRole('button', {name: 'Don’t allow'}));

it('shows the exact changes and allows only those, from any page and after closing', async () => {
  const {show, reopen} = await start();
  await requestChanges('Tidy up');
  expect(lastOptions().asksFirst).toBe(true);
  await reopen();
  world.page = 'page-2';
  await show(true);
  expect([...document.querySelectorAll('[data-agent-change]')].map((line) => plain(line.textContent))).toEqual([
    'Move 3 rows in “Tasks” to the trash, with their 3 subpagesOne · 1 subpageUntitledThree · 2 subpages', 'Move “Alpha plan” into “Archive”',
  ]);
  expect(screen.getByText('Make these 2 changes?')).toBeTruthy();
  allow();
  expect(lastOptions()).toMatchObject({pageId: 'page-1', approvalId: 'request-1', denied: false, allowDirectEdits: false});
  emit({type: 'changed', applied: 2, failed: 0});
  emit({type: 'final', text: 'All done'});
  await finish();
  expect(document.querySelectorAll('[data-agent-item="user"]')).toHaveLength(1); // the card says the rest
  expect(screen.getByText('Applied 2 changes.')).toBeTruthy();
  ask('Thanks');
  expect(lastOptions().approvalId).toBeUndefined();
});

it.each([['changes', requestChanges], ['direct edits', request]])('leaves everything for review after saying no to %s', async (_, asking) => {
  await start();
  await asking('Tidy up');
  deny();
  expect(lastOptions()).toMatchObject({denied: true, allowDirectEdits: false});
  const suggestion = {id: 's', pageId: 'page-1', kind: 'insert', target: {}, payload: {summary: 'Edit the title'}};
  await act(async () => replies[1].emit({type: 'suggestions', suggestions: [suggestion]} as never));
  expect(route).not.toHaveBeenCalled(); // even where the page applies edits directly
  expect(screen.getByText('Edit the title')).toBeTruthy();
  await finish();
  ask('Go on');
  expect(lastOptions().denied).toBe(false);
});

it('says so when what it asked about has changed, and forgets the answer', async () => {
  await start();
  await requestChanges('Tidy up');
  allow();
  emit({type: 'error', code: 'approval_unavailable', error: 'changed'});
  await finish();
  expect(screen.getByText(/is different now\. Nothing was changed\./)).toBeTruthy();
  expect(document.querySelector('[data-agent-permission]')!.textContent).not.toContain('Allowed');
  ask('And now?');
  expect(lastOptions().approvalId).toBeUndefined();
  expect(replies[replies.length - 1].messages.map((m) => m.content)).toEqual(['Tidy up', 'And now?']);
});

it('ends a request for changes when someone signs in', async () => {
  await start();
  await requestChanges('Tidy up');
  await act(async () => setIdentityToken(jws('ada')));
  expect(says('Move “Alpha plan” into “Archive”')).toBeTruthy();
  expect(document.querySelector('[data-agent-permission-allow]')).toBeNull();
});

it('folds a long list of rows, but never the totals', async () => {
  await start();
  ask('Tidy up');
  emit({type: 'change_request', id: 'r', changes: [
    {op: 'trash_rows', pageId: 'db', database: 'Tasks', rows: Array.from({length: 16}, (_, i) => ({name: `Row ${i + 1}`, inside: i === 15 ? 1 : 0, ...(i === 14 ? {was: 'Budget'} : {})}))},
  ]});
  await finish();
  expect(screen.getByText('Make this change?')).toBeTruthy();
  expect(plain(document.querySelector('[data-agent-change]')!.textContent)).toMatch(/^Move 16 rows in “Tasks” to the trash, with 1 subpage/);
  expect(document.body.textContent).not.toContain('Row 5');
  expect(says('Row 15 (was “Budget”)')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: 'and 12 more'}));
  expect(says('Row 16 · 1 subpage')).toBeTruthy();
});

it('never folds a row under a new name', async () => {
  await start();
  ask('Tidy up');
  emit({type: 'change_request', id: 'r', changes: [{
    op: 'trash_rows', pageId: 'db', database: 'Empty', databaseWas: 'Clients',
    rows: Array.from({length: 12}, (_, i) => ({name: i === 0 ? '\u2800' : `Draft ${i}`, inside: 0, ...(i > 4 ? {was: `Contract ${i}`} : {})})),
  }]});
  await finish();
  const text = plain(document.querySelector('[data-agent-change]')!.textContent);
  for (let i = 5; i < 12; i += 1) expect(text).toContain(`Draft ${i} (was “Contract ${i}”)`);
  expect(text).toContain('The database was called “Clients” before');
  expect(text).not.toContain('Untitled');
  fireEvent.click(screen.getByRole('button', {name: 'and 5 more'}));
  expect(says('Untitled')).toBeTruthy();
});

it('shortens a long name that exists, but shows a proposed one in full', async () => {
  const long = (start: string) => `${start} ${'x'.repeat(200)} last`;
  await start();
  ask('Tidy up');
  emit({type: 'change_request', id: 'r', changes: [
    {op: 'rename_column', database: 'Tasks', from: long('Old'), to: long('New')},
    {op: 'create_page', name: long('Page'), content: ''},
    {op: 'column_options', database: 'Tasks', column: 'Kind', options: [long('Option')], removed: []},
  ]});
  await finish();
  const text = plain(document.querySelector('[data-agent-permission]')!.textContent);
  for (const name of ['New', 'Page', 'Option']) expect(text).toContain(long(name));
  expect(text).not.toContain(long('Old'));
});

it('says that the changes were made when a lost Allow is followed by a no', async () => {
  await start();
  await requestChanges('Tidy up');
  deny();
  emit({type: 'error', code: 'approval_used', error: 'made'});
  await finish();
  expect(screen.getByText(/already allowed these changes, so they were made/)).toBeTruthy();
  expect(document.querySelector('[data-agent-permission]')!.textContent).not.toContain('Not allowed');
});

it('answers below the card when messages came after it', async () => {
  await start();
  await requestChanges('Tidy up');
  ask('Meanwhile');
  emit({type: 'final', text: 'Another answer'});
  await finish();
  allow();
  emit({type: 'final', text: 'Tidied'});
  await finish();
  expect(screen.getByText('Another answer')).toBeTruthy();
  expect(screen.getByText('Tidied')).toBeTruthy();
});

it('can be allowed again when the answer never got through', async () => {
  await start();
  await requestChanges('Tidy up');
  vi.mocked((world.client as DataClient).agentChat).mockRejectedValueOnce(new Error('offline'));
  await act(async () => allow());
  expect(document.querySelector('[data-agent-permission]')!.textContent).not.toContain('Allowed');
  allow();
  expect(lastOptions().approvalId).toBe('request-1');
  expect(replies[1].messages).toHaveLength(2); // the lost answer isn't sent twice
  // Nor when the server fails before it gets to the answer.
  emit({type: 'error', error: 'The assistant could not reply.'});
  await finish();
  allow();
  expect(replies[2].messages).toHaveLength(2);
  // Nor after Stop, until something was done.
  fireEvent.click(screen.getByRole('button', {name: 'Stop'}));
  allow();
  expect(replies[3].messages).toHaveLength(2);
  // Once the server has answered, it is settled.
  emit({type: 'changed', applied: 2, failed: 0});
  fireEvent.click(screen.getByRole('button', {name: 'Stop'}));
  expect(document.querySelector('[data-agent-permission-allow]')).toBeNull();
});

it('shows earlier names, how many rows lose an option, and long text only on request', async () => {
  await start();
  ask('Tidy up');
  emit({type: 'change_request', id: 'r', changes: [
    {op: 'trash_rows', pageId: 'db', database: 'Tasks', rows: [{name: 'Empty\u202Edraft', was: 'Budget 2026', inside: 0}]},
    {op: 'column_options', database: 'Tasks', column: 'State', options: ['Todo'], removed: [{name: 'Done', rows: 3}, {name: 'Later', rows: 0}]},
    {op: 'create_page', name: 'Notes', content: 'One.\nTwo.\nThree.\nFour.\nFive\nSix\nthe end'},
    {op: 'column_options', database: 'Tasks', column: 'Kind', options: [], removed: [{name: 'Old', rows: 0}, {name: 'A', rows: 0, unseen: true}, {name: 'B', rows: 1, unseen: true}, {name: 'C', rows: 2, unseen: true}]},
    {op: 'create_page', name: 'Long', content: `${'long '.repeat(100)}end`},
  ]});
  await finish();
  const lines = [...document.querySelectorAll('[data-agent-change]')].map((line) => plain(line.textContent));
  expect(lines[0]).toBe('Move the row “Empty�draft” (was “Budget 2026”) in “Tasks” to the trash');
  expect(lines[1]).toContain('Removed: Done (in 3 rows), Later (not used)');
  expect(lines[2]).toMatch(/Four…Show all$/);
  expect(lines[4]).toMatch(/long…Show all$/);
  expect(lines[3]).toContain('Removed: Old (not used), A (in rows you can’t see), B (in 1 row, and in rows you can’t see), C (in 2 rows, and in rows you can’t see)');
  // Red marks: the trashed row, and the options that rows still use.
  expect([...document.querySelectorAll('[data-agent-change]')].map((line) => Boolean(line.querySelector('svg')))).toEqual([true, true, false, true, false]);
  fireEvent.click(screen.getAllByRole('button', {name: 'Show all'})[0]);
  expect(document.querySelectorAll('[data-agent-change]')[2].textContent).toContain('the end');
});

it('sends what is selected on the page it asks about, and nothing from another page', async () => {
  const pages = document.body.appendChild(document.createElement('div'));
  pages.innerHTML = '<p data-document-page="page-1">Here</p><p data-document-page="page-2">Elsewhere</p>';
  const select = (n: number) => { window.getSelection()!.selectAllChildren(pages.children[n]); document.dispatchEvent(new Event('selectionchange')); };
  await start();
  select(0);
  ask('What is this?');
  expect(lastOptions()).toMatchObject({pageId: 'page-1', selection: 'Here'});
  await finish();
  select(1);
  ask('And this?');
  expect(lastOptions().selection).toBeUndefined();
  await finish();
  pages.remove();
});
