import React from 'react';
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from '@/components/ui/tooltip';

/** How long the pointer or the keyboard rests on a cell before its tooltip shows. */
const REST = 600;
/** Focus that follows a press this closely came from the press, not from the keyboard. */
const PRESS = 500;

/** Someone who last typed this recently is still typing. */
const TYPING = 1500;

/** Everything in a cell that can hide part of its text. A date field always has the room it needs. */
const TEXT = '.ob-cell-scroll, .truncate, input:not([type="checkbox"], [type^="date"])';
/** A menu, a panel or a row's hover card. The tooltip itself never has this state. */
const OPEN_PANEL = '[data-radix-popper-content-wrapper] > [data-state="open"]';

const textOf = (el: Element): string =>
  (el instanceof HTMLInputElement ? el.value : el.textContent ?? '').trim();

/** Whether some of an element's text is out of sight. A link's field keeps blank room after its text, which may go. */
function isCut(el: Element): boolean {
  const over = el.scrollWidth - el.clientWidth;
  if (over <= 0) return false;
  const field = el.querySelector(':scope > div > input');
  return !field || over > parseFloat(getComputedStyle(field).paddingRight || '0');
}

/** The whole text of a cell that shows only part of it, one value to a line. Empty when it all fits. */
function hiddenText(cell: Element): {text: string; from: Element} | null {
  const cut = [...cell.querySelectorAll(TEXT)].filter(isCut);
  if (cut.length === 0) return null;
  const line = cell.querySelector('.ob-cell-scroll');
  const value = line?.firstElementChild;
  let parts: Element[] = cut;
  if (line && value) {
    const field = value.matches('input') ? value : value.querySelector('input');
    // Names inside a value come without its buttons and icon.
    const values = [...value.children].map((el) => el.querySelector('.truncate') ?? el).filter(textOf);
    parts = field ? [field] : values.length > 0 ? values : [value];
  }
  const text = parts.map(textOf).filter(Boolean).join('\n');
  return text ? {text, from: line ?? cut[0]} : null;
}

interface Tip {
  text: string;
  /** The part of the cell on show. */
  box: {left: number; top: number; width: number; height: number};
}

/**
 * Shows the full text of whichever cell or heading is cut off, after a rest with the
 * mouse or the keyboard. There is one for the whole table: it listens on the table
 * itself and measures a cell only once someone has rested on it, so rows cost nothing.
 * lib/tableCells.css has the look.
 */
export const CutOffTip: React.FC<{table: React.RefObject<HTMLTableElement | null>}> = ({table}) => {
  const [tip, setTip] = React.useState<Tip | null>(null);
  const [open, setOpen] = React.useState(false);
  const dismiss = React.useRef(() => {});

  React.useEffect(() => {
    const root = table.current;
    if (!root) return;
    let timer = 0;
    let cell: Element | null = null;
    let target: Element = root;
    let pressedAt = -Infinity;
    let typedAt = -Infinity;
    let titled: {el: Element; title: string} | null = null;

    // Leaves the cell marked as seen, so the tooltip stays away until the pointer or focus moves on.
    const hide = (): void => {
      window.clearTimeout(timer);
      window.removeEventListener('scroll', hide, true);
      titled?.el.setAttribute('title', titled.title);
      titled = null;
      setOpen(false);
    };
    const leave = (): void => {
      hide();
      cell = null;
    };
    const show = (byMouse: boolean): void => {
      if (!cell?.isConnected || document.querySelector(OPEN_PANEL)) return;
      // The pointer is often left on a cell while someone types, there or in another one.
      if (performance.now() - typedAt < TYPING || (byMouse && cell.querySelector('input:not([type="checkbox"]):focus'))) return;
      const line = cell.querySelector('.ob-cell-scroll');
      // A button beside a value has a name of its own, and a linked row has its hover card.
      const control = target.closest('button, a, span[aria-haspopup="dialog"]');
      const named = !!control && (control.matches('.truncate') || !!control.querySelector('.truncate'));
      const ofValue = !control || (byMouse
        ? control.parentElement === line || (named && !control.matches('span'))
        : line?.contains(control) || named);
      const hidden = ofValue ? hiddenText(cell) : null;
      if (!hidden) return;
      const part = hidden.from.getBoundingClientRect();
      const frame = (root.parentElement ?? root).getBoundingClientRect();
      const left = Math.max(part.left, frame.left);
      const el = target.closest('[title]');
      if (el && cell.contains(el)) {
        // The browser would add a second tooltip.
        titled = {el, title: el.getAttribute('title')!};
        el.removeAttribute('title');
      }
      setTip({text: hidden.text, box: {left, top: part.top, width: Math.max(0, Math.min(part.right, frame.right) - left), height: part.height}});
      setOpen(true);
      window.addEventListener('scroll', hide, true);
    };
    const rest = (el: Element, byMouse: boolean): void => {
      target = el;
      const next = el.closest('td, th');
      if (next === cell) return;
      leave();
      cell = next;
      if (cell) timer = window.setTimeout(show, REST, byMouse);
    };

    const listeners: [string, (e: Event) => void][] = [
      ['pointerover', (e) => {
        const {pointerType, buttons} = e as PointerEvent;
        if (pointerType === 'mouse' && !buttons) rest(e.target as Element, true);
      }],
      ['pointerleave', (e) => { if (e.target === root) leave(); }],
      ['pointerdown', () => {
        pressedAt = performance.now();
        hide();
      }],
      ['pointerup', () => { pressedAt = performance.now(); }],
      ['focusin', (e) => {
        const el = e.target as Element;
        if (performance.now() - pressedAt > PRESS && el.matches(':focus-visible')) rest(el, false);
      }],
      ['focusout', (e) => {
        if (!root.contains((e as FocusEvent).relatedTarget as Node | null)) leave();
      }],
      ['keydown', (e) => { if ((e as KeyboardEvent).key !== 'Tab') hide(); }],
      ['input', () => { typedAt = performance.now(); }],
      ['dragstart', hide],
    ];
    listeners.forEach(([name, run]) => root.addEventListener(name, run, true));
    dismiss.current = hide;
    return () => {
      leave();
      listeners.forEach(([name, run]) => root.removeEventListener(name, run, true));
    };
  }, [table]);

  if (!tip) return null;
  return (
    <TooltipProvider>
      <Tooltip open={open} onOpenChange={(next) => !next && dismiss.current()}>
        <TooltipTrigger asChild>
          <span aria-hidden className="pointer-events-none fixed" style={tip.box} />
        </TooltipTrigger>
        <TooltipContent align="start" sideOffset={4} collisionPadding={8} className="ob-cut-off-tip pointer-events-none">
          <p>{tip.text}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};
