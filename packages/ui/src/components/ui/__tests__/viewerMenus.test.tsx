import {act, cleanup, fireEvent, render} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {cn} from '@/lib/utils';
import * as Context from '../context-menu';
import * as Dropdown from '../dropdown-menu';
import {MenuDensityProvider, type MenuDensity} from '../menu-density';
import {OVERLAY_MOTION} from '../overlay-motion';

/**
 * Ruling 8: menus in an exported page look as they did before the app's redesign.
 * Every string below is copied from context-menu.tsx and dropdown-menu.tsx at
 * 467346fd, on purpose. Don't import them from the components under test, and
 * change one only when an owner ruling changes the viewer's menus.
 * Runs in `test:viewer-model`, where the viewer flag is on.
 */
const PANEL = 'rounded-lg border bg-popover text-popover-foreground shadow-overlay';
const SCROLL = 'min-w-32 overflow-y-auto overflow-x-hidden overscroll-contain';
const CHECK_GLYPH = 'h-4 w-4';
const common = {
  mark: 'absolute left-2 flex h-3.5 w-3.5 items-center justify-center',
  chevron: 'ml-auto h-4 w-4',
};
const MAIN = {
  context: {
    ...common,
    panel: `z-50 max-h-[var(--radix-context-menu-content-available-height)] ${SCROLL} ${PANEL}`,
    subPanel: `z-50 min-w-32 overflow-hidden ${PANEL}`,
    item: 'relative flex cursor-pointer select-none items-center rounded-sm px-2 outline-hidden transition-colors focus:bg-hover focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50',
    check: 'relative flex cursor-pointer select-none items-center rounded-sm pl-8 pr-2 outline-hidden transition-colors focus:bg-hover focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50',
    sub: 'flex cursor-pointer select-none items-center rounded-sm px-2 outline-hidden transition-colors focus:bg-hover focus:text-accent-foreground data-[state=open]:bg-hover',
    label: 'px-2 font-semibold text-foreground',
    separator: '-mx-1 my-1 h-px bg-border',
    shortcut: 'ml-auto pl-4 text-xs tracking-widest text-muted-foreground',
    fills: [],
  },
  dropdown: {
    ...common,
    panel: `relative isolate z-50 max-h-[min(var(--radix-dropdown-menu-content-available-height),calc(100vh-20px))] ${SCROLL} ${PANEL}`,
    subPanel: `relative isolate z-50 min-w-32 overflow-hidden ${PANEL}`,
    item: 'relative flex cursor-pointer select-none items-center rounded-sm px-2 outline-hidden focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50',
    check: 'relative flex cursor-pointer select-none items-center rounded-sm pl-8 pr-2 data-[state=checked]:bg-hover-strong outline-hidden focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50',
    sub: 'flex cursor-pointer select-none items-center rounded-sm px-2 outline-hidden data-[state=open]:bg-hover-strong',
    label: 'px-2 font-semibold',
    separator: '-mx-1 my-1 h-px bg-muted',
    shortcut: 'ml-auto text-xs tracking-widest opacity-60',
    // Main's viewer already had the plain travelling fill in dropdowns.
    fills: ['pointer-events-none absolute left-0 top-0 bg-hover', 'pointer-events-none absolute left-0 top-0 bg-hover'],
  },
} as const;

// Panel, then submenu.
const PLACE = {
  context: ['translate(688px, 500px)', 'translate(0px, 0px)'],
  dropdown: ['translate(0px, 4px)', 'translate(0px, 0px)'],
};

const sorted = (classes: string) => classes.split(/\s+/).filter(Boolean).sort();
const classesOf = (element: Element | null | undefined) => {
  if (!element) throw new Error('part not rendered');
  return sorted(element.getAttribute('class') ?? '');
};

const menus = {
  context: (
    <Context.ContextMenu>
      <Context.ContextMenuTrigger>target</Context.ContextMenuTrigger>
      <Context.ContextMenuContent>
        <Context.ContextMenuLabel>Label</Context.ContextMenuLabel>
        <Context.ContextMenuLabel inset>Inset label</Context.ContextMenuLabel>
        <Context.ContextMenuItem>Item<Context.ContextMenuShortcut>⌘O</Context.ContextMenuShortcut></Context.ContextMenuItem>
        <Context.ContextMenuItem inset>Inset</Context.ContextMenuItem>
        <Context.ContextMenuItem disabled>Disabled</Context.ContextMenuItem>
        <Context.ContextMenuSeparator />
        <Context.ContextMenuCheckboxItem checked>Checked</Context.ContextMenuCheckboxItem>
        <Context.ContextMenuCheckboxItem checked={false}>Unchecked</Context.ContextMenuCheckboxItem>
        <Context.ContextMenuSub open>
          <Context.ContextMenuSubTrigger>More</Context.ContextMenuSubTrigger>
          <Context.ContextMenuSubContent><Context.ContextMenuItem>Child</Context.ContextMenuItem></Context.ContextMenuSubContent>
        </Context.ContextMenuSub>
        <Context.ContextMenuSub>
          <Context.ContextMenuSubTrigger inset>Inset more</Context.ContextMenuSubTrigger>
        </Context.ContextMenuSub>
      </Context.ContextMenuContent>
    </Context.ContextMenu>
  ),
  dropdown: (
    <Dropdown.DropdownMenu open>
      <Dropdown.DropdownMenuTrigger>target</Dropdown.DropdownMenuTrigger>
      <Dropdown.DropdownMenuContent>
        <Dropdown.DropdownMenuLabel>Label</Dropdown.DropdownMenuLabel>
        <Dropdown.DropdownMenuLabel inset>Inset label</Dropdown.DropdownMenuLabel>
        <Dropdown.DropdownMenuItem>Item<Dropdown.DropdownMenuShortcut>⌘O</Dropdown.DropdownMenuShortcut></Dropdown.DropdownMenuItem>
        <Dropdown.DropdownMenuItem inset>Inset</Dropdown.DropdownMenuItem>
        <Dropdown.DropdownMenuItem disabled>Disabled</Dropdown.DropdownMenuItem>
        <Dropdown.DropdownMenuSeparator />
        <Dropdown.DropdownMenuCheckboxItem checked>Checked</Dropdown.DropdownMenuCheckboxItem>
        <Dropdown.DropdownMenuCheckboxItem checked={false}>Unchecked</Dropdown.DropdownMenuCheckboxItem>
        <Dropdown.DropdownMenuRadioGroup value="a">
          <Dropdown.DropdownMenuRadioItem value="a">Radio on</Dropdown.DropdownMenuRadioItem>
          <Dropdown.DropdownMenuRadioItem value="b">Radio off</Dropdown.DropdownMenuRadioItem>
        </Dropdown.DropdownMenuRadioGroup>
        <Dropdown.DropdownMenuSub open>
          <Dropdown.DropdownMenuSubTrigger>More</Dropdown.DropdownMenuSubTrigger>
          <Dropdown.DropdownMenuSubContent><Dropdown.DropdownMenuItem>Child</Dropdown.DropdownMenuItem></Dropdown.DropdownMenuSubContent>
        </Dropdown.DropdownMenuSub>
        <Dropdown.DropdownMenuSub>
          <Dropdown.DropdownMenuSubTrigger inset>Inset more</Dropdown.DropdownMenuSubTrigger>
        </Dropdown.DropdownMenuSub>
      </Dropdown.DropdownMenuContent>
    </Dropdown.DropdownMenu>
  ),
};

describe.runIf(__OB_SAFE_EXPORT_VIEWER__).each(['context', 'dropdown'] as const)('viewer %s menu', (family) => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it.each<MenuDensity>(['comfortable', 'compact'])('keeps main\'s classes on every part, %s', async (density) => {
    const view = render(<MenuDensityProvider density={density}>{menus[family]}</MenuDensityProvider>);
    await act(async () => {
      if (family === 'context') fireEvent.contextMenu(view.getByText('target'), {clientX: 0, clientY: 0});
    });
    const main = MAIN[family];
    const size = density === 'compact' ? 'py-1 text-xs' : 'py-1.5 text-sm';
    const padding = density === 'compact' ? 'p-0.5' : 'p-1';
    const text = (value: string) => [...document.querySelectorAll('[role="menu"] *')]
      .find((element) => element.firstChild?.nodeValue === value || (element.lastChild?.nodeValue === value && element.matches('[role^="menuitem"]')));
    const [panel, subPanel] = document.querySelectorAll('[role="menu"]');
    const expectPart = (name: string, element: Element | null | undefined, classes: string) =>
      expect(classesOf(element), name).toEqual(sorted(cn(classes)));

    expectPart('panel', panel, `${main.panel} ${OVERLAY_MOTION.menu} ${padding}`);
    expectPart('submenu panel', subPanel, `${main.subPanel} ${OVERLAY_MOTION.menu} ${padding}`);
    expectPart('label', text('Label'), `${main.label} ${size}`);
    expectPart('inset label', text('Inset label'), `${main.label} ${size} pl-8`);
    expectPart('item', text('Item'), `${main.item} ${size}`);
    expectPart('inset item', text('Inset'), `${main.item} ${size} pl-8`);
    expectPart('disabled item', text('Disabled'), `${main.item} ${size}`);
    expectPart('submenu item', text('Child'), `${main.item} ${size}`);
    expectPart('shortcut', text('⌘O'), main.shortcut);
    expectPart('separator', document.querySelector('[role="separator"]'), main.separator);
    for (const row of family === 'dropdown' ? ['Checked', 'Unchecked', 'Radio on', 'Radio off'] : ['Checked', 'Unchecked']) {
      expectPart(row, text(row), `${main.check} ${size}`);
      expectPart(`${row} mark`, text(row)?.firstElementChild, main.mark);
    }
    expectPart('check glyph', text('Checked')?.querySelector('svg'), CHECK_GLYPH);
    if (family === 'dropdown') expectPart('radio glyph', text('Radio on')?.querySelector('svg'), `${CHECK_GLYPH} fill-current`);
    expect(text('More')?.getAttribute('data-state')).toBe('open');
    expectPart('open submenu row', text('More'), `${main.sub} ${size}`);
    expectPart('inset submenu row', text('Inset more'), `${main.sub} ${size} pl-8`);
    expectPart('chevron', text('More')?.querySelector('svg'), main.chevron);

    expect([...document.querySelectorAll('[data-fluid-hover]')].map(classesOf), 'travelling fills').toEqual(main.fills.map(sorted));
  });

  it('opens where main opens it, with main\'s window clearance', async () => {
    // An 800 x 600 window and 100px menus, so one opened near the corner has edges to keep clear of.
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(800);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100);
    const view = render(menus[family]);
    await act(async () => {
      if (family === 'context') fireEvent.contextMenu(view.getByText('target'), {clientX: 790, clientY: 590});
    });
    const at = [...document.querySelectorAll<HTMLElement>('[data-radix-popper-content-wrapper]')].map((wrapper) => wrapper.style.transform);
    expect(at).toEqual(PLACE[family]);
  });
});
