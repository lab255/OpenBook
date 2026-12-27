import {useEffect, useRef} from 'react';
import {Bot} from 'lucide-react';
import {IconButton} from '@/components/ui/icon-button';
import type {Assistant} from '@/components/useAssistant';
import type {AgentActivity} from '@/lib/agentConversation';
import {cn} from '@/lib/utils';
import {useNavigation} from '@/providers';
import {ASSISTANT_DOT, ASSISTANT_FOLDS, HEADER_FOLDS_ON_TOUCH} from '@/screens/page-app-classes';

/** Says in colour what the button's name says in words. */
export function AssistantDot({activity, inRow, className}: {activity: AgentActivity; inRow?: boolean; className?: string}) {
  if (activity === 'idle') return null;
  return <span aria-hidden data-assistant-dot={activity} className={cn(inRow ? ASSISTANT_DOT.row : ASSISTANT_DOT.corner, ASSISTANT_DOT[activity], className)} />;
}

/** Opens and closes the assistant from the page header. */
export function AssistantButton({assistant}: {assistant: Assistant}) {
  const {activeTabId, splitOpen} = useNavigation();
  const {open, activity, label, toggle, button, isFolded} = assistant;

  // Closing the panel takes focus with it. It comes back here, or to the page menu when the
  // button is folded into it. Not when another tab or pane took the panel's place.
  const openIn = useRef<string | null>(null);
  useEffect(() => {
    const before = openIn.current;
    openIn.current = open ? activeTabId : null;
    if (open || splitOpen || before !== activeTabId || document.activeElement !== document.body) return;
    const target = isFolded() ? button.current?.closest('nav')?.querySelector<HTMLElement>('[data-page-menu]') : button.current;
    target?.focus({preventScroll: true});
  }, [open, splitOpen, activeTabId]);

  return (
    <IconButton
      ref={button}
      data-assistant-button
      onClick={toggle}
      aria-label={label}
      title={label}
      className={cn('relative', open ? cn('bg-accent text-foreground', HEADER_FOLDS_ON_TOUCH) : ASSISTANT_FOLDS)}
    >
      <Bot className="h-4 w-4" />
      <AssistantDot activity={activity} />
    </IconButton>
  );
}
