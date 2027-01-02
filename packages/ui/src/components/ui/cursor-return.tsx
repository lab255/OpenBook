import {forwardRef, useLayoutEffect, useRef, type ComponentType, type ReactNode, type RefObject} from 'react';
import type {domToOffset, offsetToDom} from '@/blockeditor/richtext';
import {focusGoesBack, giveFocus, overlayOpens} from './focus-ring';

/**
 * Closing an overlay gives the cursor back where it was in the text, with its selection.
 * One rule for every dialog, menu and popover: the shared parts wrap Radix's own content in
 * {@link withCursorReturn}. It stays out of the way when something else has the focus by then:
 * the person clicked into another place, or the overlay led there.
 */

/** Fields a person types in. */
export const TYPING = 'textarea, [contenteditable="true"], input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="button"])';
/** A menu or dialog that closes by itself. The sidebar drawer stays in the page. */
export const LAYER = '[role="menu"], [role="dialog"]:not([data-sidebar-drawer])';

/** One end of the selection. It can go over more than one block, each with its own text. */
type End = [text: HTMLElement, offset: number];
interface Place {
  el: HTMLElement;
  /** The selection as it stood, for editable text; a field keeps its own. */
  nodes: [Node, number, Node, number] | null;
  ends?: [anchor: End, head: End];
  /** How many overlays were open. */
  depth: number;
  /** A touch, with no keyboard on the screen. The focus in a text would bring it up. */
  quiet: boolean;
}
interface Opened {
  place: Place | null;
  /** Opened with the pointer. */
  quiet: boolean;
}

/** How the editor counts characters in its text. It says so itself, as these parts don't load it. */
let editorText: {domToOffset: typeof domToOffset; offsetToDom: typeof offsetToDom} | null = null;
export function setEditorText(functions: typeof editorText): void {
  editorText = functions;
}

const opened: Opened[] = [];
/** What had the focus at the last key or press. A press on a button takes it from the text. */
let last: Place | null = null;
let touch = false;

/** Whether an on-screen keyboard covers a part of the window. */
function keyboardUp(): boolean {
  const view = window.visualViewport;
  return !!view && window.innerHeight - view.height * view.scale > 40;
}

function here(): Place | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || el === document.body) return null;
  const now = el.isContentEditable ? document.getSelection() : null;
  return {
    el, depth: opened.length, quiet: touch && el.matches(TYPING) && !keyboardUp(),
    nodes: now?.anchorNode && now.focusNode ? [now.anchorNode, now.anchorOffset, now.focusNode, now.focusOffset] : null,
  };
}

function note(event: Event): void {
  touch = 'pointerType' in event && event.pointerType === 'touch';
  const now = here();
  if (now && (now.el.matches(TYPING) || !now.el.closest(LAYER))) last = now;
  // On a row of a menu, `last` stays: a dialog that the row opens goes back there too.
  else if (!(event.target instanceof Element && event.target.closest(LAYER))) last = null;
}
if (!__OB_SAFE_EXPORT_VIEWER__ && typeof window !== 'undefined') {
  window.addEventListener('pointerdown', note, true);
  window.addEventListener('keydown', note, true);
}

/** The overlay on its way leads to a place in the same page, so it doesn't give the cursor back. */
export function forgetCursor(): void {
  last = null;
  for (const one of opened) one.place = null;
}

function endAt(node: Node, offset: number): End | null {
  const text = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[contenteditable="true"]');
  const at = text && editorText ? editorText.domToOffset(text, node, offset) : null;
  return text && at !== null ? [text, at] : null;
}

function open(): Opened {
  const now = here();
  const place = now?.el.matches(TYPING) && (!now.el.closest(LAYER) || now.el === last?.el) ? now : last;
  // The text can be drawn again while the overlay is open, so nodes won't do.
  if (place?.nodes && !place.ends) {
    const [anchorNode, anchorOffset, headNode, headOffset] = place.nodes;
    const anchor = endAt(anchorNode, anchorOffset);
    const head = endAt(headNode, headOffset);
    if (anchor && head) place.ends = [anchor, head];
  }
  const entry = {place, quiet: overlayOpens()};
  opened.push(entry);
  return entry;
}

function restore({el, ends}: Place): void {
  giveFocus(el);
  if (!editorText || !ends?.every(([text]) => text.isConnected)) return;
  const [anchor, head] = ends.map(([text, offset]) => editorText!.offsetToDom(text, offset));
  document.getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
}

function close(entry: Opened, event: Event, own: ((event: Event) => void) | undefined, dialog: boolean): void {
  const layer = event.target as HTMLElement;
  // A field in this overlay is gone with it. What was opened from there goes back further.
  for (const one of opened) if (one.place && layer.contains(one.place.el)) one.place = entry.place;
  if (last && layer.contains(last.el)) last = entry.place;

  const before = document.activeElement;
  const elsewhere = before && before !== document.body && before.getAttribute('aria-controls') !== layer.id;
  if (!elsewhere) focusGoesBack(entry.quiet);
  own?.(event);
  const now = document.activeElement;
  if (elsewhere) return event.preventDefault();
  if (now !== before ? now?.matches(TYPING) : event.defaultPrevented) return; // the overlay's owner decided
  const {place} = entry;
  if (!place?.el.isConnected || place.quiet || opened.length > place.depth) return;
  // Radix knows a menu's own button. A dialog often has none, so this returns to any control.
  if (!place.el.matches(TYPING) && (!dialog || event.defaultPrevented)) return;
  event.preventDefault();
  restore(place);
}

/** Notes where the cursor is as the overlay appears, before the overlay takes the focus. */
function useMark(entry: RefObject<Opened | null>): void {
  useLayoutEffect(() => {
    const mine = entry.current = open();
    return () => void opened.splice(opened.indexOf(mine), 1);
  }, [entry]);
}
function Mark({entry}: {entry: RefObject<Opened | null>}) {
  useMark(entry);
  return null;
}

/** The same for a dialog that is open as long as it is there. */
export function useCursorReturn() {
  const entry = useRef<Opened | null>(null);
  useMark(entry);
  return {onCloseAutoFocus: (event: Event) => { if (entry.current) close(entry.current, event, undefined, true); }};
}

interface ContentProps {children?: ReactNode; onCloseAutoFocus?: (event: Event) => void}

/** `dialog` is for overlays without a button of their own. */
export function withCursorReturn<P extends ContentProps>(Content: ComponentType<P>, dialog = false) {
  return forwardRef<HTMLDivElement, P>(function CursorReturn(props, ref) {
    const entry = useRef<Opened | null>(null);
    return (
      <Content
        {...props as P}
        ref={ref}
        onCloseAutoFocus={(event: Event) => {
          if (entry.current) close(entry.current, event, props.onCloseAutoFocus, dialog);
          else props.onCloseAutoFocus?.(event);
        }}
      >
        <Mark entry={entry} />
        {props.children}
      </Content>
    );
  }) as unknown as ComponentType<P>;
}
