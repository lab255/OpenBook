import React from 'react';
import {
  ContextMenuCheckboxItem,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';

export {MenuDensityProvider, useMenuDensity, type MenuDensity} from '@/components/ui/menu-density';

/**
 * Shared styling for destructive actions in either Radix menu family. The row
 * rebinds the ink to the danger-text role (solid buttons keep `--destructive`),
 * and hands the travelling fill a danger tint so red text never sits on blue.
 */
export const MENU_DESTRUCTIVE_CLASS = `text-destructive hover:text-destructive focus:text-destructive${__OB_SAFE_EXPORT_VIEWER__ ? '' : ' [--color-destructive:hsl(var(--danger-ink,var(--destructive)))] [--menu-icon:currentColor] [--fluid-hover:hsl(var(--danger-ink,var(--destructive))/0.12)]'}`;

/** Shared widths for profile, page, block, and database menus; w-44/w-56 stragglers await a sizing decision.
 *  Each is a floor: a long label (or a longer language) widens the panel instead of wrapping its row. */
export const MENU_WIDTH_SM = __OB_SAFE_EXPORT_VIEWER__ ? 'w-40' : 'w-max min-w-40 max-w-80';
export const MENU_WIDTH_MD = __OB_SAFE_EXPORT_VIEWER__ ? 'w-52' : 'w-max min-w-52 max-w-80';
export const MENU_WIDTH_LG = __OB_SAFE_EXPORT_VIEWER__ ? 'w-60' : 'w-max min-w-60 max-w-80';

/**
 * The two Radix menu families expose the same item/checkbox/sub/separator shape,
 * so one canonical item list can render through whichever bundle its host
 * provides — a right-click ContextMenu or a click-triggered dropdown. Typed as
 * {@link React.ElementType} because consumers only lean on the props both
 * families share (onSelect/checked/disabled/children).
 *
 * The single-source menu lists ({@link PageMenuItems}, the database's
 * {@link RowMenuItems}/{@link ColumnMenuItems}) all render through this table.
 */
export interface MenuComponentSet {
  Item: React.ElementType;
  CheckboxItem: React.ElementType;
  Separator: React.ElementType;
  Shortcut: React.ElementType;
  Sub: React.ElementType;
  SubTrigger: React.ElementType;
  SubContent: React.ElementType;
}

export const MENU_COMPONENTS: Record<'context' | 'dropdown', MenuComponentSet> = {
  context: {
    Item: ContextMenuItem,
    CheckboxItem: ContextMenuCheckboxItem,
    Separator: ContextMenuSeparator,
    Shortcut: ContextMenuShortcut,
    Sub: ContextMenuSub,
    SubTrigger: ContextMenuSubTrigger,
    SubContent: ContextMenuSubContent,
  },
  dropdown: {
    Item: DropdownMenuItem,
    CheckboxItem: DropdownMenuCheckboxItem,
    Separator: DropdownMenuSeparator,
    Shortcut: DropdownMenuShortcut,
    Sub: DropdownMenuSub,
    SubTrigger: DropdownMenuSubTrigger,
    SubContent: DropdownMenuSubContent,
  },
};
