import {FluidHover, MENU_FILL} from "./fluid-hover"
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
  /** Accessible name for the dialog (visually hidden). */
  title?: string
  /** Accessible description for the dialog (visually hidden). */
  description?: string
  /** Props for the cmdk root, e.g. `shouldFilter={false}` when the caller ranks its own rows. */
  commandProps?: React.ComponentPropsWithoutRef<typeof CommandPrimitive>
}

/* The field is pinned to a fixed top edge and the list grows and shrinks below
   it, so the input never moves while you type. Rows sit on the 36px step. */
const PINNED = "self-start mt-[max(6vh,calc(50vh-236px))]"
const DIALOG_LIST = "**:[[cmdk-list]]:max-h-[min(420px,60vh)] **:[[cmdk-list]]:h-[calc(var(--cmdk-list-height,420px)+16px)] **:[[cmdk-list]]:scroll-py-2 **:[[cmdk-list]]:p-2 **:[[cmdk-list]]:transition-[height] **:[[cmdk-list]]:duration-(--motion-base) **:[[cmdk-list]]:ease-out-soft **:[[cmdk-list-sizer]]:relative"
const DIALOG_ROWS = "**:[[cmdk-group]]:p-0 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:pb-1 **:[[cmdk-group-heading]]:pt-3 [&_[data-fluid-hover]+[cmdk-group]_[cmdk-group-heading]]:pt-1 **:[[cmdk-item]]:min-h-control-lg **:[[cmdk-item]]:px-2"

const CommandDialog = ({ children, title = "Command palette", description = "Search pages or run a command", commandProps, ...props }: CommandDialogProps) => {
  return (
    <Dialog {...props}>
      <DialogContent size="lg" showClose={false} className={cn("overflow-hidden p-0", PINNED)}>
        {/* Visually hidden, but gives the dialog an accessible name/description
            (Radix warns without a DialogTitle). */}
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">{description}</DialogDescription>
        <Command {...commandProps} className={cn(DIALOG_LIST, DIALOG_ROWS, "**:[[cmdk-input-wrapper]]:px-4 **:[[cmdk-input]]:h-12", commandProps?.className)}>
          {children}
        </Command>
      </DialogContent>
    </Dialog>
  )
}

/** The way out, drawn as the key that does it. Still a button for pointer and touch. */
const CommandDialogClose = ({ label }: { label: string }) => (
  <DialogClose aria-label={label} className="-mr-1 ml-2 flex h-control-sm shrink-0 cursor-pointer items-center rounded-sm px-1 outline-hidden focus-visible:shadow-[var(--ring-control)]">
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
    <MagnifyingGlassIcon className="mr-2 h-4 w-4 shrink-0 text-muted-foreground" />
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
  ><FluidHover surface="command" selector="[cmdk-item]" selected='[cmdk-item][aria-selected="true"]' className={MENU_FILL} />{children}</CommandPrimitive.List>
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
          ? "relative flex cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-sm outline-hidden aria-[current=page]:font-medium aria-selected:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 [&_*]:pointer-events-none"
          : "aria-selected:[--color-muted-foreground:hsl(var(--foreground)/0.88)] relative flex min-h-control-sm cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-sm leading-4 outline-hidden aria-[current=page]:font-medium aria-selected:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 [&_*]:pointer-events-none",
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
    <span className={cn("ml-auto flex shrink-0 items-center pl-3 text-xs text-muted-foreground", className)} {...props}>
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
