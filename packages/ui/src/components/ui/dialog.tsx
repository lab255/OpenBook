import {t} from '@/i18n';
import { OVERLAY_MOTION } from "./overlay-motion"
import * as React from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { Cross2Icon } from "@radix-ui/react-icons"

import { cn } from "@/lib/utils"
import { withCursorReturn } from "./cursor-return"
import { DIALOG_HEADER } from "./dialog-app-classes"

const Dialog = DialogPrimitive.Root

const DialogTrigger = DialogPrimitive.Trigger

const DialogClose = DialogPrimitive.Close

const DialogPortal = DialogPrimitive.Portal

// Dialog scale at all viewport widths (not only ≥sm): sm=448px, md=512px, lg=576px.
const dialogContentSizes = {
  sm: "max-w-md",
  md: "max-w-lg",
  lg: "max-w-xl",
} as const

export interface DialogContentProps
  extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  size?: keyof typeof dialogContentSizes
  /** Hide the corner close action when the dialog requires an explicit choice. */
  showClose?: boolean
}

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    data-slot="dialog-overlay"
    ref={ref}
    className={cn(
      // Blur strength is driven by the `--overlay-blur` CSS var (set from the
      // appearance "blur overlays" preference; defaults to 0 = no blur).
      "fixed inset-0 z-50 bg-[hsl(var(--scrim))] backdrop-blur-[var(--overlay-blur)]",
      OVERLAY_MOTION.scrim,
      className
    )}
    {...props}
  />
))
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName

export const DIALOG_EXIT_MS = 120; // Conservative teardown delay covers the 80ms CSS exit so Radix restores focus.
let DialogContent: React.ComponentType<DialogContentProps & React.RefAttributes<HTMLDivElement>> = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(({ className, children, size = "md", showClose = true, ...props }, ref) => (
  <DialogPortal>
    <DialogOverlay />
    {/* Center via flexbox, not `left/top-1/2 + translate`. Tailwind v4 centers
        with the `translate` CSS property, which the desktop WKWebView did not
        apply — every modal slammed into the top-left corner. Flex centering has
        no such dependency and works in both engines. */}
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          // `min-w-0 [&>*]:min-w-0` removes the panel/direct-child auto minimums so long children cannot widen it past max-w-*; deep content still needs min-w-0/truncate/break-*.
          // The body may scroll; floating content is portaled so it is not clipped. A future direct child's min-w-* loses to `[&>*]:min-w-0` by utility order, not intent.
          "relative grid max-h-[calc(100vh-4rem)] min-w-0 w-full gap-4 overflow-y-auto rounded-xl border bg-background p-6 shadow-overlay [&>*]:min-w-0",
          OVERLAY_MOTION.dialog,
          dialogContentSizes[size],
          className
        )}
        {...props}
      >
        {children}
        {showClose && (
          <DialogPrimitive.Close className={__OB_SAFE_EXPORT_VIEWER__
            ? "absolute right-4 top-4 -m-1 rounded-sm p-1 opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-hidden focus-visible:shadow-[var(--ring-control)] disabled:pointer-events-none data-[state=open]:bg-hover data-[state=open]:text-muted-foreground"
            : "absolute right-4 top-4 -m-1 rounded-md p-1 opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-hidden focus-visible:shadow-[var(--ring-control)] disabled:pointer-events-none data-[state=open]:bg-hover data-[state=open]:text-muted-foreground"
          }>
            <Cross2Icon className="h-4 w-4" />
            <span className="sr-only">{__OB_SAFE_EXPORT_VIEWER__ ? 'Close' : t('common.close')}</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </div>
  </DialogPortal>
))
DialogContent.displayName = DialogPrimitive.Content.displayName
if (!__OB_SAFE_EXPORT_VIEWER__) DialogContent = withCursorReturn(DialogContent, true)

const DialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      // Exports keep the old header until the export mirror work rules on it.
      __OB_SAFE_EXPORT_VIEWER__ ? "flex flex-col space-y-1.5 text-center sm:text-left" : DIALOG_HEADER,
      className
    )}
    {...props}
  />
)
DialogHeader.displayName = "DialogHeader"

const DialogFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end",
      className
    )}
    {...props}
  />
)
DialogFooter.displayName = "DialogFooter"

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn(
      "text-lg font-semibold leading-none tracking-tight",
      className
    )}
    {...props}
  />
))
DialogTitle.displayName = DialogPrimitive.Title.displayName

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
))
DialogDescription.displayName = DialogPrimitive.Description.displayName

export {
  Dialog,
  DialogClose,
  DialogPortal,
  DialogOverlay,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
}
