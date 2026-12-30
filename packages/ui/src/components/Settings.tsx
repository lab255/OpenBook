import {focusPanelOnTouch, settingsFocus} from '@/components/ui/dialog-focus';
import React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import {withCursorReturn} from '@/components/ui/cursor-return';
import {DialogOverlay, DialogPortal} from '@/components/ui/dialog';
import {OVERLAY_MOTION} from '@/components/ui/overlay-motion';
import {useHud, useTranslation} from '@/providers';
import {cn} from '@/lib/utils';
import {type SettingsMode, type SettingsTab} from '@/lib/hud';
import SettingsPanel from '@/components/SettingsPanel';
import {suppressContextMenu} from '@/lib/suppressContextMenu';

const Panel = withCursorReturn(DialogPrimitive.Content, true);

// Centered, fixed-size card.
const MODAL_CLS =
  'left-1/2 top-1/2 h-[600px] max-h-[85vh] w-[calc(100vw-2rem)] max-w-[860px] -translate-x-1/2 -translate-y-1/2 rounded-xl border';
// Edge-to-edge over the whole viewport.
const FULLSCREEN_CLS = 'inset-0 h-screen w-screen rounded-none';

/**
 * Settings surface, presented as either a centered modal or a fullscreen view
 * per `hud.settings.mode`. Both presentations are the same Radix dialog (so each
 * gets focus trapping, Escape-to-close, and scroll locking) sized differently,
 * wrapping the shared {@link SettingsPanel}. Rendered once at the layout root.
 */
export default function Settings() {
  const {t} = useTranslation();
  const {hud, setHud} = useHud();
  const {open, mode, tab} = hud.settings;

  const setOpen = React.useCallback(
    (next: boolean) => setHud((draft) => {draft.settings.open = next; return draft;}),
    [setHud],
  );
  const setTab = React.useCallback(
    (next: SettingsTab) => setHud((draft) => {draft.settings.tab = next; return draft;}),
    [setHud],
  );
  const setMode = React.useCallback(
    (next: SettingsMode) => setHud((draft) => {draft.settings.mode = next; return draft;}),
    [setHud],
  );

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPortal>
        <DialogOverlay />
        <Panel
          onOpenAutoFocus={focusPanelOnTouch}
          onCloseAutoFocus={settingsFocus.restore}
          onContextMenu={suppressContextMenu}
          // An open search takes the first Escape.
          onEscapeKeyDown={(e) => {
            if ((e.target as Element | null)?.closest?.('[data-settings-search]')) e.preventDefault();
          }}
          // Keyframes own entry/exit; transitions only cover opacity/transform between modes.
          className={cn(
            'fixed z-50 flex overflow-hidden bg-background p-0 shadow-overlay duration-(--motion-slow)',
            OVERLAY_MOTION.dialog,
            mode === 'fullscreen' ? FULLSCREEN_CLS : MODAL_CLS,
          )}
        >
          <DialogPrimitive.Title className="sr-only">{t('settings.title')}</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">{t('settings.description')}</DialogPrimitive.Description>
          <SettingsPanel
            tab={tab}
            onTabChange={setTab}
            mode={mode}
            onModeChange={setMode}
            onClose={() => setOpen(false)}
          />
        </Panel>
      </DialogPortal>
    </DialogPrimitive.Root>
  );
}
