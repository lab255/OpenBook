import * as React from 'react';
import {cn} from '@/lib/utils';
import {ariaShortcut, type ShortcutCombo} from '@/lib/shortcuts';
import {useModifierHeld} from '@/lib/useModifierHeld';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {KeyCaps, useIsMac} from '@/components/ui/key-cap';

/**
 * A keyboard-shortcut hint, drawn with the shared key caps. Hidden at rest to keep
 * the UI quiet; it fades in only while ⌘/Ctrl is held (the space is reserved so
 * nothing shifts). Decorative — `aria-hidden` so assistive tech reads the
 * action label, not "Command K". The shortcut is also available on long hover
 * via {@link ShortcutTooltip}.
 */
export function Kbd({combo, className}: {combo: ShortcutCombo; className?: string}) {
  const held = useModifierHeld();
  return (
    <span
      aria-hidden="true"
      className={cn(
        'pointer-events-none inline-flex transition-opacity duration-(--motion-fast)',
        held ? 'opacity-100' : 'opacity-0',
        className,
      )}
    >
      <KeyCaps combo={combo} />
    </span>
  );
}

/**
 * Wrap a control to reveal its keyboard shortcut in a tooltip on hover — the
 * quiet way to discover a shortcut without a permanent badge. The app-level
 * provider owns the common delay so shortcut and presence tooltips feel alike.
 */
export function ShortcutTooltip({
  combo,
  label,
  side = 'right',
  children,
}: {
  combo: ShortcutCombo;
  label?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  children: React.ReactNode;
}) {
  const mac = useIsMac();
  return (
    <Tooltip>
      <TooltipTrigger asChild aria-keyshortcuts={ariaShortcut(combo, mac)}>{children}</TooltipTrigger>
      <TooltipContent side={side} className="flex items-center gap-2">
        {label && <span>{label}</span>}
        <KeyCaps combo={combo} className="-my-0.5 -mr-1" />
      </TooltipContent>
    </Tooltip>
  );
}
