import {FluidHover} from "./fluid-hover"
import {APP_COMMAND_ROW, APP_ESC, APP_PALETTE, APP_PALETTE_FILL, APP_PINNED} from "./menu-app-classes"
import * as React from "react"
import { DialogProps } from "@radix-ui/react-dialog"
import { MagnifyingGlassIcon } from "@radix-ui/react-icons"
import { Command as CommandPrimitive } from "cmdk"

import { cn } from "@/lib/utils"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { KeyCap, KeyCaps } from "@/components/ui/key-cap"
import { formatShortcut, type ShortcutCombo } from "@/lib/shortcuts"
import { EmptyState } from "@/components/ui/empty-state"

const Command = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive>
>(({ className, ...props }, ref) => (
  <CommandPrimitive
    ref={ref}
    className={cn(
      "flex h-full w-full flex-col overflow-hidden rounded-md bg-popover text-popover-foreground",
      className
    )}
    {...props}
  />
))
Command.displayName = CommandPrimitive.displayName

interface CommandDialogProps extends DialogProps {
  onOpenAutoFocus?: (event: Event) => void
  /** Accessible name for the dialog (visually hidden). */
  title?: string
  /** Accessible description for the dialog (visually hidden). */
  description?: string
  /** Props for the cmdk root, e.g. `shouldFilter={false}` when the caller ranks its own rows. */
  commandProps?: React.ComponentPropsWithoutRef<typeof CommandPrimitive>
}

/** Flags the list while rows remain below, so the palette can fade its last row.
 *  Measured against the height the list is heading for, not one mid-transition. */
const markMoreBelow = (root: HTMLElement | null) => {
  const list = root?.querySelector<HTMLElement>("[cmdk-list]")
  const rows = list?.querySelector<HTMLElement>("[cmdk-list-sizer]")
  if (!list || !rows) return
  const update = () => {
    const room = Math.max(list.clientHeight, parseFloat(getComputedStyle(list).maxHeight) || 0)
    list.toggleAttribute("data-more", rows.offsetHeight + 16 - list.scrollTop - room > 8)
  }
  const resize = new ResizeObserver(update)
  resize.observe(rows)
  resize.observe(list)
  list.addEventListener("scroll", update, { passive: true })
  update()
  return () => {
    resize.disconnect()
    list.removeEventListener("scroll", update)
  }
}

const CommandDialog = ({ children, title = "Command palette", description = "Search pages or run a command", commandProps, onOpenAutoFocus, ...props }: CommandDialogProps) => {
  return (
    <Dialog {...props}>
      <DialogContent size="lg" showClose={false} onOpenAutoFocus={onOpenAutoFocus} className={cn("overflow-hidden p-0", APP_PINNED)}>
        {/* Visually hidden, but gives the dialog an accessible name/description
            (Radix warns without a DialogTitle). */}
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">{description}</DialogDescription>
        <Command ref={markMoreBelow} {...commandProps} className={cn(APP_PALETTE, commandProps?.className)}>
          {children}
        </Command>
      </DialogContent>
    </Dialog>
  )
}

/** The way out, drawn as the key that does it. Still a button for pointer and touch. */
const CommandDialogClose = ({ label }: { label: string }) => (
  <DialogClose aria-label={label} className={APP_ESC}>
    <KeyCap className="transition-colors duration-(--motion-fast) hover:text-foreground">Esc</KeyCap>
  </DialogClose>
)

const CommandInput = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Input>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Input> & {
    /** Sits at the field's trailing edge, e.g. {@link CommandDialogClose}. */
    trailing?: React.ReactNode
  }
>(({ className, trailing, ...props }, ref) => (
  <div className="flex items-center border-b px-3" cmdk-input-wrapper="">
    <MagnifyingGlassIcon className={cn("mr-2 h-4 w-4 shrink-0", __OB_SAFE_EXPORT_VIEWER__ ? "opacity-50" : "text-muted-foreground")} />
    <CommandPrimitive.Input
      ref={ref}
      // Verbatim search — never autocorrect/autocapitalize a command or page name.
      autoCorrect="off"
      autoCapitalize="off"
      autoComplete="off"
      spellCheck={false}
      className={cn(
        "flex h-10 w-full rounded-md bg-transparent py-3 text-sm outline-hidden placeholder:text-placeholder-foreground disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    />
    {trailing}
  </div>
))

CommandInput.displayName = CommandPrimitive.Input.displayName

const CommandList = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.List>
>(({ className, children, ...props }, ref) => (
  <CommandPrimitive.List
    ref={ref}
    className={cn("relative isolate max-h-[300px] overflow-y-auto overflow-x-hidden", className)}
    {...props}
  ><FluidHover surface="command" selector="[cmdk-item]" selected='[cmdk-item][aria-selected="true"]' className={__OB_SAFE_EXPORT_VIEWER__ ? undefined : APP_PALETTE_FILL} />{children}</CommandPrimitive.List>
))

CommandList.displayName = CommandPrimitive.List.displayName

const CommandEmpty = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Empty>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Empty>
>(({ className, children, ...props }, ref) => (
  <CommandPrimitive.Empty
    ref={ref}
    {...props}
  >
    <EmptyState variant="overlay" className={cn("text-center", className)} title={children} />
  </CommandPrimitive.Empty>
))

CommandEmpty.displayName = CommandPrimitive.Empty.displayName

const CommandGroup = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Group>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Group>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.Group
    ref={ref}
    className={cn(
      "overflow-hidden p-1 text-foreground **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground",
      className
    )}
    {...props}
  />
))

CommandGroup.displayName = CommandPrimitive.Group.displayName

const CommandSeparator = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.Separator
    ref={ref}
    className={cn("-mx-1 h-px bg-border", className)}
    {...props}
  />
))
CommandSeparator.displayName = CommandPrimitive.Separator.displayName

const CommandItem = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Item>
>(({ className, onSelect, value, ...props }, ref) => {
  // WKWebView (the desktop engine) doesn't synthesize a `click` on React's
  // delegated root for a `div[role=option]` even with `cursor: pointer`, so
  // cmdk's internal onClick→onSelect never fires and items look dead. Pointer
  // events *do* fire, so we also select on `pointerup`. `fire` debounces (the
  // normal-browser pointerup→click pair would otherwise run the action twice).
  const lastFired = React.useRef(0)
  const fire = React.useCallback(
    (v: string) => {
      const now = Date.now()
      if (now - lastFired.current < 350) return
      lastFired.current = now
      onSelect?.(v)
    },
    [onSelect]
  )
  return (
    <CommandPrimitive.Item
      ref={ref}
      {...props}
      value={value}
      onSelect={fire}
      onPointerUp={() => fire(typeof value === "string" ? value : "")}
      className={cn(
        // cursor-pointer (not the shadcn default cursor-default): WKWebView only
        // dispatches click events to elements it treats as clickable, so a div
        // menu item without a pointer cursor is dead on click. `[&_*]:pointer-events-none`
        // makes the children (icon/text) transparent to pointer events so the
        // click always lands on *this* div — the element that has cursor-pointer
        // — otherwise WKWebView hit-tests the child (cursor not pointer) and never
        // synthesizes the click.
        // data-[disabled=true] (not bare data-disabled): cmdk ≥1.0 sets
        // data-disabled="false" on ENABLED items, and the presence-matching
        // variant greyed out + pointer-disabled every row.
        // CommandDialog deliberately keeps its py-3 density override; default
        // rows use the small ladder step, without clipping multi-line content.
        __OB_SAFE_EXPORT_VIEWER__
          ? "relative flex cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-sm outline-hidden aria-[current=page]:bg-hover-strong aria-selected:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 [&_*]:pointer-events-none"
          : APP_COMMAND_ROW,
        className
      )}
    />
  )
})

CommandItem.displayName = CommandPrimitive.Item.displayName

const CommandShortcut = ({
  className,
  combo,
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { combo?: ShortcutCombo }) => {
  return (
    <span className={cn("ml-auto text-xs text-muted-foreground", __OB_SAFE_EXPORT_VIEWER__ ? "tracking-widest" : "flex shrink-0 items-center pl-3", className)} {...props}>
      {!combo ? children : __OB_SAFE_EXPORT_VIEWER__ ? formatShortcut(combo) : <KeyCaps combo={combo} />}
    </span>
  )
}
CommandShortcut.displayName = "CommandShortcut"

export {
  Command,
  CommandDialog,
  CommandDialogClose,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
}
