import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it} from 'vitest';
import {ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger} from '../context-menu';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '../dropdown-menu';

afterEach(() => cleanup());

const menus = {
  context: (
    <ContextMenu>
      <ContextMenuTrigger>target</ContextMenuTrigger>
      <ContextMenuContent><ContextMenuItem>Action</ContextMenuItem></ContextMenuContent>
    </ContextMenu>
  ),
  dropdown: (
    <DropdownMenu open>
      <DropdownMenuTrigger>target</DropdownMenuTrigger>
      <DropdownMenuContent><DropdownMenuItem>Action</DropdownMenuItem></DropdownMenuContent>
    </DropdownMenu>
  ),
};

/** Owner ruling 2026-12-22: one row height and one text size, with no density setting. */
describe.each(['context', 'dropdown'] as const)('%s menu', (family) => {
  it('has 28px rows with 14px text', async () => {
    render(menus[family]);
    await act(async () => { if (family === 'context') fireEvent.contextMenu(screen.getByText('target')); });
    expect(screen.getByRole('menu').classList).toContain('p-1');
    const row = screen.getByRole('menuitem').classList;
    for (const name of ['min-h-control-sm', 'py-1.5', 'text-sm']) expect(row).toContain(name);
  });
});
