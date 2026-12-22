import {describe, expect, it} from 'vitest';
import {SHORTCUTS, ariaShortcut} from '../shortcuts';

describe('ariaShortcut', () => {
  it('names the platform accelerator and the key', () => {
    expect(ariaShortcut(SHORTCUTS.commandPalette, true)).toBe('Meta+K');
    expect(ariaShortcut(SHORTCUTS.commandPalette, false)).toBe('Control+K');
  });

  it('spells named keys as KeyboardEvent.key does, for every shortcut', () => {
    const named = /^(Space|Arrow(Up|Down|Left|Right)|Backspace|Delete|Enter|Escape|Tab|F\d+|.)$/u;
    for (const [id, combo] of Object.entries(SHORTCUTS)) {
      expect(ariaShortcut(combo, true).replace(/^((Meta|Alt|Shift)\+)*/, ''), id).toMatch(named);
    }
  });
});
