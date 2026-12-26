import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {CellLine, useRowsInView, useTapMenus} from '../CellLine';

const Table = () => (
  <table {...useTapMenus()}>
    <tbody>
      <tr>
        <td>
          <DropdownMenu>
            <DropdownMenuTrigger>Tags</DropdownMenuTrigger>
            <DropdownMenuContent><DropdownMenuItem>Research</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>
        </td>
      </tr>
    </tbody>
  </table>
);

describe('cell menus in a table', () => {
  afterEach(cleanup);

  it('waits for the tap on touch, so a swipe can scroll', () => {
    render(<Table />);
    const button = screen.getByRole('button', {name: 'Tags'});
    fireEvent.pointerDown(button, {button: 0, pointerType: 'touch'});
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(button);
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('opens on press with a mouse, and the click leaves it open', () => {
    render(<Table />);
    const button = screen.getByRole('button', {name: 'Tags'});
    fireEvent.pointerDown(button, {button: 0, pointerType: 'mouse'});
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.click(button);
    expect(screen.getByRole('menu')).toBeTruthy();
  });
});

describe('where a cell scrolls', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('goes back to its start when the pointer or focus leaves, but not while it is edited', () => {
    render(<CellLine type="text"><input aria-label="Notes" /></CellLine>);
    const input = screen.getByRole('textbox');
    const line = input.parentElement!;
    line.scrollLeft = 50;
    fireEvent.pointerOut(line, {pointerType: 'touch'});
    expect(line.scrollLeft).toBe(50);
    fireEvent.pointerOut(line, {pointerType: 'mouse'});
    expect(line.scrollLeft).toBe(0);
    input.focus();
    line.scrollLeft = 50;
    fireEvent.pointerOut(line, {pointerType: 'mouse'});
    expect(line.scrollLeft).toBe(50);
    fireEvent.blur(input);
    expect(line.scrollLeft).toBe(0);
  });

  it('scrolls under a mouse once it rests on a value that is cut off', () => {
    vi.useFakeTimers();
    render(<CellLine type="text"><span>Notes</span></CellLine>);
    const line = screen.getByText('Notes').parentElement!;
    let width = 300;
    Object.defineProperties(line, {scrollWidth: {get: () => width}, clientWidth: {get: () => 100}});
    let hovered = true;
    vi.spyOn(line, 'matches').mockImplementation(() => hovered);
    const over = () => line.hasAttribute('data-over');
    const enter = (pointerType = 'mouse') => fireEvent.pointerOver(line, {pointerType});
    const leave = () => fireEvent.pointerOut(line, {pointerType: 'mouse'});
    enter();
    leave();
    vi.advanceTimersByTime(200);
    expect(over()).toBe(false);
    enter();
    vi.advanceTimersByTime(200);
    expect(over()).toBe(true);
    leave();
    expect(over()).toBe(false);
    enter('touch');
    vi.advanceTimersByTime(200);
    expect(over()).toBe(false);
    // The pointer is in a menu the cell opened, not on the cell.
    hovered = false;
    enter();
    vi.advanceTimersByTime(200);
    expect(over()).toBe(false);
    hovered = true;
    width = 100;
    enter();
    vi.advanceTimersByTime(200);
    expect(over()).toBe(false);
  });

  it('starts again when the keyboard comes back, and shows the control it lands on', () => {
    render(<CellLine type="files"><div><button>Remove</button></div></CellLine>);
    const button = screen.getByRole('button');
    const line = button.closest('.ob-cell-scroll')!;
    button.scrollIntoView = vi.fn();
    line.scrollLeft = 50;
    fireEvent.focus(button);
    expect(line.scrollLeft).toBe(0);
    expect(button.scrollIntoView).toHaveBeenCalled();
  });

  const Rows = () => <table ref={useRowsInView()}><tbody><tr data-row-anchor="a"><td /></tr></tbody></table>;
  const setup = (coarse: boolean) => {
    vi.useFakeTimers();
    let report: IntersectionObserverCallback | undefined;
    vi.stubGlobal('matchMedia', () => ({matches: coarse}));
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) { report = callback; }
      observe() {}
      disconnect() {}
    });
    render(<Rows />);
    const row = screen.getByRole('row');
    return {row, see: (isIntersecting: boolean) => report?.([{target: row, isIntersecting}] as unknown as IntersectionObserverEntry[], {} as IntersectionObserver)};
  };

  it('marks the rows in view on a touch screen once scrolling rests', () => {
    const {row, see} = setup(true);
    see(true);
    expect(row.hasAttribute('data-in-view')).toBe(false);
    vi.advanceTimersByTime(200);
    expect(row.hasAttribute('data-in-view')).toBe(true);
    see(false);
    vi.advanceTimersByTime(200);
    expect(row.hasAttribute('data-in-view')).toBe(false);
  });

  it('marks nothing with a mouse', () => {
    const {row, see} = setup(false);
    see(true);
    vi.advanceTimersByTime(200);
    expect(row.hasAttribute('data-in-view')).toBe(false);
  });
});
