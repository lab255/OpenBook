import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {forTitle, takeNewPage} from '../newPage';

let made: (id: string) => void;
let failed: (error: Error) => void;
const make = () => new Promise<{id: string}>((resolve, reject) => { made = (id) => resolve({id}); failed = reject; });
/** Whether the page that is still there got the key. */
const press = (key: string, init: KeyboardEventInit = {}, on: Element = document.body) => {
  const event = new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true, ...init});
  let arrived = false;
  const see = () => { arrived = true; };
  on.addEventListener('keydown', see);
  on.dispatchEvent(event);
  on.removeEventListener('keydown', see);
  return arrived && !event.defaultPrevented;
};

beforeEach(() => { document.body.innerHTML = '<button>New page</button>'; });
afterEach(() => { takeNewPage('new', ''); vi.useRealTimers(); });

it('keeps what is typed while the page opens for its title, once', async () => {
  const page = forTitle(make);
  for (const key of ['P', 'l', 'x', 'Backspace', 'a', 'n', '😀']) expect(press(key)).toBe(false);
  made('new');
  await page;
  press('!'); // the title isn't there yet
  expect(takeNewPage('another', '')).toBeNull();
  expect(takeNewPage('new', '')).toEqual({typed: 'Plan😀!', select: false, left: false});
  expect(takeNewPage('new', '')).toBeNull();
  expect(press('x')).toBe(true);
});

it('swallows Enter and Space, which would press the button again', async () => {
  const button = document.querySelector('button')!;
  const page = forTitle(make);
  expect(press('Enter', {}, button)).toBe(false);
  expect(press(' ', {}, button)).toBe(false);
  made('new');
  await page;
  expect(takeNewPage('new', '')?.typed).toBe('');
});

it('lets no key act on the page that is still there, except shortcuts and an input method', async () => {
  const page = forTitle(make);
  for (const key of ['Delete', 'ArrowDown', 'Tab', 'Dead']) expect(press(key)).toBe(false);
  expect(press('@', {ctrlKey: true, altKey: true, modifierAltGraph: true})).toBe(false);
  expect(press('k', {metaKey: true})).toBe(true);
  expect(press('k', {ctrlKey: true})).toBe(true);
  expect(press('F5')).toBe(true);
  expect(press('a', {isComposing: true})).toBe(true);
  made('new');
  await page;
  expect(takeNewPage('new', '')?.typed).toBe('@');
});

it('takes the cursor out of the text, and back if there will be no page', async () => {
  document.body.innerHTML = '<textarea></textarea>';
  const text = document.querySelector('textarea')!;
  text.focus();
  const page = forTitle(make);
  expect(document.activeElement).toBe(document.body);
  failed(new Error('offline'));
  await expect(page).rejects.toThrow('offline');
  expect(document.activeElement).toBe(text);
});

it.each([
  ['Escape', () => press('Escape')],
  ['a press elsewhere', () => document.body.dispatchEvent(new Event('pointerdown', {bubbles: true}))],
  ['typing in a dialog that opened meanwhile', () => {
    document.body.innerHTML = '<div role="dialog" data-state="open"><input></div>';
    expect(press('a', {}, document.querySelector('input')!)).toBe(true);
  }],
  ['ten seconds', () => vi.advanceTimersByTime(10_000)],
])('lets go after %s, and keeps what was typed for the title', async (_, leave) => {
  vi.useFakeTimers();
  const page = forTitle(make);
  press('Q');
  leave();
  expect(press('x')).toBe(true);
  made('new');
  await page;
  expect(takeNewPage('new', '')).toEqual({typed: 'Q', select: false, left: true});
});

it('keeps two pages made in a row apart', async () => {
  const first = forTitle(make);
  press('A');
  const madeFirst = made;
  const second = forTitle(make);
  press('B');
  made('second');
  madeFirst('first');
  await Promise.all([first, second]);
  expect(takeNewPage('first', '')).toMatchObject({typed: 'A', left: true});
  expect(takeNewPage('second', '')).toMatchObject({typed: 'B', left: false});
});

it('lets go when the page cannot be made', async () => {
  const page = forTitle(make);
  failed(new Error('offline'));
  await expect(page).rejects.toThrow('offline');
  expect(press('x')).toBe(true);
});

it('writes over no name that the page was given before it is opened', async () => {
  for (const [name, title, typed] of [[null, '', 'A'], [null, 'Renamed', ''], ['Recipe', 'Recipe', 'A'], ['Recipe', 'Renamed', '']] as const) {
    const page = forTitle(async () => { press('A'); return {id: 'new', name}; }, {select: name !== null});
    press('Escape');
    await page;
    expect(takeNewPage('new', title)?.typed).toBe(typed);
  }
});
