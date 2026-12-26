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

/** Keeps a table cell on one line and scrolls it sideways. lib/tableCells.css has the look. */
export const CellLine: React.FC<{type: DatabasePropertyType; children: React.ReactNode}> = ({type, children}) => {
  const kind = KINDS[type];
  if (!kind) return <>{children}</>;
  return (
    <div className="ob-cell-line" data-cell={kind}>
      <div
        className="ob-cell-scroll"
        onBlur={(e) => {
          // A text field goes back to its start when you leave it, so the cell does too.
          if (e.target instanceof HTMLInputElement) e.currentTarget.scrollLeft = 0;
        }}
      >
        {children}
      </div>
    </div>
  );
};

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
