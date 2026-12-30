// @vitest-environment happy-dom

// @ts-expect-error -- Vitest runs in Node; the browser package omits Node ambient types.
import {readFileSync} from 'node:fs';
import {afterEach, expect, it, vi} from 'vitest';

const script: string = readFileSync('src-tauri/src/edit_menu.js', 'utf8');
// The app hands this text to the web view, so run it as text here too.
// eslint-disable-next-line no-new-func
const choose = (redo: boolean) => new Function(script.replaceAll('REDO', String(redo)))();
const own = vi.fn();
document.execCommand = own;

afterEach(() => { document.body.innerHTML = ''; own.mockReset(); });

it('gives the page the key, and WebKit its own undo only when the page leaves it alone', () => {
  const pressed: string[] = [];
  const page = (event: KeyboardEvent) => { pressed.push(`${event.shiftKey ? '⇧' : ''}⌘${event.key}`); event.preventDefault(); };
  window.addEventListener('keydown', page);
  choose(false);
  choose(true);
  expect(pressed).toEqual(['⌘z', '⇧⌘z']);
  expect(own).not.toHaveBeenCalled();
  window.removeEventListener('keydown', page);

  document.body.innerHTML = '<input>';
  document.querySelector('input')!.focus();
  choose(false);
  choose(true);
  expect(own.mock.calls).toEqual([['undo'], ['redo']]);
});
