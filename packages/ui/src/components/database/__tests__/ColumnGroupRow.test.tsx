import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {ColumnGroupRow} from '../columnGroups';

vi.mock('@/providers', async () => {
  const {t} = await import('@/i18n');
  return {useTranslation: () => ({t})};
});

const row = (name: string, on: {onRename: () => void; onDelete: () => void}) => (
  <table><thead><ColumnGroupRow bands={[{key: 'g:0', group: {id: 'g', name}, span: 1, foldedCount: 0, lastId: 'a'}]} onToggle={vi.fn()} {...on} /></thead></table>
);

describe('the menu of a group name', () => {
  afterEach(cleanup);
  const setup = () => {
    const on = {onRename: vi.fn(), onDelete: vi.fn()};
    const {rerender} = render(row('Planning', on));
    fireEvent.contextMenu(screen.getByRole('button', {name: 'Planning'}));
    const rename = async () => {
      fireEvent.click(screen.getByRole('menuitem', {name: 'Rename group'}));
      return waitFor(() => screen.getByRole<HTMLInputElement>('textbox', {name: 'Group name'}));
    };
    return {on, rename, rerender};
  };

  it('renames in place and returns to the name', async () => {
    const {on, rename} = setup();
    const input = await rename();
    fireEvent.change(input, {target: {value: 'Details'}});
    // Left alone, the same Enter would press the name and fold the group.
    expect(fireEvent.keyDown(input, {key: 'Enter'})).toBe(false);
    expect(on.onRename).toHaveBeenCalledWith('g', 'Details');
    expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Planning'}));
  });

  it('never undoes a rename made elsewhere while the field was open', async () => {
    const {on, rename, rerender} = setup();
    const input = await rename();
    rerender(row('Shared', on));
    fireEvent.blur(input);
    expect(on.onRename).not.toHaveBeenCalled();
  });

  it('deletes the group', () => {
    const {on} = setup();
    fireEvent.click(screen.getByRole('menuitem', {name: 'Delete group, keep properties'}));
    expect(on.onDelete).toHaveBeenCalledWith('g');
  });
});
