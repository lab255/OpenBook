import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {cleanup, createEvent, fireEvent, render, screen} from '@testing-library/react';
import {ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger} from '../context-menu';

vi.mock('@/providers', () => ({useTranslation: () => ({t: (key: string) => key})}));

const pick = vi.fn();
const colour = vi.fn();
const phone = (touch: boolean) => {
  vi.stubGlobal('innerWidth', 320);
  vi.stubGlobal('matchMedia', (query: string) => ({matches: touch && query === '(pointer: coarse)', addEventListener: vi.fn(), removeEventListener: vi.fn()}));
};
const menu = () => {
  render(
    <ContextMenu>
      <ContextMenuTrigger>Page</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={pick}>Copy</ContextMenuItem>
        <ContextMenuSub>
          <ContextMenuSubTrigger><svg />Colour</ContextMenuSubTrigger>
          <ContextMenuSubContent className="w-40 p-2">
            <ContextMenuItem onSelect={colour}>Red</ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSub>
          <ContextMenuSubTrigger disabled>Size</ContextMenuSubTrigger>
          <ContextMenuSubContent><ContextMenuItem>Small</ContextMenuItem></ContextMenuSubContent>
        </ContextMenuSub>
      </ContextMenuContent>
    </ContextMenu>,
  );
};
const open = () => fireEvent.contextMenu(screen.getByText('Page'));
const row = (name: string) => screen.getByRole('menuitem', {name});

beforeEach(() => phone(true));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('the press that opened the menu', () => {
  const at = (type: 'pointerDown' | 'pointerUp' | 'pointerCancel' | 'click', target: Element, time: number, init: object = {pointerId: 7, pointerType: 'touch'}) => {
    const event = createEvent[type](target, type === 'click' ? {detail: 1} : init);
    Object.defineProperty(event, 'timeStamp', {value: time});
    fireEvent(target, event);
  };
  const press = () => {
    menu();
    at('pointerDown', screen.getByText('Page'), 1000);
    open();
  };

  it('does not pick the row under the finger as it lifts, but takes the next click', () => {
    press();
    at('pointerUp', document.body, 2000);
    at('click', row('Copy'), 2005);
    expect(pick).not.toHaveBeenCalled();
    at('click', row('Copy'), 2100);
    expect(pick).toHaveBeenCalledOnce();
  });

  it('leaves a later screen reader click alone when the press had no click of its own', () => {
    press();
    at('pointerUp', document.body, 2000);
    at('click', row('Copy'), 6000);
    expect(pick).toHaveBeenCalledOnce();
  });

  it.each(['cancelled', 'absent'])('guards nothing when the press was %s', (how) => {
    if (how === 'absent') { menu(); open(); }
    else { press(); at('pointerCancel', document.body, 1500); }
    at('click', row('Copy'), 1501);
    expect(pick).toHaveBeenCalledOnce();
  });
});

describe('submenus', () => {
  it('show their rows in place on a phone, with a way back', () => {
    menu();
    open();
    expect(row('Colour').hasAttribute('aria-haspopup')).toBe(false);
    fireEvent.click(row('Size'));
    expect(screen.queryByText('Small')).toBeNull();
    fireEvent.click(row('Colour'));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['nav.back', 'Red']);
    expect(screen.getByRole('group', {name: 'Colour'})).toBeTruthy();
    expect(document.activeElement).toBe(row('nav.back'));
    fireEvent.keyDown(row('nav.back'), {key: 'ArrowLeft'});
    expect(document.activeElement).toBe(row('Colour'));
    fireEvent.keyDown(row('Colour'), {key: 'ArrowRight'});
    fireEvent.click(row('Red'));
    expect(colour).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('stay submenus for a mouse', () => {
    phone(false);
    menu();
    open();
    expect(row('Colour').getAttribute('aria-haspopup')).toBe('menu');
  });
});
