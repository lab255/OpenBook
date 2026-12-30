import {describe, expect, it} from 'vitest';
import {SHORTCUTS, matchShortcut, shortcutKey} from '../shortcuts';

const press = (key: string, code: string, init: KeyboardEventInit = {ctrlKey: true}) => new KeyboardEvent('keydown', {key, code, ...init});

// `key` as the browsers report it, from the layouts macOS installs. With Command, macOS gives a
// Latin letter on every one of them. With Control on Windows and Linux, the last three give their own.
describe('the letter a shortcut compares', () => {
  it.each([
    ['QWERTY', 'z', 'KeyZ'],
    ['Dvorak', 'z', 'Slash'],
    ['Dvorak – QWERTY ⌘', 'z', 'KeyZ'],
    ['Colemak', 'z', 'KeyZ'],
    ['AZERTY', 'z', 'KeyW'],
    ['QWERTZ', 'z', 'KeyY'],
    ['Russian', 'я', 'KeyZ'],
    ['Greek', 'ζ', 'KeyZ'],
    ['Greek with Shift', 'Ζ', 'KeyZ'],
    ['Hebrew', 'ז', 'KeyZ'],
  ])('finds undo on %s', (_, key, code) => {
    expect(shortcutKey(press(key, code))).toBe('z');
  });

  it.each([
    ['Dvorak', ';', 'KeyZ'],
    ['Dvorak – QWERTY ⌘', '/', 'Slash'],
    ['AZERTY', 'w', 'KeyZ'],
    ['QWERTZ', 'y', 'KeyZ'],
  ])('leaves the other letter at that position alone on %s', (_, key, code) => {
    expect(shortcutKey(press(key, code))).toBe(key);
  });

  it('leaves an input method, named keys and Option letters alone', () => {
    expect(shortcutKey(press('я', 'KeyZ', {ctrlKey: true, isComposing: true}))).toBe('');
    expect(shortcutKey(press('ArrowUp', 'ArrowUp'))).toBe('arrowup');
    expect(shortcutKey(press('Ω', 'KeyZ', {metaKey: true, altKey: true}))).toBe('ω');
  });

  it('opens the palette and settings from a Russian keyboard', () => {
    expect(matchShortcut(press('л', 'KeyK'), SHORTCUTS.commandPalette)).toBe(true);
    expect(matchShortcut(press('б', 'Comma'), SHORTCUTS.openSettings)).toBe(true);
  });
});
