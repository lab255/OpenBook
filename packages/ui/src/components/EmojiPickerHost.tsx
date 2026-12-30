import {Suspense, lazy, useMemo, useSyncExternalStore} from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import {withCursorReturn} from '@/components/ui/cursor-return';
import {DismissableLayerBranch} from '@radix-ui/react-dismissable-layer';
import {emojiPicker} from '@/lib/emojiPicker';
import {focusPanelOnTouch} from './ui/dialog-focus';
import {loadEmojiGrid, readyGrid} from './emojiGridLoader';

const Panel = withCursorReturn(PopoverPrimitive.Content);

const LazyGrid = lazy(loadEmojiGrid);

/**
 * The single app-wide emoji grid picker. Mounted once at the app shell; it
 * renders over the {@link emojiPicker} bridge's state, anchored at the rect the
 * caller passed (a 0-area Radix anchor positioned there), so it reuses Radix's
 * collision handling, outside-click and Escape dismissal. The picker itself is
 * loaded on demand once the user approaches an icon button.
 */
export default function EmojiPickerHost() {
  const {open, anchor, value, onPick} = useSyncExternalStore(
    emojiPicker.subscribe,
    emojiPicker.getState,
    emojiPicker.getState,
  );

  // Choose once per open. Finishing a preload must not replace a live search.
  const EmojiGrid = useMemo(() => (open && readyGrid) || LazyGrid, [open]);

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={(o) => !o && emojiPicker.close()}>
      <PopoverPrimitive.Anchor asChild>
        <div
          aria-hidden
          style={{
            position: 'fixed',
            left: anchor?.left ?? 0,
            top: anchor?.top ?? 0,
            width: anchor?.width ?? 0,
            height: anchor?.height ?? 0,
            pointerEvents: 'none',
          }}
        />
      </PopoverPrimitive.Anchor>
      {open && (
        <PopoverPrimitive.Portal>
          {/* The host lives at the app root rather than below the IconPicker that
              opened it. Register its portal as an inside branch so an enclosing
              Radix popover does not dismiss when focus/click moves into here. */}
          <DismissableLayerBranch asChild>
            <Panel
              onOpenAutoFocus={focusPanelOnTouch}
              onCloseAutoFocus={(event) => {
                // The portal has a virtual anchor, so Radix has no trigger to
                // restore. Leave focus alone if the user moved to another control.
                event.preventDefault();
                if (document.activeElement === document.body && !emojiPicker.getState().open) {
                  const trigger = anchor?.trigger;
                  const target = trigger?.isConnected ? trigger : trigger?.id && document.getElementById(trigger.id);
                  if (target) target.focus({preventScroll: true});
                }
              }}
              align="start"
              sideOffset={6}
              collisionPadding={8}
              className="z-50 overflow-hidden rounded-md border-0 shadow-overlay outline-hidden data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
            >
              <Suspense fallback={<div className="h-[372px] w-[332px] rounded-md bg-popover" />}>
                <EmojiGrid
                  value={value}
                  onPick={(picked) => {
                    onPick?.(picked);
                    emojiPicker.close();
                  }}
                />
              </Suspense>
            </Panel>
          </DismissableLayerBranch>
        </PopoverPrimitive.Portal>
      )}
    </PopoverPrimitive.Root>
  );
}
