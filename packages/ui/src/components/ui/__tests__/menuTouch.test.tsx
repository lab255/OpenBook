import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, createEvent, fireEvent, render, screen} from '@testing-library/react';
import {ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger} from '../context-menu';
import {DropdownMenu, DropdownMenuContent, DropdownMenuTrigger} from '../dropdown-menu';
import {MENU_COMPONENTS} from '../menu-components';

vi.mock('@/i18n', async (original) => ({...(await original<typeof import('@/i18n')>()), t: (key: string) => key}));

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

describe('a long press', () => {
  const nested = (disabled = false) => render(
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <main>
          Margin
          <ContextMenu>
            <ContextMenuTrigger disabled={disabled}>Block</ContextMenuTrigger>
            <ContextMenuContent><ContextMenuItem>Turn into</ContextMenuItem></ContextMenuContent>
          </ContextMenu>
        </main>
      </ContextMenuTrigger>
      <ContextMenuContent><ContextMenuItem>Rename</ContextMenuItem></ContextMenuContent>
    </ContextMenu>,
  );
  const hold = (target: Element, pointerType = 'touch') => {
    fireEvent.pointerDown(target, {pointerId: 7, pointerType});
    act(() => vi.advanceTimersByTime(800));
    fireEvent.pointerUp(target, {pointerId: 7, pointerType});
    return screen.queryAllByRole('menuitem', {hidden: true}).map((item) => item.textContent);
  };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('opens only the innermost menu', () => {
    nested();
    expect(hold(screen.getByText('Block'))).toEqual(['Turn into']);
    // Nor does holding a row of that menu open the one around it.
    expect(hold(screen.getByText('Turn into'))).toEqual(['Turn into']);
  });

  it('opens the outer menu when the inner one is disabled', () => {
    nested(true);
    expect(hold(screen.getByText('Block'))).toEqual(['Rename']);
  });

  it('opens the outer menu outside the inner one, and nothing for a mouse', () => {
    nested();
    const page = screen.getByRole('main');
    expect(hold(page, 'mouse')).toEqual([]);
    expect(hold(page)).toEqual(['Rename']);
  });
});

describe.each(['context', 'dropdown'] as const)('submenus in a %s menu', (family) => {
  const menu = () => {
    const C = MENU_COMPONENTS[family];
    const [Root, Trigger, Content] = family === 'context'
      ? [ContextMenu, ContextMenuTrigger, ContextMenuContent] as const
      : [DropdownMenu, DropdownMenuTrigger, DropdownMenuContent] as const;
    render(
      <Root>
        <Trigger>Page</Trigger>
        <Content>
          <C.CheckboxItem>Repeat</C.CheckboxItem>
          <C.Sub>
            <C.SubTrigger><svg />Colour</C.SubTrigger>
            <C.SubContent className="w-40 p-2">
              <C.Item onSelect={colour}>Red</C.Item>
              <C.Sub>
                <C.SubTrigger>Rare</C.SubTrigger>
                <C.SubContent><C.Item onSelect={colour}>Teal</C.Item></C.SubContent>
              </C.Sub>
            </C.SubContent>
          </C.Sub>
          <C.Sub>
            <C.SubTrigger disabled>Size</C.SubTrigger>
            <C.SubContent><C.Item>Small</C.Item></C.SubContent>
          </C.Sub>
        </Content>
      </Root>,
    );
  };
  const open = () => family === 'context'
    ? fireEvent.contextMenu(screen.getByText('Page'))
    : fireEvent.keyDown(screen.getByText('Page'), {key: 'Enter'});

  it('show their rows in place on a phone, with a way back', () => {
    menu();
    open();
    expect(row('Colour').hasAttribute('aria-haspopup')).toBe(false);
    fireEvent.click(row('Size'));
    expect(screen.queryByText('Small')).toBeNull();
    fireEvent.click(row('Colour'));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['nav.back', 'Red', 'Rare']);
    expect(screen.getByRole('group', {name: 'Colour'})).toBeTruthy();
    expect(document.activeElement).toBe(row('nav.back'));
    fireEvent.keyDown(row('nav.back'), {key: 'ArrowLeft'});
    expect(document.activeElement).toBe(row('Colour'));
    fireEvent.keyDown(row('Colour'), {key: 'ArrowRight'});
    fireEvent.click(row('Red'));
    expect(colour).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('go up one level at a time from a list inside a list', () => {
    menu();
    open();
    fireEvent.click(row('Colour'));
    fireEvent.click(row('Rare'));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['nav.back', 'Teal']);
    expect(document.activeElement).toBe(row('nav.back'));
    fireEvent.keyDown(row('nav.back'), {key: 'ArrowLeft'});
    expect(document.activeElement).toBe(row('Rare'));
    fireEvent.click(row('nav.back'));
    expect(document.activeElement).toBe(row('Colour'));
    fireEvent.click(row('Colour'));
    fireEvent.click(row('Rare'));
    fireEvent.click(row('Teal'));
    expect(colour).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('find a row by typing only among the rows shown', () => {
    vi.useFakeTimers();
    try {
      menu();
      open();
      fireEvent.click(row('Colour'));
      const found = ['r', 'r', 'r'].map((key) => {
        fireEvent.keyDown(document.activeElement!, {key});
        act(() => vi.advanceTimersByTime(0));
        return document.activeElement?.textContent;
      });
      expect(found).toEqual(['Red', 'Rare', 'Red']);
      act(() => vi.runAllTimers());
    } finally {
      vi.useRealTimers();
    }
  });

  it('stay submenus for a mouse', () => {
    phone(false);
    menu();
    open();
    expect(row('Colour').getAttribute('aria-haspopup')).toBe('menu');
  });
});
