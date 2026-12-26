import { withMenuRoot, withMenuFocus, withMenuSelect, type MenuSelection } from "./menu-focus"
import {FluidHover, MENU_FILL} from "./fluid-hover"
import { OVERLAY_MOTION } from "./overlay-motion"
import { APP_KEEP_INSIDE } from "./menu-app-classes"
import { IgnoreOpeningPress, InnermostPress } from "./opening-press"
import { MenuLists, MenuListsContext, SubInPlace, Coverable } from "./menu-lists"
import * as React from "react"
import * as ContextMenuPrimitive from "@radix-ui/react-context-menu"
import { CheckIcon, ChevronRightIcon } from "@radix-ui/react-icons"

import { cn } from "@/lib/utils"
import { KeyCaps } from "@/components/ui/key-cap"
import { formatShortcut, type ShortcutCombo } from "@/lib/shortcuts"
import { MENU_MARK, SUBMENU_OFFSET, menuCheckRow, menuItemRow, menuLabel, menuSeparator, menuShortcut, menuSubTriggerRow } from "./menu-styles"

/** Fluid hover and window clearance are the app's; the export viewer keeps its own menu (ruling 8). */
const VIEWER = __OB_SAFE_EXPORT_VIEWER__
const PANEL = VIEWER ? "" : "relative isolate"
const EDGE = VIEWER ? undefined : 10
const GLIDE = VIEWER ? null : <FluidHover surface="context" selector="[role^=menuitem]" className={MENU_FILL} />

const ContextMenu = __OB_SAFE_EXPORT_VIEWER__ ? ContextMenuPrimitive.Root : withMenuRoot(ContextMenuPrimitive.Root)

/** Radix's trigger, except that one long press opens one menu. */
const AppTrigger = /* @__PURE__ */ React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Trigger>
>(({ asChild, onPointerDown, children, ...props }, ref) => (
  <ContextMenuPrimitive.Trigger ref={ref} asChild {...props}>
    <InnermostPress asChild={asChild} onEveryPointerDown={onPointerDown}>{children}</InnermostPress>
  </ContextMenuPrimitive.Trigger>
))

const ContextMenuTrigger = VIEWER ? ContextMenuPrimitive.Trigger : AppTrigger

const ContextMenuGroup = ContextMenuPrimitive.Group

const ContextMenuPortal = ContextMenuPrimitive.Portal

const ContextMenuSub = VIEWER ? ContextMenuPrimitive.Sub : AppSub

const ContextMenuSubTrigger = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.SubTrigger>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.SubTrigger> & {
    inset?: boolean
  }
>(({ className, inset, children, ...props }, ref) => {
  return (
    <ContextMenuPrimitive.SubTrigger
      ref={ref}
      className={cn(
        menuSubTriggerRow("context"),
        inset && "pl-8",
        className
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className={cn("ml-auto h-4 w-4", !VIEWER && "text-muted-foreground")} />
    </ContextMenuPrimitive.SubTrigger>
  )
})
ContextMenuSubTrigger.displayName = ContextMenuPrimitive.SubTrigger.displayName

const ContextMenuSubContent = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.SubContent>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.SubContent>
>(({ className, collisionPadding = EDGE, children, ...props }, ref) => {
  return (
    <ContextMenuPrimitive.SubContent
      ref={ref}
      collisionPadding={collisionPadding}
      {...SUBMENU_OFFSET}
      className={cn(
        PANEL,
        "z-50 min-w-32 overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-overlay",
          OVERLAY_MOTION.menu,
        "p-1",
        className
      )}
      {...props}
    >{GLIDE}{children}</ContextMenuPrimitive.SubContent>
  )
})
ContextMenuSubContent.displayName = ContextMenuPrimitive.SubContent.displayName

const ContextMenuContent = withMenuFocus<
  React.ElementRef<typeof ContextMenuPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Content>
>(({ className, collisionPadding = EDGE, children, ...props }, ref) => {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        ref={ref}
        collisionPadding={collisionPadding}
        className={cn(
          // Match the dropdown: bound to the viewport and scroll rather than
          // clip, so the unified page menu's (CM-2) lower items stay reachable
          // when the right-click opens near the bottom of the screen.
          VIEWER ? PANEL : `${PANEL} ${APP_KEEP_INSIDE}`,
          "z-50 max-h-[var(--radix-context-menu-content-available-height)] min-w-32 overflow-y-auto overflow-x-hidden overscroll-contain rounded-lg border bg-popover text-popover-foreground shadow-overlay",
          OVERLAY_MOTION.menu,
          "p-1",
          className
        )}
        {...props}
      >{VIEWER ? GLIDE : <><IgnoreOpeningPress />{GLIDE}</>}{VIEWER ? children : <MenuLists>{children}</MenuLists>}</ContextMenuPrimitive.Content>
    </ContextMenuPrimitive.Portal>
  )
})
ContextMenuContent.displayName = ContextMenuPrimitive.Content.displayName

const ContextMenuItem = withMenuSelect<
  React.ElementRef<typeof ContextMenuPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Item> & MenuSelection & {
    inset?: boolean
  }
>(({ className, inset, ...props }, ref) => {
  const row = (
    <ContextMenuPrimitive.Item
      ref={ref}
      className={cn(
        menuItemRow("context"),
        inset && "pl-8",
        className
      )}
      {...props}
    />
  )
  return VIEWER ? row : <Coverable>{row}</Coverable>
})
ContextMenuItem.displayName = ContextMenuPrimitive.Item.displayName

const ContextMenuCheckboxItem = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.CheckboxItem>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.CheckboxItem> & {
    /** Shown in the mark's slot while unchecked, so the row keeps its place in an icon column. */
    icon?: React.ReactNode
  }
>(({ className, children, checked, icon, ...props }, ref) => {
  const row = (
    <ContextMenuPrimitive.CheckboxItem
      ref={ref}
      className={cn(
        menuCheckRow("context"),
        className
      )}
      checked={checked}
      {...props}
    >
      <span className={MENU_MARK}>
        {icon && !checked && <span className="text-muted-foreground">{icon}</span>}
        <ContextMenuPrimitive.ItemIndicator>
          <CheckIcon className="h-4 w-4" />
        </ContextMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.CheckboxItem>
  )
  return VIEWER ? row : <Coverable>{row}</Coverable>
})
ContextMenuCheckboxItem.displayName = ContextMenuPrimitive.CheckboxItem.displayName

const ContextMenuLabel = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Label> & {
    inset?: boolean
  }
>(({ className, inset, ...props }, ref) => {
  return (
    <ContextMenuPrimitive.Label
      ref={ref}
      className={cn(
        menuLabel("context"),
        inset && "pl-8",
        className
      )}
      {...props}
    />
  )
})
ContextMenuLabel.displayName = ContextMenuPrimitive.Label.displayName

const ContextMenuSeparator = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <ContextMenuPrimitive.Separator
    ref={ref}
    className={cn(menuSeparator("context"), className)}
    {...props}
  />
))
ContextMenuSeparator.displayName = ContextMenuPrimitive.Separator.displayName

const ContextMenuShortcut = ({
  className,
  combo,
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { combo?: ShortcutCombo }) => {
  return (
    <span className={cn(menuShortcut("context"), className)} {...props}>
      {!combo ? children : __OB_SAFE_EXPORT_VIEWER__ ? formatShortcut(combo) : <KeyCaps combo={combo} />}
    </span>
  )
}
ContextMenuShortcut.displayName = "ContextMenuShortcut"

const PARTS = {
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
  Label: ContextMenuLabel,
  SubTrigger: ContextMenuSubTrigger,
  SubContent: ContextMenuSubContent,
}

/** A submenu, or on a phone, where it would open off the screen, a list in place of the rows. */
function AppSub(props: React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Sub>) {
  return React.useContext(MenuListsContext) ? <SubInPlace parts={PARTS}>{props.children}</SubInPlace> : <ContextMenuPrimitive.Sub {...props} />
}

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuGroup,
  ContextMenuPortal,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
}
