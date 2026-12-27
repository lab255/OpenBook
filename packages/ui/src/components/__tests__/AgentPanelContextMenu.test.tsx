import {afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';

const {agentChat, aiStatus, closeSplit, copyText} = vi.hoisted(() => ({
  agentChat: vi.fn<(messages: unknown, onEvent: (event: unknown) => void) => Promise<void>>(async () => undefined),
  aiStatus: vi.fn(async () => ({ready: true, config: {provider: 'mock' as const}})),
  closeSplit: vi.fn(),
  copyText: vi.fn(async () => true),
}));

const client = {agentChat, aiStatus};

vi.mock('@/data', () => ({useData: () => client}));
vi.mock('@/lib/pageActions', () => ({copyText}));
vi.mock('@/providers', async () => {
  const {t} = await import('@/i18n');
  return {
    useHud: () => ({setHud: vi.fn()}),
    useNavigation: () => ({
      closeSplit,
      openInSplit: vi.fn(),
      primaryPageId: 'page-1',
    }),
    useTranslation: () => ({t}),
  };
});

import type {DataClient} from '@book.dev/sdk';
import {agentConversation} from '@/lib/agentConversation';
import {AgentPanel} from '../AgentPanel';

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {configurable: true, value: vi.fn()});
});

afterEach(() => {
  cleanup();
  agentConversation(client as unknown as DataClient).clear(); // it outlives the panel
  vi.clearAllMocks();
});

describe('AgentPanel message context menu', () => {
  it('renders Copy message and copies the selected message through the shared helper', () => {
    render(<AgentPanel />);

    fireEvent.change(screen.getByRole('textbox', {name: 'Ask anything…'}), {
      target: {value: 'Copy this message'},
    });
    fireEvent.click(screen.getByRole('button', {name: 'Send'}));

    fireEvent.contextMenu(screen.getByText('Copy this message').closest('[data-agent-item="user"]')!);

    expect(screen.queryByRole('menuitem', {name: 'Retry'})).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', {name: 'Copy message'}));
    expect(copyText).toHaveBeenCalledWith('Copy this message');
  });
});

const messageBox = () => screen.getByRole('textbox', {name: 'Ask anything…'});
const interview = async () => {
  const steps = [{id: 'a', question: 'Which one?', options: [{value: 'x', label: 'First'}], freeText: true}];
  agentChat.mockImplementationOnce(async (_messages, onEvent) => onEvent({type: 'interview', steps}));
  render(<AgentPanel />);
  fireEvent.change(messageBox(), {target: {value: 'Help'}});
  fireEvent.click(screen.getByRole('button', {name: 'Send'}));
  return screen.findByRole('button', {name: 'First'});
};

it.each([
  ['during composition', {isComposing: true}],
  ['just after it, as WebKit sends it', {isComposing: false, keyCode: 229}],
])('leaves Enter and Escape to the input method %s', async (_, how) => {
  await interview();
  agentChat.mockClear();
  fireEvent.change(messageBox(), {target: {value: 'にほん'}});
  for (const field of [messageBox(), screen.getByRole('textbox', {name: 'Which one?'})]) {
    for (const key of ['Enter', 'Escape']) expect(fireEvent.keyDown(field, {key, ...how})).toBe(true); // not prevented
  }
  expect(agentChat).not.toHaveBeenCalled();
  expect(closeSplit).not.toHaveBeenCalled();
  expect(messageBox()).toHaveProperty('value', 'にほん');
});

it.each(['Ask anything…', 'Which one?'])('closes on Escape in “%s”, and keeps the draft and the answers', async (name) => {
  fireEvent.click(await interview());
  fireEvent.change(screen.getByRole('textbox', {name: 'Which one?'}), {target: {value: 'Neither'}});
  fireEvent.change(messageBox(), {target: {value: 'Not sent yet'}});
  expect(document.querySelector('[data-unsent]')).toBeNull(); // or a narrow pane would stay open
  fireEvent.keyDown(screen.getByRole('textbox', {name}), {key: 'Escape'});
  expect(closeSplit).toHaveBeenCalledTimes(1);

  cleanup();
  render(<AgentPanel />);
  expect(messageBox()).toHaveProperty('value', 'Not sent yet');
  expect(screen.getByRole('textbox', {name: 'Which one?'})).toHaveProperty('value', 'Neither');
  expect(screen.getByRole('button', {name: 'First'}).className).toContain('border-primary');
});
