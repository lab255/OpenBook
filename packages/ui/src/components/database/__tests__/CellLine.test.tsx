import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it} from 'vitest';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {useTapMenus} from '../CellLine';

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
