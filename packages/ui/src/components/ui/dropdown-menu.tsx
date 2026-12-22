import {FluidHover, MENU_FILL} from "./fluid-hover"
import { OVERLAY_MOTION } from "./overlay-motion"
import * as React from "react"
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu"
import {
  CheckIcon,
  ChevronRightIcon,
  DotFilledIcon,
} from "@radix-ui/react-icons"

import { cn } from "@/lib/utils"
import { useMenuDensity } from "@/components/ui/menu-density"
import { KeyCaps } from "@/components/ui/key-cap"
import { formatShortcut, type ShortcutCombo } from "@/lib/shortcuts"
import { MENU_MARK, MENU_SEPARATOR, MENU_SHORTCUT, SUBMENU_OFFSET, menuCheckRow, menuItemRow, menuLabel, menuSubTriggerRow } from "./menu-styles"

const DropdownMenu = DropdownMenuPrimitive.Root

const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger

const DropdownMenuGroup = DropdownMenuPrimitive.Group

const DropdownMenuPortal = DropdownMenuPrimitive.Portal

const DropdownMenuSub = DropdownMenuPrimitive.Sub

const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup

const DropdownMenuSubTrigger = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.SubTrigger>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubTrigger> & {
    inset?: boolean
  }
>(({ className, inset, children, ...props }, ref) => {
  const density = useMenuDensity()
  return (
    <DropdownMenuPrimitive.SubTrigger
      ref={ref}
      className={cn(
        menuSubTriggerRow(density),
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
  const density = useMenuDensity()
  return (
    <DropdownMenuPrimitive.SubContent
      ref={ref}
      collisionPadding={collisionPadding}
      {...SUBMENU_OFFSET}
      className={cn(
        "relative isolate z-50 min-w-32 overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-overlay",
          OVERLAY_MOTION.menu,
        density === "compact" ? "p-0.5" : "p-1",
        className
      )}
      {...props}
    ><FluidHover surface="dropdown" selector="[role^=menuitem]" className={MENU_FILL} />{children}</DropdownMenuPrimitive.SubContent>
  )
})
DropdownMenuSubContent.displayName =
  DropdownMenuPrimitive.SubContent.displayName

const DropdownMenuContent = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content>
>(({ className, sideOffset = 4, collisionPadding = 10, children, ...props }, ref) => {
  const density = useMenuDensity()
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
          density === "compact" ? "p-0.5" : "p-1",
          className
        )}
        {...props}
      ><FluidHover surface="dropdown" selector="[role^=menuitem]" className={MENU_FILL} />{children}</DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  )
})
DropdownMenuContent.displayName = DropdownMenuPrimitive.Content.displayName

export const menuItemClass = __OB_SAFE_EXPORT_VIEWER__
  ? "relative flex w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm outline-hidden transition-colors hover:bg-hover focus-visible:bg-hover"
  : "relative flex min-h-control-sm w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm leading-4 outline-hidden transition-colors hover:bg-(--menu-fill) focus-visible:bg-(--menu-fill)"

const DropdownMenuItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item> & {
    inset?: boolean
  }
>(({ className, inset, ...props }, ref) => {
  const density = useMenuDensity()
  return (
    <DropdownMenuPrimitive.Item
      ref={ref}
      className={cn(
        menuItemRow(density),
        inset && "pl-8",
        className
      )}
      {...props}
    />
  )
})
DropdownMenuItem.displayName = DropdownMenuPrimitive.Item.displayName

const DropdownMenuCheckboxItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.CheckboxItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.CheckboxItem> & {
    /** Shown in the mark's slot while unchecked, so the row keeps its place in an icon column. */
    icon?: React.ReactNode
  }
>(({ className, children, checked, icon, ...props }, ref) => {
  const density = useMenuDensity()
  return (
    <DropdownMenuPrimitive.CheckboxItem
      ref={ref}
      className={cn(
        menuCheckRow(density),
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
})
DropdownMenuCheckboxItem.displayName =
  DropdownMenuPrimitive.CheckboxItem.displayName

const DropdownMenuRadioItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.RadioItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.RadioItem>
>(({ className, children, ...props }, ref) => {
  const density = useMenuDensity()
  return (
    <DropdownMenuPrimitive.RadioItem
      ref={ref}
      className={cn(
        menuCheckRow(density),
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
})
DropdownMenuRadioItem.displayName = DropdownMenuPrimitive.RadioItem.displayName

const DropdownMenuLabel = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Label> & {
    inset?: boolean
  }
>(({ className, inset, ...props }, ref) => {
  const density = useMenuDensity()
  return (
    <DropdownMenuPrimitive.Label
      ref={ref}
      className={cn(
        menuLabel(density),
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
    className={cn(MENU_SEPARATOR, className)}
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
    <span className={cn(MENU_SHORTCUT, className)} {...props}>
      {!combo ? children : __OB_SAFE_EXPORT_VIEWER__ ? formatShortcut(combo) : <KeyCaps combo={combo} />}
    </span>
  )
}
DropdownMenuShortcut.displayName = "DropdownMenuShortcut"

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
