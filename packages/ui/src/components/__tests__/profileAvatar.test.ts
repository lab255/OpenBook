import {describe, expect, it} from 'vitest';
import {initialsOf, monogramHue} from '../ProfileAvatar';

describe('initialsOf', () => {
  it('takes the first letter of the first and last word, uppercased', () => {
    expect(initialsOf('Ada Lovelace')).toBe('AL');
    expect(initialsOf('ada')).toBe('A');
    expect(initialsOf('  grace  brewster  hopper ')).toBe('GH');
  });

  it('handles non-Latin and astral-plane names without splitting surrogates', () => {
    expect(initialsOf('é ø')).toBe('ÉØ');
    expect(initialsOf('𝔄da 𝔏ovelace')).toBe('𝔄𝔏');
  });

  it('shows one character of a name in kanji or hanzi', () => {
    expect(initialsOf('张 伟')).toBe('张');
    expect(initialsOf('美香 フォス')).toBe('美');
  });

  it('is empty for an empty name (callers pass a fallback name instead)', () => {
    expect(initialsOf('')).toBe('');
  });
});

describe('monogramHue', () => {
  it('is deterministic and varies across names', () => {
    expect(monogramHue('Ada Lovelace')).toBe(monogramHue('Ada Lovelace'));
    const hues = new Set(['Ada', 'Grace', 'Alan', 'Edsger', 'Barbara', 'Donald'].map(monogramHue));
    expect(monogramHue('Ada')).toMatch(/^bg-\[var\(--data-[a-z]+-chip-bg\)\] /);
    expect(hues.size).toBeGreaterThan(1);
  });

  it('is never grey, which would read as switched off', () => {
    const hues = new Set(Array.from({length: 200}, (_, i) => monogramHue(`person${i}@example.com`)));
    expect(hues.size).toBe(7);
    expect([...hues].join(' ')).not.toContain('gray');
  });
});
