import {useRef} from 'react';
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {CutOffTip} from '../CutOffTip';

const Table = () => {
  const table = useRef<HTMLTableElement>(null);
  return (
    <div>
      <table ref={table}>
        <tbody>
          <tr>
            <td data-testid="tags"><div className="ob-cell-scroll" data-wide><button><span>Research</span><span>Customer interviews</span></button></div></td>
            <td data-testid="notes"><div className="ob-cell-scroll" data-wide><input defaultValue="A long note" /></div></td>
            <td data-testid="short"><div className="ob-cell-scroll"><button><span>Fits</span></button></div></td>
          </tr>
        </tbody>
      </table>
      <CutOffTip table={table} />
    </div>
  );
};

const tip = () => screen.queryByRole('tooltip')?.textContent;
const over = (id: string, pointerType = 'mouse') => fireEvent.pointerOver(screen.getByTestId(id).querySelector('button, input')!, {pointerType});
const rest = () => act(() => vi.advanceTimersByTime(700));

describe('the full value of a cut-off cell', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    render(<Table />);
    document.querySelectorAll('[data-wide]').forEach((el) => Object.defineProperty(el, 'scrollWidth', {value: 300}));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('shows one value to a line after a rest, until the pointer leaves', () => {
    over('tags');
    expect(tip()).toBeUndefined();
    rest();
    expect(tip()).toBe('Research\nCustomer interviews');
    over('short');
    rest();
    expect(tip()).toBeUndefined();
  });

  it('shows for the keyboard, and goes when typing starts', () => {
    const input = screen.getByRole('textbox');
    act(() => input.focus());
    rest();
    expect(tip()).toBe('A long note');
    fireEvent.keyDown(input, {key: 'a'});
    rest();
    expect(tip()).toBeUndefined();
  });

  const edit = () => {
    const input = screen.getByRole('textbox');
    fireEvent.pointerDown(input);
    act(() => input.focus());
    return input;
  };

  it('shows while a field elsewhere only has focus', () => {
    edit();
    over('tags');
    rest();
    expect(tip()).toBe('Research\nCustomer interviews');
  });

  it.each([
    ['a finger', () => over('tags', 'touch')],
    ['a press, which may start a drag or open a menu', () => {
      over('tags');
      fireEvent.pointerDown(screen.getByText('Research'));
    }],
    ['the field being edited', () => {
      edit();
      over('notes');
    }],
    ['someone typing in another cell', () => {
      fireEvent.input(edit());
      over('tags');
    }],
  ])('stays away for %s', (_, start) => {
    start();
    rest();
    expect(tip()).toBeUndefined();
  });
});
