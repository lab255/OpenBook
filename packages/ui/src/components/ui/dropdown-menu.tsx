import { withMenuRoot, withMenuTrigger, withMenuFocus, withMenuSelect, type MenuSelection } from "./menu-focus"
import {FluidHover, MENU_FILL} from "./fluid-hover"
import {APP_BUTTON_ROW} from "./menu-app-classes"
import { MenuLists, MenuListsContext, SubInPlace, Coverable } from "./menu-lists"
import { OVERLAY_MOTION } from "./overlay-motion"
import * as React from "react"
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu"
import {
  CheckIcon,
  ChevronRightIcon,
  DotFilledIcon,
} from "@radix-ui/react-icons"

import { cn } from "@/lib/utils"
import { KeyCaps } from "@/components/ui/key-cap"
import { formatShortcut, type ShortcutCombo } from "@/lib/shortcuts"
import { MENU_MARK, SUBMENU_OFFSET, menuCheckRow, menuItemRow, menuLabel, menuSeparator, menuShortcut, menuSubTriggerRow } from "./menu-styles"

const DropdownMenu = __OB_SAFE_EXPORT_VIEWER__ ? DropdownMenuPrimitive.Root : withMenuRoot(DropdownMenuPrimitive.Root)

const DropdownMenuTrigger = __OB_SAFE_EXPORT_VIEWER__ ? DropdownMenuPrimitive.Trigger : withMenuTrigger(DropdownMenuPrimitive.Trigger)

const DropdownMenuGroup = DropdownMenuPrimitive.Group

const DropdownMenuPortal = DropdownMenuPrimitive.Portal

const DropdownMenuSub = __OB_SAFE_EXPORT_VIEWER__ ? DropdownMenuPrimitive.Sub : AppSub

const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup

const DropdownMenuSubTrigger = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.SubTrigger>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubTrigger> & {
    inset?: boolean
  }
>(({ className, inset, children, ...props }, ref) => {
  return (
    <DropdownMenuPrimitive.SubTrigger
      ref={ref}
      className={cn(
        menuSubTriggerRow("dropdown"),
        inset && "pl-8",
        className
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className={cn("ml-auto h-4 w-4", !__OB_SAFE_EXPORT_VIEWER__ && "text-muted-foreground")} />
    </DropdownMenuPrimitive.SubTrigger>
  )
})
DropdownMenuSubTrigger.displayName =
  DropdownMenuPrimitive.SubTrigger.displayName

const DropdownMenuSubContent = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.SubContent>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubContent>
>(({ className, collisionPadding = 10, children, ...props }, ref) => {
  return (
    <DropdownMenuPrimitive.SubContent
      ref={ref}
      collisionPadding={collisionPadding}
      {...SUBMENU_OFFSET}
      className={cn(
        "relative isolate z-50 min-w-32 overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-overlay",
          OVERLAY_MOTION.menu,
        "p-1",
        className
      )}
      {...props}
    ><FluidHover surface="dropdown" selector="[role^=menuitem]" className={MENU_FILL} />{children}</DropdownMenuPrimitive.SubContent>
  )
})
DropdownMenuSubContent.displayName =
  DropdownMenuPrimitive.SubContent.displayName

const DropdownMenuContent = withMenuFocus<
  React.ElementRef<typeof DropdownMenuPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content>
>(({ className, sideOffset = 4, collisionPadding = 10, children, ...props }, ref) => {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        ref={ref}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          // Bound to the viewport and scroll when the action list is taller than
          // the space below the trigger — the unified page menu (CM-2) can run
          // past the fold, and overflow-hidden would strand its last items (e.g.
          // "Move to trash") off-screen and unclickable.
          "relative isolate z-50 max-h-[min(var(--radix-dropdown-menu-content-available-height),calc(100vh-20px))] min-w-32 overflow-y-auto overflow-x-hidden overscroll-contain rounded-lg border bg-popover text-popover-foreground shadow-overlay",
          OVERLAY_MOTION.menu,
          "p-1",
          className
        )}
        {...props}
      ><FluidHover surface="dropdown" selector="[role^=menuitem]" className={MENU_FILL} />{__OB_SAFE_EXPORT_VIEWER__ ? children : <MenuLists>{children}</MenuLists>}</DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  )
})
DropdownMenuContent.displayName = DropdownMenuPrimitive.Content.displayName

export const menuItemClass = __OB_SAFE_EXPORT_VIEWER__
  ? "relative flex w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm outline-hidden transition-colors hover:bg-hover focus-visible:bg-hover"
  : APP_BUTTON_ROW

const DropdownMenuItem = withMenuSelect<
  React.ElementRef<typeof DropdownMenuPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item> & MenuSelection & {
    inset?: boolean
  }
>(({ className, inset, ...props }, ref) => {
  const row = (
    <DropdownMenuPrimitive.Item
      ref={ref}
      className={cn(
        menuItemRow("dropdown"),
        inset && "pl-8",
        className
      )}
      {...props}
    />
  )
  return __OB_SAFE_EXPORT_VIEWER__ ? row : <Coverable>{row}</Coverable>
})
DropdownMenuItem.displayName = DropdownMenuPrimitive.Item.displayName

const DropdownMenuCheckboxItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.CheckboxItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.CheckboxItem> & {
    /** Shown in the mark's slot while unchecked, so the row keeps its place in an icon column. */
    icon?: React.ReactNode
  }
>(({ className, children, checked, icon, ...props }, ref) => {
  const row = (
    <DropdownMenuPrimitive.CheckboxItem
      ref={ref}
      className={cn(
        menuCheckRow("dropdown"),
        className
      )}
      checked={checked}
      {...props}
    >
      <span className={MENU_MARK}>
        {icon && !checked && <span className="text-muted-foreground">{icon}</span>}
        <DropdownMenuPrimitive.ItemIndicator>
          <CheckIcon className="h-4 w-4" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  )
  return __OB_SAFE_EXPORT_VIEWER__ ? row : <Coverable>{row}</Coverable>
})
DropdownMenuCheckboxItem.displayName =
  DropdownMenuPrimitive.CheckboxItem.displayName

const DropdownMenuRadioItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.RadioItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.RadioItem>
>(({ className, children, ...props }, ref) => {
  const row = (
    <DropdownMenuPrimitive.RadioItem
      ref={ref}
      className={cn(
        menuCheckRow("dropdown"),
        className
      )}
      {...props}
    >
      <span className={MENU_MARK}>
        <DropdownMenuPrimitive.ItemIndicator>
          {__OB_SAFE_EXPORT_VIEWER__ ? <DotFilledIcon className="h-4 w-4 fill-current" /> : <CheckIcon className="h-4 w-4" />}
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.RadioItem>
  )
  return __OB_SAFE_EXPORT_VIEWER__ ? row : <Coverable>{row}</Coverable>
})
DropdownMenuRadioItem.displayName = DropdownMenuPrimitive.RadioItem.displayName

const DropdownMenuLabel = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Label> & {
    inset?: boolean
  }
>(({ className, inset, ...props }, ref) => {
  return (
    <DropdownMenuPrimitive.Label
      ref={ref}
      className={cn(
        menuLabel("dropdown"),
        inset && "pl-8",
        className
      )}
      {...props}
    />
  )
})
DropdownMenuLabel.displayName = DropdownMenuPrimitive.Label.displayName

const DropdownMenuSeparator = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.Separator
    ref={ref}
    className={cn(menuSeparator("dropdown"), className)}
    {...props}
  />
))
DropdownMenuSeparator.displayName = DropdownMenuPrimitive.Separator.displayName

const DropdownMenuShortcut = ({
  className,
  combo,
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { combo?: ShortcutCombo }) => {
  return (
    <span className={cn(menuShortcut("dropdown"), className)} {...props}>
      {!combo ? children : __OB_SAFE_EXPORT_VIEWER__ ? formatShortcut(combo) : <KeyCaps combo={combo} />}
    </span>
  )
}
DropdownMenuShortcut.displayName = "DropdownMenuShortcut"

const PARTS = {
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
  Label: DropdownMenuLabel,
  SubTrigger: DropdownMenuSubTrigger,
  SubContent: DropdownMenuSubContent,
}

/** A submenu, or on a phone, where it would open off the screen, a list in place of the rows. */
function AppSub(props: React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Sub>) {
  return React.useContext(MenuListsContext) ? <SubInPlace parts={PARTS}>{props.children}</SubInPlace> : <DropdownMenuPrimitive.Sub {...props} />
}

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuGroup,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuRadioGroup,
}
