import {useState} from 'react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {cleanup, createEvent, fireEvent, render, screen} from '@testing-library/react';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '../dropdown-menu';
import {MenuRowButton} from '../menu-row-button';

const chosen = vi.fn(), removed = vi.fn();
let now = 0;

function List() {
  const [names, setNames] = useState(['Bread', 'Soup', 'Tea']);
  return (
    <DropdownMenu open>
      <DropdownMenuTrigger>Open</DropdownMenuTrigger>
      <DropdownMenuContent>
        {names.map((name) => (
          <DropdownMenuItem key={name} className="group" onSelect={(event) => { event.preventDefault(); chosen(name); }}>
            {name}
            <MenuRowButton aria-label={`Remove ${name}`} onClick={() => { removed(name); setNames((all) => all.filter((other) => other !== name)); }} />
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem onSelect={(event) => { event.preventDefault(); chosen('Add'); }}>Add</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const down = (target: Element, button = 0): void => void fireEvent.pointerDown(target, {pointerType: 'mouse', button});
const up = (target: Element, button = 0): void => void fireEvent.pointerUp(target, {pointerType: 'mouse', button});
/** What the browser sends for the `count`th press at the same place, `after` ms since the last. */
const press = (target: Element, count = 1, after = 1000): void => {
  now += after;
  down(target);
  up(target);
  const click = createEvent.click(target, {detail: count});
  Object.defineProperty(click, 'timeStamp', {value: now});
  fireEvent(target, click);
};
const row = (name: string): HTMLElement => screen.getByRole('menuitem', {name: new RegExp(`^${name}`)});
const button = (name: string): HTMLElement => screen.getByRole('button', {name: `Remove ${name}`});

beforeEach(() => render(<List />));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const under: Record<string, () => Element> = {
  'the next row': () => row('Tea'),
  'the button of the next row': () => button('Tea'),
  'another item': () => screen.getByText('Add'),
};
it.each(Object.keys(under).flatMap((what) => [[what, 2, 450], [what, 1, 120]] as const))('leaves %s alone when it has moved under a double click (click %i, %i ms later)', (what, count, after) => {
  press(button('Soup'));
  press(under[what](), count, after);
  expect(removed.mock.calls).toEqual([['Soup']]);
  expect(chosen).not.toHaveBeenCalled();
  press(row('Tea'));
  press(button('Bread'));
  expect(chosen.mock.calls).toEqual([['Tea']]);
  expect(removed.mock.calls).toEqual([['Soup'], ['Bread']]);
});

it('takes a key right after a press', () => {
  press(button('Soup'));
  fireEvent.keyDown(row('Tea'), {key: 'Enter'});
  expect(chosen.mock.calls).toEqual([['Tea']]);
});

it.each([['another button', 2], ['the main one', 0]])('loses no later press when %s was never released', (_what, which) => {
  down(button('Soup'), which);
  press(row('Tea'));
  expect(chosen.mock.calls).toEqual([['Tea']]);
  expect(removed).not.toHaveBeenCalled();
});

it('doesn’t take a press with another button for one on the row', () => {
  down(button('Soup'), 2);
  up(row('Soup'), 2);
  expect(chosen).not.toHaveBeenCalled();
});

it('waits for the release of the main button only', () => {
  down(button('Soup'), 2);
  up(document.body, 2);
  fireEvent.click(row('Tea'));
  expect(chosen.mock.calls).toEqual([['Tea']]);
});

it('does nothing when a press ends on another row', () => {
  down(button('Soup'));
  up(row('Tea'));
  expect(chosen).not.toHaveBeenCalled();
  expect(removed).not.toHaveBeenCalled();
});
