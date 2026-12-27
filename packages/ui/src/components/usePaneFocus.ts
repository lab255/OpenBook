import {useEffect, useRef, type RefObject} from 'react';
import {touchPointer} from '@/components/ui/dialog-focus';
import {isComposing} from '@/lib/composing';

const OPEN_DRAWER = '[data-sidebar-drawer][role="dialog"]';
/** A menu or dialog that closes by itself. The sidebar drawer stays in the page. */
const LAYER = '[role="menu"], [role="dialog"]:not([data-sidebar-drawer])';
const TYPING = 'textarea, [contenteditable="true"], input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="button"])';

const layerOf = (element: Element | null) => element?.closest(LAYER) ?? null;

/** Text that closing the pane would lose: a comment or a form not sent yet. */
const hasUnsent = (pane: HTMLElement) => !!pane.querySelector('[data-unsent]')
  || [...pane.querySelectorAll('form :is(input, textarea)')].some((field) => field.matches(TYPING) && (field as HTMLInputElement).value.trim());

/**
 * Focus and Escape for a side pane that covers the page in a narrow window. Focus can't stay
 * in the hidden page, so it moves into the pane, and goes back once the pane closes. Escape
 * closes the pane, after anything open inside it.
 */
export function usePaneFocus({paneRef, splitOpen, covering, contents, closeSplit}: {
  paneRef: RefObject<HTMLElement | null>;
  splitOpen: boolean;
  covering: boolean;
  contents: string | null | undefined;
  closeSplit: () => void;
}) {
  const opener = useRef<Element | null>(null);

  // What in the page had focus last, before the pane or a dialog, such as the command
  // palette, took it. A pane can put focus in a field of its own as it opens.
  const outside = useRef<Element | null>(null);
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const from = event.relatedTarget as Element | null;
      const inPage = (element: Element | null) => !layerOf(element) && !element?.closest('[data-split-pane]');
      if (!inPage(event.target as Element) && inPage(from)) outside.current = from;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  useEffect(() => {
    const pane = paneRef.current;
    if (!covering || !pane) return;
    const enter = () => {
      if (!pane.contains(document.activeElement)) pane.focus({preventScroll: true});
    };
    const active = document.activeElement;
    const layer = layerOf(active);
    if (!layer) {
      opener.current ??= (pane.contains(active) ? outside.current : active) ?? document.body;
      enter();
      return;
    }
    const button = layer.matches('[role="menu"]') && document.getElementById(layer.getAttribute('aria-labelledby') ?? '');
    opener.current ??= button || outside.current || document.body;
    // A closing menu keeps focus until it is gone, then offers it to its own button.
    let timer: number | undefined;
    const closed = new MutationObserver(() => {
      if (layer.isConnected) return;
      closed.disconnect();
      timer = window.setTimeout(enter);
    });
    closed.observe(document.body, {childList: true});
    return () => {
      closed.disconnect();
      window.clearTimeout(timer);
    };
  }, [contents, covering, paneRef]);

  // Back to the button that opened the pane, or its menu. Failing that, or where a text
  // field would bring up the keyboard, to the page itself, so Tab carries on from there.
  useEffect(() => {
    if (!splitOpen) return;
    return () => {
      const from = opener.current;
      opener.current = null;
      if (!from || document.activeElement !== document.body) return;
      if (from instanceof HTMLButtonElement ? !from.closest('[data-sidebar-drawer]') : from !== document.body && !touchPointer()) {
        (from as HTMLElement).focus({preventScroll: true});
      }
      if (document.activeElement === document.body) document.querySelector('main')?.focus({preventScroll: true});
    };
  }, [splitOpen]);

  useEffect(() => {
    if (!covering) return;
    // Menus, dialogs and editor popups mark the Escape they use. These don't, and are gone
    // by the time the event has been through the page, so look first.
    let taken = false;
    const look = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        taken = isComposing(event) || !!document.querySelector(OPEN_DRAWER) || !!paneRef.current?.querySelector('.obe-row-selected');
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const pane = paneRef.current;
      const target = event.target as HTMLElement;
      if (event.key !== 'Escape' || event.defaultPrevented || taken || !pane) return;
      if (target !== document.body && !pane.contains(target)) return;
      if (target.matches(TYPING)) {
        // Only leaves the field, unless the field has closed itself.
        window.setTimeout(() => {
          if (document.activeElement === target) pane.focus({preventScroll: true});
        });
      } else if (!hasUnsent(pane)) {
        closeSplit();
      }
    };
    window.addEventListener('keydown', look, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', look, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [closeSplit, covering, paneRef]);
}
