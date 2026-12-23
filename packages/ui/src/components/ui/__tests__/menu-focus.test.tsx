import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {withMenuFocus, withMenuSelect, type MenuSelection} from '../menu-focus';

afterEach(cleanup);

// Drive the two Radix events independently, including a close with no selection.
const Content = withMenuFocus(({children, onCloseAutoFocus}: {
  children?: React.ReactNode;
  onCloseAutoFocus?: (event: Event) => void;
}) => <div onBlur={(e) => onCloseAutoFocus?.(e.nativeEvent)}>{children}</div>);
const Item = withMenuSelect<HTMLButtonElement, MenuSelection>(({onSelect}) =>
  <button onClick={(e) => onSelect?.(e.nativeEvent)}>Rename</button>);

it('hands off once at close and leaves unselected and cancelled closes alone', () => {
  const open = vi.fn();
  const restore = vi.fn();
  const select = vi.fn<(event: Event) => void>();
  render(<Content onCloseAutoFocus={restore}><Item onSelect={select} onSelectAfterClose={open} /></Content>);
  const button = screen.getByRole('button');
  fireEvent.click(button);
  expect(open).not.toHaveBeenCalled();
  const close = () => fireEvent.focusOut(button, {cancelable: true});
  expect(close()).toBe(false);
  expect(open).toHaveBeenCalledOnce();
  expect(restore).not.toHaveBeenCalled();
  expect(close()).toBe(true);
  select.mockImplementationOnce((event) => event.preventDefault());
  fireEvent.click(button);
  expect(close()).toBe(true);
  expect(restore).toHaveBeenCalledTimes(2);
  expect(open).toHaveBeenCalledOnce();
});
