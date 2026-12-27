import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import type {AgentChatEvent, AgentChatOptions, DataClient} from '@book.dev/sdk';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

interface Reply {
  messages: Array<{role: string; content: string}>;
  emit: (event: AgentChatEvent) => void;
  finish: () => void;
  options: AgentChatOptions;
}

const world = vi.hoisted(() => ({client: null as unknown, accountId: null as string | null}));

vi.mock('@/data', () => ({useData: () => world.client}));
vi.mock('@/providers', async () => {
  const {t} = await import('@/i18n');
  return {
    useHud: () => ({setHud: vi.fn()}),
    useNavigation: () => ({closeSplit: vi.fn(), openInSplit: vi.fn(), primaryPageId: 'page-1'}),
    useOptionalAccount: () => ({activeAccountId: world.accountId}),
    useTranslation: () => ({t}),
  };
});
const apply = vi.hoisted(() => vi.fn());
vi.mock('@/lib/aiBridge', () => ({aiBridge: {applyProposals: apply}, routeAiSuggestions: vi.fn()}));

import {setIdentityToken} from '@book.dev/sdk';
import {personLeft} from '@/lib/person';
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
const jws = (sub: string) => ['{"alg":"none"}', JSON.stringify({iss: 'https://account.test', sub, exp: 4e9}), 'x']
  .map((part) => btoa(part).replace(/=+$/, '')).join('.');

beforeEach(() => {
  replies = [];
  world.client = library();
  world.accountId = null;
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

it('can stop a reply after reopening, and a stopped reply says no more', async () => {
  const {reopen} = await start();
  ask('Tell me');
  await reopen();
  fireEvent.click(screen.getByRole('button', {name: 'Stop'}));
  expect(replies[0].options.signal!.aborted).toBe(true);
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

it('applies no further edits once the person has gone', async () => {
  let land: (result: unknown) => void = () => {};
  apply.mockImplementation(() => new Promise((resolve) => { land = resolve; }));
  act(() => setIdentityToken(jws('ada')));
  await start();
  ask('Edit both');
  emit({type: 'apply', proposals: [{id: 'a'}, {id: 'b'}]} as never);
  await act(async () => { setIdentityToken(null); personLeft(); });
  await act(async () => land({applied: 1, failed: []}));
  expect(apply).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[data-agent-applied]')).toBeNull();
});
