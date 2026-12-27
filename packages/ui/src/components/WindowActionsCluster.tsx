import {Columns2, PanelRightClose} from 'lucide-react';
import {AssistantButton} from '@/components/AssistantButton';
import type {Assistant} from '@/components/useAssistant';
import {useNavigation, useTranslation} from '@/providers';
import {cn} from '@/lib/utils';
import {suppressContextMenu} from '@/lib/suppressContextMenu';

/**
 * Window-level actions in the nav bar: the assistant, and the in-window split view. While
 * the assistant is open its button closes the split, so that one takes the other's place and
 * the title of a page beside a split keeps its room. (New
 * tabs are native — a real browser tab on the web, a macOS window-tab on the
 * desktop, opened from the titlebar's "+".)
 */
export default function WindowActionsCluster({assistant}: {assistant?: Assistant | null}) {
  const {splitOpen, openInSplit, closeSplit, currentPageId} = useNavigation();

  const {t} = useTranslation();
  const label = t(splitOpen ? 'command.closeSplit' : 'command.splitView');
  const buttonClass =
    'ob-compact flex h-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:pointer-events-none disabled:text-muted-foreground/35';

  return (
    <div className="flex items-center gap-0.5" onContextMenu={suppressContextMenu}>
      {assistant && <AssistantButton assistant={assistant} />}
      {!assistant?.open && <button
        type="button"
        onClick={() => (splitOpen ? closeSplit() : currentPageId && openInSplit(currentPageId))}
        disabled={!splitOpen && !currentPageId}
        aria-label={label}
        title={label}
        className={cn(buttonClass, 'w-7', splitOpen && 'bg-accent text-foreground')}
      >
        {splitOpen ? <PanelRightClose className="h-4 w-4" /> : <Columns2 className="h-4 w-4" />}
      </button>}
    </div>
  );
}
