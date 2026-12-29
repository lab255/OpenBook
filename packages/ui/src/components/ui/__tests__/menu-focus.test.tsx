import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger} from '../context-menu';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '../dropdown-menu';

afterEach(cleanup);

it('hands off at dropdown close and respects a cancelled selection', async () => {
  const rename = vi.fn();
  const restore = vi.fn();
  const select = vi.fn<(event: Event) => void>().mockImplementationOnce((e) => e.preventDefault());
  render(
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
      <DropdownMenuContent onCloseAutoFocus={restore}>
        <DropdownMenuItem onSelect={select} onSelectAfterClose={rename}>Rename</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  fireEvent.click(screen.getByText('Rename'));
  expect(screen.getByRole('menu').dataset.state).toBe('open');
  fireEvent.click(screen.getByText('Rename'));
  expect(rename).not.toHaveBeenCalled();
  await waitFor(() => expect(rename).toHaveBeenCalledOnce());
  expect(screen.queryByRole('menu')).toBeNull();
  expect(restore).not.toHaveBeenCalled();
});

it.each(['Escape', 'Copy'])('cancels the handoff on reopen followed by %s', async (action) => {
  const rename = vi.fn();
  const restore = vi.fn();
  render(
    <ContextMenu>
      <style>{'[role="menu"][data-state="closed"] { animation-name: fadeOut; }'}</style>
      <ContextMenuTrigger>Actions</ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={restore}>
        <ContextMenuItem onSelectAfterClose={rename}>Rename</ContextMenuItem>
        <ContextMenuItem>Copy</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>,
  );
  const trigger = screen.getByText('Actions');
  fireEvent.contextMenu(trigger);
  const menu = screen.getByRole('menu');
  fireEvent.click(screen.getByText('Rename'));
  expect(menu.isConnected).toBe(true);
  expect(menu.dataset.state).toBe('closed');
  fireEvent.contextMenu(trigger);
  expect(screen.getByRole('menu')).toBe(menu);
  expect(menu.dataset.state).toBe('open');
  if (action === 'Escape') fireEvent.keyDown(menu, {key: 'Escape'});
  else fireEvent.click(screen.getByText('Copy'));
  fireEvent.animationEnd(menu, {animationName: 'fadeOut'});
  await waitFor(() => expect(restore).toHaveBeenCalledOnce());
  expect(rename).not.toHaveBeenCalled();
});

it.each(['mouse', 'touch'])('opens again when its button is pressed while it still fades out (%s)', async (pointerType) => {
  const change = vi.fn();
  render(
    <DropdownMenu onOpenChange={change}>
      <style>{'[role="menu"][data-state="closed"] { animation-name: fadeOut; }'}</style>
      <DropdownMenuTrigger>Account</DropdownMenuTrigger>
      <DropdownMenuContent><DropdownMenuItem>Switch</DropdownMenuItem></DropdownMenuContent>
    </DropdownMenu>,
  );
  const trigger = screen.getByText('Account');
  const press = () => {
    fireEvent.pointerDown(trigger, {button: 0, pointerType});
    fireEvent.click(trigger);
  };
  press();
  const menu = screen.getByRole('menu');
  await new Promise((done) => setTimeout(done)); // from here on it hears presses outside
  fireEvent.click(screen.getByText('Switch'));
  expect(menu.dataset.state).toBe('closed');
  expect(menu.isConnected).toBe(true);
  press();
  expect(menu.dataset.state).toBe('open');
  expect(change.mock.calls).toEqual([[true], [false], [true]]);

  // A press anywhere else still closes it.
  fireEvent.pointerDown(document.body, {button: 0, pointerType});
  fireEvent.click(document.body);
  expect(menu.dataset.state).toBe('closed');
});
