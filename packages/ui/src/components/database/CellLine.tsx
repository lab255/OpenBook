import React from 'react';
import type {DatabasePropertyType} from '@book.dev/sdk';

/** Types whose value can be longer than its column. The rest already fit on a line. */
const KINDS: Partial<Record<DatabasePropertyType, 'values' | 'text' | 'link' | 'date'>> = {
  multi_select: 'values',
  relation: 'values',
  dependency: 'values',
  files: 'values',
  status: 'values',
  formula: 'values',
  rollup: 'values',
  expr: 'values',
  created_time: 'values',
  last_edited_time: 'values',
  text: 'text',
  person: 'text',
  url: 'link',
  email: 'link',
  phone: 'link',
  date: 'date',
};

/** The value of a text field. A field can't wrap, so on paper this prints in its place (see lib/print.css). */
export const printedText = (type: DatabasePropertyType, value: unknown): string | undefined =>
  (KINDS[type] === 'text' || KINDS[type] === 'link') && value != null ? String(value) : undefined;

/** Back to the start of the value, unless the cell is being edited. */
const rewind = (e: React.PointerEvent): void => {
  if (e.pointerType === 'mouse' && !e.currentTarget.contains(document.activeElement)) e.currentTarget.scrollLeft = 0;
};

/** How long the pointer rests on a cell before the cell can scroll. */
const REST = 60;

/** Keeps a table cell on one line and scrolls it sideways. lib/tableCells.css has the look. */
export const CellLine: React.FC<{type: DatabasePropertyType; children: React.ReactNode}> = ({type, children}) => {
  const kind = KINDS[type];
  const resting = React.useRef(0);
  React.useEffect(() => () => window.clearTimeout(resting.current), []);
  if (!kind) return <>{children}</>;
  return (
    <div className="ob-cell-line" data-cell={kind}>
      <div
        className="ob-cell-scroll"
        onPointerEnter={(e) => {
          rewind(e);
          if (e.pointerType !== 'mouse') return;
          // Turning a cell into a scroller repaints the table, so a pointer passing by doesn't.
          const cell = e.currentTarget;
          window.clearTimeout(resting.current);
          resting.current = window.setTimeout(() => {
            // React also reports the pointer here while it is in a menu the cell opened.
            if (!cell.matches(':hover') || cell.scrollWidth <= cell.clientWidth) return;
            cell.toggleAttribute('data-over', true);
            if (!cell.contains(document.activeElement)) cell.scrollLeft = 0;
          }, REST);
        }}
        onPointerLeave={(e) => {
          rewind(e);
          window.clearTimeout(resting.current);
          e.currentTarget.removeAttribute('data-over');
        }}
        onFocus={(e) => {
          // A cell that stops being a scroller remembers its place for the next time it is one.
          // Text follows its caret. Under the pointer the place stays, so a click lands on what was there.
          if (e.currentTarget.contains(e.relatedTarget) || e.currentTarget.matches(':hover') || e.target instanceof HTMLInputElement) return;
          e.currentTarget.scrollLeft = 0;
          e.target.scrollIntoView({block: 'nearest', inline: 'nearest'});
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.scrollLeft = 0;
        }}
      >
        {children}
      </div>
    </div>
  );
};

/**
 * Marks the rows in view on a touch screen, where a cell has to be able to scroll
 * before a finger lands on it. A mouse or the keyboard picks one cell at a time.
 * It waits for the page to come to rest, as each change lays the table out again.
 */
export function useRowsInView(): React.RefObject<HTMLTableElement | null> {
  const table = React.useRef<HTMLTableElement>(null);
  const observer = React.useRef<IntersectionObserver | null>(null);
  const moved = React.useRef(new Map<Element, boolean>());
  const rest = React.useRef(0);
  React.useEffect(() => {
    if (!window.matchMedia?.('(any-pointer: coarse)').matches) return;
    observer.current ??= new IntersectionObserver((entries) => {
      for (const {target, isIntersecting} of entries) moved.current.set(target, isIntersecting);
      window.clearTimeout(rest.current);
      rest.current = window.setTimeout(() => {
        moved.current.forEach((inView, row) => row.toggleAttribute('data-in-view', inView));
        moved.current.clear();
      }, 150);
    });
    // Rows come and go with every change. Watching one again does nothing.
    table.current?.querySelectorAll('tr[data-row-anchor]').forEach((row) => observer.current!.observe(row));
  });
  React.useEffect(() => () => {
    window.clearTimeout(rest.current);
    observer.current?.disconnect();
    observer.current = null;
  }, []);
  return table;
}

const cellMenu = (target: EventTarget): Element | null =>
  target instanceof Element ? target.closest('td [aria-haspopup="menu"]') : null;

/**
 * Menu buttons open as soon as they are pressed, so a finger that landed on one to
 * scroll opened it instead. Spread on the table, this waits for the tap. A mouse
 * still opens them on press.
 */
export function useTapMenus(): Pick<React.HTMLAttributes<HTMLElement>, 'onPointerDownCapture' | 'onClickCapture'> {
  const pressed = React.useRef<Element | null>(null);
  return {
    onPointerDownCapture: (e) => {
      pressed.current = e.pointerType === 'mouse' ? null : cellMenu(e.target);
      if (pressed.current) e.preventDefault();
    },
    onClickCapture: (e) => {
      const button = cellMenu(e.target);
      if (button && button === pressed.current) {
        button.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, cancelable: true, button: 0, pointerType: 'mouse'}));
      }
      pressed.current = null;
    },
  };
}
