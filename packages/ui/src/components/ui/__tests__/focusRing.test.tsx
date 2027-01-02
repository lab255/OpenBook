// @ts-expect-error -- Vitest runs in Node; the browser package omits Node ambient types.
import {readFileSync} from 'node:fs';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it} from 'vitest';
import {Dialog, DialogContent, DialogTitle, DialogTrigger} from '@/components/ui/dialog';
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from '@/components/ui/tooltip';

const ringIsQuiet = (): boolean => document.documentElement.hasAttribute('data-focus-quiet');
const press = (el: Element): void => { fireEvent.pointerDown(el); fireEvent.click(el); };
const key = (name: string, more = {}): void => { fireEvent.keyDown(document.activeElement ?? document.body, {key: name, ...more}); };

beforeEach(() => {
  fireEvent.pointerDown(document.body);
  document.documentElement.removeAttribute('data-focus-quiet');
});
afterEach(cleanup);

it('a press hides the ring, and only a key that moves the focus shows it', () => {
  render(<><button>One</button><input aria-label="Name" /><button>Two</button></>);
  press(screen.getByText('One'));
  expect(ringIsQuiet()).toBe(true);
  for (const name of ['a', 'Escape', 'Enter', 'Shift', 'Meta']) key(name);
  key('ArrowLeft', {metaKey: true});
  key('Tab', {ctrlKey: true});
  expect(ringIsQuiet()).toBe(true);
  key('Tab');
  expect(ringIsQuiet()).toBe(false);

  // In a text an arrow moves the cursor. It counts once it has moved the focus.
  press(screen.getByLabelText('Name'));
  screen.getByLabelText('Name').focus();
  key('ArrowDown');
  expect(ringIsQuiet()).toBe(true);
  screen.getByText('Two').focus();
  expect(ringIsQuiet()).toBe(false);
});

it.each([['Enter', {}], [' ', {}], ['Delete', {}], ['k', {metaKey: true}]])('any key that moves the focus shows the ring: %s', (name, more) => {
  render(<><input aria-label="Name" /><button>Two</button></>);
  const field = screen.getByLabelText('Name');
  press(field);
  field.focus();
  key('a');
  key(name, more);
  expect(ringIsQuiet()).toBe(true);
  screen.getByText('Two').focus();
  expect(ringIsQuiet()).toBe(false);
});

it('Escape doesn’t count, also where it moves the focus itself', () => {
  render(<><input aria-label="Name" /><button>Two</button></>);
  press(screen.getByLabelText('Name'));
  key('a');
  key('Escape');
  screen.getByText('Two').focus();
  expect(ringIsQuiet()).toBe(true);
});

it('Tab from the address bar shows the ring, and coming back to the window does not', () => {
  render(<><button>One</button><button>Two</button></>);
  press(screen.getByText('One'));
  screen.getByText('One').focus();
  key('a');
  key('Meta', {metaKey: true});
  fireEvent.blur(window);
  fireEvent.focusIn(screen.getByText('One'));
  fireEvent.keyUp(screen.getByText('One'), {key: 'Tab'});
  expect(ringIsQuiet()).toBe(true);

  fireEvent.blur(window);
  screen.getByText('Two').focus();
  expect(ringIsQuiet()).toBe(true);
  fireEvent.keyUp(screen.getByText('Two'), {key: 'Tab'});
  expect(ringIsQuiet()).toBe(false);
});

function Opener() {
  return (
    <TooltipProvider>
      <Dialog>
        <Tooltip>
          <TooltipTrigger asChild><DialogTrigger>Settings</DialogTrigger></TooltipTrigger>
          <TooltipContent>Hint</TooltipContent>
        </Tooltip>
        <DialogContent aria-describedby={undefined}><DialogTitle>Title</DialogTitle><button>Inside</button></DialogContent>
      </Dialog>
    </TooltipProvider>
  );
}
const closed = () => waitFor(() => {
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(screen.getByText('Settings'));
});

it.each(['mouse', 'Escape', 'Tab and Escape'])('opened with the mouse and closed with %s: the focus is back, without ring or tooltip', async (how) => {
  render(<Opener />);
  press(screen.getByText('Settings'));
  await screen.findByRole('dialog');
  if (how.startsWith('Tab')) key('Tab');
  if (how === 'mouse') press(screen.getByRole('button', {name: 'Close'}));
  else key('Escape');
  await closed();
  expect(ringIsQuiet()).toBe(true);
  expect(screen.queryByRole('tooltip')).toBeNull();
  key('Tab');
  expect(ringIsQuiet()).toBe(false);
});

it('opened and closed with the keyboard: the ring is there, and the tooltip waits for the next Tab', async () => {
  render(<Opener />);
  const opener = screen.getByText('Settings');
  key('Tab');
  opener.focus();
  await screen.findByRole('tooltip');
  key('Enter');
  fireEvent.click(opener);
  await screen.findByRole('dialog');
  key('Escape');
  await closed();
  expect(ringIsQuiet()).toBe(false);
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it.each([['Enter', {}], [',', {metaKey: true}]])('opened with a key (%s) after the mouse was used, and closed with Escape: the ring is there', async (name, more) => {
  render(<><p>Text</p><Opener /></>);
  const opener = screen.getByText('Settings');
  press(screen.getByText('Text'));
  opener.focus();
  key(name, more);
  expect(ringIsQuiet()).toBe(true);
  fireEvent.click(opener);
  await screen.findByRole('dialog');
  expect(ringIsQuiet()).toBe(false);
  key('Escape');
  await closed();
  expect(ringIsQuiet()).toBe(false);
});

it('opened with a key, then one press inside, closed with Escape: no ring', async () => {
  render(<Opener />);
  key('Enter');
  fireEvent.click(screen.getByText('Settings'));
  await screen.findByRole('dialog');
  press(screen.getByText('Inside'));
  key('Escape');
  await closed();
  expect(ringIsQuiet()).toBe(true);
});

it('opened with the mouse and closed with Enter on a button: no ring', async () => {
  render(<Opener />);
  press(screen.getByText('Settings'));
  await screen.findByRole('dialog');
  key('Enter');
  fireEvent.click(screen.getByRole('button', {name: 'Close'}));
  await closed();
  expect(ringIsQuiet()).toBe(true);
});

it('the styles reach every control and leave text fields alone', () => {
  const css: string = readFileSync('src/lib/focusRing.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/(html[^{]+)\{([^}]+)\}/g)];
  const hidden = rules.find(([, , body]) => body.includes('outline: none'))![1].split(',\nhtml')[0];
  const inside = rules.find(([, , body]) => body.includes('outline-offset: -2px') && body.includes('--ring-control'))![1];
  // The test page can't tell how the focus came.
  const has = (selector: string, el: Element): boolean => { (el as HTMLElement).focus(); return el.matches(selector.replace(/:focus-visible/g, ':focus').trim()); };
  const root = document.documentElement;
  root.classList.add('ob-app');
  render(<div className="ob-accent-chrome"><button>Row</button><input type="checkbox" /><input type="search" /><textarea /><div contentEditable tabIndex={0} /></div>);
  const row = screen.getByText('Row');
  const fields = [...document.querySelectorAll('[type="search"], textarea, [contenteditable]')];
  expect(has(inside, row)).toBe(true);
  for (const field of fields.slice(0, 2)) expect(has(inside, field)).toBe(false);
  root.setAttribute('data-focus-quiet', '');
  for (const control of [row, screen.getByRole('checkbox')]) expect(has(hidden, control)).toBe(true);
  for (const field of fields) expect(has(hidden, field)).toBe(false);
  root.classList.remove('ob-app');
});
