/**
 * The keyboard-shortcut vocabulary, shared by the global key handler
 * ({@link useGlobalShortcuts}), the command palette, and the menus — so a
 * shortcut is defined once and every surface that displays or fires it stays in
 * sync.
 *
 * A {@link ShortcutCombo} is platform-neutral: `mod` means ⌘ on macOS and Ctrl
 * elsewhere. {@link formatShortcut} renders it for display (`⌘K` vs `Ctrl+K`)
 * and {@link matchShortcut} tests a `KeyboardEvent` against it.
 */

import {isComposing} from './composing';

export interface ShortcutCombo {
  /** The `KeyboardEvent.key` to match (compared case-insensitively). */
  key: string;
  /** ⌘ on macOS, Ctrl elsewhere. */
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
}

const detectMac = (): boolean =>
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

/**
 * Client-side platform flag. Surfaces rendered during SSR (e.g. the sidebar
 * search button) should prefer {@link useIsMac} so the first client render
 * matches the server HTML; menus and the palette open only after mount, so the
 * module-level value is correct for them.
 */
export const isMacPlatform = detectMac();

/** Human-readable glyphs for non-letter keys. */
const KEY_GLYPHS: Record<string, string> = {
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  enter: '↵',
  escape: 'Esc',
  backspace: '⌫',
  ' ': 'Space',
};

const keyLabel = (key: string, mac: boolean): string => {
  if (key.length === 1) return key.toUpperCase();
  if (key.toLowerCase() === 'delete') return mac ? '⌦' : 'Del';
  return KEY_GLYPHS[key.toLowerCase()] ?? key.charAt(0).toUpperCase() + key.slice(1);
};

/**
 * Render a combo for display: macOS stacks symbols with no separator (`⌘⇧L`),
 * other platforms join with `+` (`Ctrl+Shift+L`). The modifier order follows
 * each platform's convention.
 */
export function formatShortcut(combo: ShortcutCombo, mac: boolean = isMacPlatform): string {
  return shortcutKeys(combo, mac).join(mac ? '' : '+');
}

/** The same combo as separate keys, for one cap per key. */
export function shortcutKeys(combo: ShortcutCombo, mac: boolean = isMacPlatform): string[] {
  const keys: string[] = [];
  if (mac) {
    if (combo.alt) keys.push('⌥');
    if (combo.shift) keys.push('⇧');
    if (combo.mod) keys.push('⌘');
  } else {
    if (combo.mod) keys.push('Ctrl');
    if (combo.shift) keys.push('Shift');
    if (combo.alt) keys.push('Alt');
  }
  keys.push(keyLabel(combo.key, mac));
  return keys;
}

/** The combo for `aria-keyshortcuts`. Key caps are drawn for sight only. */
export function ariaShortcut(combo: ShortcutCombo, mac: boolean = isMacPlatform): string {
  // Spelt as KeyboardEvent.key does: "delete" -> "Delete", "arrowup" -> "ArrowUp".
  const key = combo.key === ' ' ? 'Space'
    : combo.key.replace(/^(arrow)?(.)/i, (_, arrow, first: string) => (arrow ? 'Arrow' : '') + first.toUpperCase());
  return [combo.mod && (mac ? 'Meta' : 'Control'), combo.alt && 'Alt', combo.shift && 'Shift', key].filter(Boolean).join('+');
}

/** The US key at a physical position, for the shortcuts that use one. */
const US_KEYS: Record<string, string> = {BracketLeft: '[', BracketRight: ']', Backslash: '\\', Comma: ',', Period: '.'};

/**
 * The key a shortcut should compare, in lower case. The letter a layout types decides, wherever
 * it sits: undo is the key that types Z on Dvorak or AZERTY. A layout without Latin letters can
 * send its own, such as Ctrl+я in Russian on Windows, so there the position decides. Not with
 * Option, which types letters like Ω on a Latin layout too.
 */
export function shortcutKey(e: KeyboardEvent): string {
  const key = e.key.toLowerCase();
  if (isComposing(e)) return '';
  if (e.altKey || !/^[\p{L}\p{M}]/u.test(key) || /\p{Script=Latin}/u.test(key)) return key;
  return /^Key([A-Z])$/.exec(e.code)?.[1].toLowerCase() ?? US_KEYS[e.code] ?? key;
}

/** True when `e` is exactly this combo (modifiers must match, not just be present). */
export function matchShortcut(e: KeyboardEvent, combo: ShortcutCombo): boolean {
  // `mod` accepts either accelerator (⌘ on mac, Ctrl elsewhere) so matching never
  // hinges on platform detection — the platform only affects how we *display* it.
  const hasMod = e.metaKey || e.ctrlKey;
  if (!!combo.mod !== hasMod) return false;
  if (!!combo.shift !== e.shiftKey) return false;
  if (!!combo.alt !== e.altKey) return false;
  return (__OB_SAFE_EXPORT_VIEWER__ ? e.key.toLowerCase() : shortcutKey(e)) === combo.key.toLowerCase();
}

/**
 * The canonical shortcut for each app or editor command, keyed by command id.
 * App-level combos use a modifier so the global handler can fire them even
 * while a text field or the editor has focus without stealing ordinary typing.
 */
export const SHORTCUTS = {
  commandPalette: {key: 'k', mod: true},
  // ⌘⇧F opens the same unified palette pre-primed for search — a "find in your
  // library" mnemonic alongside ⌘K (both land on the one search surface).
  openSearch: {key: 'f', mod: true, shift: true},
  newPage: {key: 'n', mod: true},
  toggleSidebar: {key: '\\', mod: true},
  openSettings: {key: ',', mod: true},
  goBack: {key: '[', mod: true},
  goForward: {key: ']', mod: true},
  toggleFullWidth: {key: '.', mod: true},
  toggleTheme: {key: 'l', mod: true, shift: true},
  openTrash: {key: 'delete', mod: true, shift: true},
  // Editor-scoped combos (deleteBlock is modifier-less) — never attach these to the global command registry.
  duplicateBlock: {key: 'd', mod: true},
  moveBlockUp: {key: 'arrowup', mod: true, shift: true},
  moveBlockDown: {key: 'arrowdown', mod: true, shift: true},
  deleteBlock: {key: 'backspace'},
} as const satisfies Record<string, ShortcutCombo>;

export type ShortcutId = keyof typeof SHORTCUTS;
