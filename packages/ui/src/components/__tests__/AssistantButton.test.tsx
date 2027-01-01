import {useEffect, useState} from 'react';
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import type {AgentChatEvent, AiProvider, DataClient} from '@book.dev/sdk';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {AGENT_PANE_ID} from '@/lib/homePage';

const world = vi.hoisted(() => ({client: null as unknown, split: null as string | null, setSplit: (() => {}) as (id: string | null) => void}));

vi.mock('@/data', () => ({useData: () => world.client}));
vi.mock('@/providers', async () => {
  const {t} = await import('@/i18n');
  return {
    useNavigation: () => ({
      activeTabId: 'tab', currentPageId: 'page', splitOpen: !!world.split,
      panes: [{pageId: 'page'}, ...(world.split ? [{pageId: world.split}] : [])],
      openInSplit: (id: string) => world.setSplit(id), closeSplit: () => world.setSplit(null),
    }),
    useOptionalAccount: () => null,
    useTranslation: () => ({t}),
  };
});
vi.mock('@/components/PageContextMenu', () => ({
  PageMenu: ({assistant}: {assistant?: {action: string; state: string}}) => <p>{assistant ? `row: ${assistant.action}, ${assistant.state}` : 'no row'}</p>,
}));

import {agentConversation} from '@/lib/agentConversation';
import {AgentConversationHost} from '../AgentConversationHost';
import NavContextMenu from '../NavContextMenu';
import {useAssistant} from '../useAssistant';
import WindowActionsCluster from '../WindowActionsCluster';

let emit: (event: AgentChatEvent) => void;
let finish: () => void;
let fail: (error: Error) => void;
let renders: number;
const library = (provider: AiProvider | 'missing' | null) => ({
  aiStatus: async () => {
    if (!provider) throw new Error('403');
    return {ready: true, ...(provider !== 'missing' && {config: {provider}})};
  },
  agentChat: (_: unknown, onEvent: typeof emit) => new Promise<void>((resolve, reject) => { emit = onEvent; finish = resolve; fail = reject; }),
}) as unknown as DataClient;

/** Stands in for the panel, which marks the conversation as looked at. */
function Panel() {
  useEffect(() => agentConversation(world.client as DataClient).opened(), []);
  return null;
}
function Header() {
  renders += 1;
  const assistant = useAssistant();
  return <nav><WindowActionsCluster assistant={assistant} /><NavContextMenu pageId="page" assistant={assistant} /></nav>;
}
function App() {
  const [split, setSplit] = useState<string | null>(null);
  Object.assign(world, {split, setSplit});
  return <><AgentConversationHost /><Header />{split === AGENT_PANE_ID && <Panel />}</>;
}
const start = async (provider: AiProvider | 'missing' | null = 'mock') => {
  world.client = library(provider);
  render(<App />);
  await act(async () => { await agentConversation(world.client as DataClient).loadEngine(); });
};
const ask = () => act(() => agentConversation(world.client as DataClient).send('Hello', {}));
const end = () => act(async () => finish());
const button = () => document.querySelector<HTMLButtonElement>('[data-assistant-button]')!;
const dot = () => button().querySelector('[data-assistant-dot]')?.getAttribute('data-assistant-dot') ?? null;
const announced = () => document.querySelector('[data-agent-announcement]')!.textContent;

beforeEach(() => { renders = 0; world.split = null; });
afterEach(cleanup);

it('shows a reply running, then finished, until the panel is opened', async () => {
  await start();
  expect([button().getAttribute('aria-label'), dot()]).toEqual(['Ask the assistant', null]);
  ask();
  expect([button().getAttribute('aria-label'), dot()]).toEqual(['Assistant is working', 'running']);
  const before = renders;
  act(() => { for (const text of ['One ', 'word ', 'more']) emit({type: 'token', text}); });
  expect(renders).toBe(before);
  await end();
  expect([button().title, dot()]).toEqual(['Assistant has replied', 'finished']);

  fireEvent.click(button());
  expect([button().getAttribute('aria-label'), dot()]).toEqual(['Close assistant', null]);
  // It closes the split too, so the split button makes way.
  expect(screen.queryByRole('button', {name: 'Close split view'})).toBeNull();
  fireEvent.click(button());
  expect([button().getAttribute('aria-label'), dot()]).toEqual(['Ask the assistant', null]);
});

it('says nothing of a reply that ends in view', async () => {
  await start();
  fireEvent.click(button());
  ask();
  await end();
  fireEvent.click(button());
  expect(dot()).toBeNull();
});

it.each([
  ['breaks off', () => fail(new Error('offline')), 'finished'],
  ['reports an error', () => { emit({type: 'error', error: 'overloaded'}); finish(); }, 'finished'],
  ['is stopped', () => agentConversation(world.client as DataClient).stop(), null],
])('with the panel closed, a reply that %s leaves the right dot', async (_, finishBy, left) => {
  await start();
  fireEvent.click(button());
  ask();
  fireEvent.click(button());
  expect(dot()).toBe('running');
  await act(async () => finishBy());
  expect(dot()).toBe(left);
  fireEvent.click(button());
  fireEvent.click(button());
  expect(dot()).toBeNull();
});

it('puts an approval first, and keeps it until it is answered', async () => {
  await start();
  ask();
  act(() => emit({type: 'permission_request', summary: 'edit', pageId: 'page'}));
  expect([button().getAttribute('aria-label'), dot()]).toEqual(['Assistant needs your approval', 'approval']);
  expect(announced()).toBe('Assistant needs your approval');
  await end();
  fireEvent.click(button());
  fireEvent.click(button());
  expect(dot()).toBe('approval');
  act(() => agentConversation(world.client as DataClient).resolvePermission(1, false));
  expect([dot(), announced()]).toEqual(['running', '']);
});

it.each([['off', 'off' as const], ['refused to this person', null], ['missing from the answer', 'missing' as const]])('is not there when the assistant is %s', async (_, provider) => {
  await start(provider);
  expect(button()).toBeNull();
  expect(screen.getByRole('button', {name: 'Split view'})).toBeTruthy();
});

it('returns focus on close, but not when another pane takes its place', async () => {
  await start();
  fireEvent.click(button());
  act(() => world.setSplit('other-page'));
  expect(document.activeElement).toBe(document.body);
  fireEvent.click(button());
  act(() => world.setSplit(null));
  expect(document.activeElement).toBe(button());
});

it('moves to the page menu when the header has no room for it', async () => {
  await start();
  ask();
  button().style.display = 'none';
  const menu = document.querySelector<HTMLButtonElement>('[data-page-menu]')!;
  expect(menu.textContent).toBe('Menu – Assistant is working');
  expect(menu.querySelector('[data-assistant-dot="running"]')).toBeTruthy();
  fireEvent.keyDown(menu, {key: 'Enter'});
  expect(screen.getByText('row: Ask the assistant, Working')).toBeTruthy();
});

it('isn’t there on a computer that connects directly, whatever the library has', async () => {
  const info = {claimed: true, ownerSubject: 'i#o', guestAccess: 'read', youRole: null, device: {everyPage: true, member: true}, you: {kind: 'user', verifiedVia: 'device', subject: 'i#o'}};
  world.client = {...library('mock'), getInstanceInfo: async () => info};
  render(<App />);
  await act(async () => { await agentConversation(world.client as DataClient).loadEngine(); });
  expect(agentConversation(world.client as DataClient).isAvailable()).toBe(true);
  expect(button()).toBeNull();
});
