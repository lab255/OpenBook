import React from 'react';
import {useHud, useNavigation, useTranslation} from '@/providers';
import {showToast} from '@/components/ui/toast';
import {useAllAppCommands} from '@/components/useAppCommands';
import {useRights} from '@/lib/rights';
import {matchShortcut, SHORTCUTS} from '@/lib/shortcuts';

/**
 * Binds the app's global keyboard shortcuts. Every combo uses a modifier (⌘/Ctrl)
 * so it fires even while the editor or a text field has focus without stealing
 * ordinary typing. The shortcuts come from the same {@link useAllAppCommands}
 * registry the command palette renders, so a key and its menu entry never drift.
 *
 * What somebody can't do isn't in their menus, but they can still press its key: then one line
 * says that they can't. Until that is known the key does nothing.
 *
 * Renders nothing — it's a behavior, mounted once in the layout.
 */
export default function GlobalShortcuts() {
  const {setHud} = useHud();
  const {t} = useTranslation();
  const {can, settled} = useRights(useNavigation().currentPageId);
  const commands = useAllAppCommands();
  // Read the latest commands inside the listener without re-binding it each render
  // (commands change as nav/theme state changes, e.g. Back enabling).
  const latest = {commands, can, settled, t};
  const latestRef = React.useRef(latest);
  latestRef.current = latest;

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // ⌘K toggles the command palette (palette visibility isn't a registry
      // command, so it's owned here).
      if (matchShortcut(e, SHORTCUTS.commandPalette)) {
        e.preventDefault();
        setHud((draft) => {
          draft.commandPalette.open = !draft.commandPalette.open;
          return draft;
        });
        return;
      }
      // ⌘⇧F is a dedicated "search your library" affordance that lands on the
      // same unified palette (pages + rows + note snippets). It opens rather
      // than toggles, so the search key never dismisses an open palette.
      if (matchShortcut(e, SHORTCUTS.openSearch)) {
        e.preventDefault();
        setHud((draft) => {
          draft.commandPalette.open = true;
          return draft;
        });
        return;
      }
      const {commands, can, settled, t} = latestRef.current;
      for (const cmd of commands) {
        if (cmd.shortcut && matchShortcut(e, cmd.shortcut)) {
          // Claim the combo even when disabled, so e.g. ⌘[ never falls through
          // to the browser's own Back while we own that key.
          e.preventDefault();
          if (cmd.disabled) return;
          if (can(cmd.needs)) cmd.run();
          else if (settled && !e.repeat) showToast({message: t(cmd.needs === 'edit' ? 'rights.page' : 'rights.library'), durationMs: 4_000});
          return;
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [setHud]);

  return null;
}
