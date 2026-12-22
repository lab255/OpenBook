import * as React from 'react';
import {cn} from '@/lib/utils';
import {isMacPlatform, shortcutKeys, type ShortcutCombo} from '@/lib/shortcuts';

// Kept apart from kbd.tsx: menus draw caps, and must not pull the tooltip
// primitives into the export viewer with them.

/**
 * Platform flag for rendering. Initialised to `false` (Ctrl-style) so the first
 * client render matches the server HTML, then adopts the real platform after
 * mount — surfaces shown during SSR (the sidebar search/settings buttons) can
 * use this without a hydration mismatch. See the SSR-hydration note in the docs.
 */
export function useIsMac(): boolean {
  const [mac, setMac] = React.useState(false);
  React.useEffect(() => setMac(isMacPlatform), []);
  return mac;
}

const CAP = 'inline-flex h-[18px] min-w-[18px] select-none items-center justify-center rounded-sm bg-foreground/[0.08] px-1 font-sans text-[11px] font-medium leading-none text-muted-foreground-strong';

/** One filled 18px cap, no outline: the only way a key is ever drawn. */
export function KeyCap({children, className}: {children: React.ReactNode; className?: string}) {
  return <kbd className={cn(CAP, className)}>{children}</kbd>;
}

/** A combo as one cap per key. Menus, the palette and tooltips all draw this. */
export function KeyCaps({combo, className}: {combo: ShortcutCombo; className?: string}) {
  const mac = useIsMac();
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-0.5', className)}>
      {shortcutKeys(combo, mac).map((key) => <KeyCap key={key}>{key}</KeyCap>)}
    </span>
  );
}
