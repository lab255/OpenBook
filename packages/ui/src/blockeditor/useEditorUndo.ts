import {useEffect, useRef, type RefObject} from 'react';
import {shortcutKey} from '@/lib/shortcuts';

const PANE = 'main, [data-split-pane]';
/** These have an undo of their own. */
const TYPING = 'textarea, [contenteditable="true"], input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="button"])';
const LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/** The pane used last, whether or not it has an editor, or one that is ready yet. */
let latest: Element | null = null;

/**
 * Undo and redo for the whole page. A text block answers the keys itself, but only while it
 * holds the caret. Selecting a block, ticking a to-do, closing the command palette or clicking
 * beside the page all take the caret away, and undo must still work then.
 *
 * With two pages side by side, the keys only ever reach the editor in the pane in use. A pane
 * that is still loading, or that shows history or links, has none, and then nothing happens:
 * a change elsewhere, perhaps on a page the pane covers, could go unseen.
 */
export function useEditorUndo(rootRef: RefObject<HTMLElement | null>, undo: {undo(): unknown; redo(): unknown}, readOnly: boolean): void {
  const state = useRef({undo, readOnly});
  state.current = {undo, readOnly};
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const pane = root.closest<HTMLElement>(PANE) ?? root;
    // One for each editor: a shared one would go for all of them when the first closes.
    const use = (e: Event): void => {
      latest = (e.target instanceof Element ? e.target.closest(PANE) : null) ?? latest;
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      const target = e.target instanceof Element ? e.target : null;
      if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.altKey || shortcutKey(e) !== 'z') return;
      if (target?.closest(TYPING)) return;
      const layer = target?.closest(LAYER);
      if (layer && !layer.contains(root)) return;
      const used = target?.closest(PANE) ?? (latest?.isConnected ? latest : pane);
      if (used !== pane || state.current.readOnly) return;
      e.preventDefault();
      if (e.shiftKey) state.current.undo.redo();
      else state.current.undo.undo();
    };
    document.addEventListener('focusin', use);
    document.addEventListener('pointerdown', use, true);
    // On the window, so that whatever is closer to the key has already answered it.
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('focusin', use);
      document.removeEventListener('pointerdown', use, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [rootRef]);
}
