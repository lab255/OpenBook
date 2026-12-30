import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {useState} from 'react';
import {afterEach, beforeAll, expect, it, vi} from 'vitest';
import {domToOffset, offsetToDom} from '@/blockeditor/richtext';
import {forgetCursor, setEditorText} from '../cursor-return';
import {Dialog, DialogContent, DialogTitle} from '../dialog';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '../dropdown-menu';
import {Popover, PopoverContent, PopoverTrigger} from '../popover';

beforeAll(() => {
  setEditorText({domToOffset, offsetToDom}); // as the editor does
  // jsdom has no contenteditable.
  Object.defineProperty(HTMLElement.prototype, 'isContentEditable', {configurable: true, get() { return this.getAttribute('contenteditable') === 'true'; }});
});
afterEach(async () => {
  vi.unstubAllGlobals();
  cleanup();
  await act(() => new Promise((resolve) => setTimeout(resolve)));
});

let show: (what: 'one' | 'two' | null) => void;
let redraw: () => void;
function Screen() {
  const [open, setOpen] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  show = (what) => act(() => setOpen(what));
  redraw = () => act(() => setVersion((v) => v + 1));
  return (
    <>
      <div data-testid="text" contentEditable suppressContentEditableWarning tabIndex={0}>
        <b key={version}>Some words</b>
      </div>
      <div data-testid="next" contentEditable suppressContentEditableWarning tabIndex={0}>Next block</div>
      <button>Elsewhere</button>
      <DropdownMenu>
        <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
        <DropdownMenuContent><DropdownMenuItem onSelect={() => setOpen('one')}>Open one</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>
      <Popover><PopoverTrigger>Popover</PopoverTrigger><PopoverContent>Inside</PopoverContent></Popover>
      <Dialog open={open !== null} onOpenChange={(now) => !now && setOpen(null)}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>One</DialogTitle>
          <input aria-label="Field" />
          <button onClick={() => setOpen('two')}>Open two</button>
          <Dialog open={open === 'two'} onOpenChange={(now) => !now && setOpen('one')}>
            <DialogContent aria-describedby={undefined}><DialogTitle>Two</DialogTitle></DialogContent>
          </Dialog>
        </DialogContent>
      </Dialog>
    </>
  );
}

const text = () => screen.getByTestId('text');
const focus = (el: HTMLElement) => act(() => el.focus());
/** Selects "words", from its end to its start. */
function selectWords() {
  focus(text());
  const node = text().firstChild!.firstChild!;
  document.getSelection()!.setBaseAndExtent(node, 10, node, 5);
}
const selection = () => {
  const now = document.getSelection()!;
  return [now.toString(), now.anchorOffset, now.focusOffset];
};
const escape = () => fireEvent.keyDown(document.activeElement!, {key: 'Escape'});
const back = () => waitFor(() => expect(document.activeElement).toBe(text()));

it('gives the cursor back with its selection when a dialog without a button closes', async () => {
  render(<Screen />);
  selectWords();
  show('one');
  expect(document.activeElement).not.toBe(text());
  redraw(); // such as another person's edit
  document.getSelection()!.removeAllRanges();
  escape();
  await back();
  expect(selection()).toEqual(['words', 10, 5]);
});

it('gives back a selection that goes over more than one block', async () => {
  render(<Screen />);
  selectWords();
  document.getSelection()!.extend(screen.getByTestId('next').firstChild!, 4);
  show('one');
  document.getSelection()!.removeAllRanges();
  escape();
  await back();
  expect(document.getSelection()!.toString()).toBe('Next');
  expect(document.getSelection()!.anchorOffset).toBe(10);
});

it.each(['Menu', 'Popover'])('gives it back after a press on the button of a %s', async (name) => {
  render(<Screen />);
  selectWords();
  const button = screen.getByText(name);
  fireEvent.pointerDown(button, {button: 0, ctrlKey: false});
  focus(button);
  if (name === 'Popover') fireEvent.click(button);
  await waitFor(() => expect(button.getAttribute('data-state')).toBe('open'));
  escape();
  await back();
  expect(selection()).toEqual(['words', 10, 5]);
});

it('returns to the button for somebody who came to it from no text', async () => {
  render(<Screen />);
  const button = screen.getByText('Menu');
  focus(button);
  fireEvent.keyDown(button, {key: 'Enter'});
  await screen.findByRole('menu');
  escape();
  await waitFor(() => expect(document.activeElement).toBe(button));
});

it('goes back to the text from a dialog that a menu opened', async () => {
  render(<Screen />);
  selectWords();
  const button = screen.getByText('Menu');
  fireEvent.pointerDown(button, {button: 0, ctrlKey: false});
  focus(button);
  fireEvent.click(await screen.findByRole('menuitem'));
  await screen.findByRole('dialog');
  await waitFor(() => expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true));
  escape();
  await back();
});

it('goes one step back at a time', async () => {
  render(<Screen />);
  selectWords();
  show('one');
  const field = screen.getByLabelText('Field');
  focus(field);
  fireEvent.keyDown(field, {key: 'a'});
  show('two');
  await waitFor(() => expect(document.activeElement).not.toBe(field));
  escape();
  await waitFor(() => expect(document.activeElement).toBe(field));
  escape();
  await back();
});

it('leaves the focus with somebody who went elsewhere', async () => {
  render(<Screen />);
  selectWords();
  show('one');
  show(null);
  focus(screen.getByText('Elsewhere'));
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(document.activeElement).toBe(screen.getByText('Elsewhere'));
});

it('stays away when the overlay led to another place', async () => {
  render(<Screen />);
  selectWords();
  show('one');
  forgetCursor();
  show(null);
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(document.activeElement).not.toBe(text());
});

it.each([['', 800, false], [' that was up before', 450, true]])('brings up no on-screen keyboard%s', async (_, height, returns) => {
  vi.stubGlobal('innerHeight', 800);
  vi.stubGlobal('visualViewport', Object.assign(new EventTarget(), {height, scale: 1}));
  render(<Screen />);
  selectWords();
  const button = screen.getByText('Menu');
  fireEvent.pointerDown(button, {button: 0, ctrlKey: false, pointerType: 'touch'});
  focus(button);
  await screen.findByRole('menu');
  escape();
  await waitFor(() => expect(document.activeElement).toBe(returns ? text() : button));
});
