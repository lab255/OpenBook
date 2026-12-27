import {useRef, useSyncExternalStore, type RefObject} from 'react';
import {useData} from '@/data';
import type {TKey} from '@/i18n';
import {agentConversation, type AgentActivity} from '@/lib/agentConversation';
import {AGENT_PANE_ID} from '@/lib/homePage';
import {useNavigation, useTranslation} from '@/providers';

export interface Assistant {
  /** The assistant is what the side pane shows. */
  open: boolean;
  /** What the assistant is doing unseen. Always idle while it is open, as the panel shows it. */
  activity: AgentActivity;
  /** What the button does, or what the assistant is doing. */
  label: string;
  toggle: () => void;
  button: RefObject<HTMLButtonElement | null>;
  /** The header has no room for the button, so the page menu stands in for it. */
  isFolded: () => boolean;
}

const LABELS: Record<AgentActivity, TKey> = {
  idle: 'command.askAssistant',
  running: 'agent.stateRunning',
  finished: 'agent.stateFinished',
  approval: 'agent.stateApproval',
};

/** The assistant as the page header shows it, or null when this person has none. The
 *  snapshots are plain values, so a reply being written doesn't render the header. */
export function useAssistant(): Assistant | null {
  const chat = agentConversation(useData());
  const {t} = useTranslation();
  const {panes, splitOpen, openInSplit, closeSplit} = useNavigation();
  const available = useSyncExternalStore(chat.subscribe, chat.isAvailable, () => false);
  const current = useSyncExternalStore(chat.subscribe, chat.getActivity, () => 'idle' as const);
  const button = useRef<HTMLButtonElement>(null);
  if (!available) return null;
  const open = splitOpen && panes[1]?.pageId === AGENT_PANE_ID;
  const activity = open ? 'idle' : current;
  return {
    open,
    activity,
    label: t(open ? 'agent.close' : LABELS[activity]),
    toggle: () => (open ? closeSplit() : openInSplit(AGENT_PANE_ID)),
    button,
    isFolded: () => !!button.current && getComputedStyle(button.current).display === 'none',
  };
}
