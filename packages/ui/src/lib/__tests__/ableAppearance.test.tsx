import {act, cleanup, renderHook, waitFor} from '@testing-library/react';
import {afterEach, describe, expect, it} from 'vitest';
import {ThemeProvider, useTheme} from '@/providers/ThemeProvider';
import {resolveAble} from '../ableBase';
import {houseTokens} from '../ableHouse.gen';
import {ableTokens} from '../ableTokens.gen';
import {composePageAppearance} from '../pageTheme';
import {composeAppearance, DEFAULT_APPEARANCE, PAGE_BACKGROUNDS, themes} from '../themes';

describe('Able preview', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    document.documentElement.removeAttribute('style');
    delete document.documentElement.dataset.ads;
  });

  it('switches a mounted app in either scheme, then restores the original variables', async () => {
    const root = document.documentElement;
    const {result} = renderHook(useTheme, {
      wrapper: ({children}) => <ThemeProvider defaultColorMode="light">{children}</ThemeProvider>,
    });
    const read = (name: string) => root.style.getPropertyValue(name);
    const original = root.style.cssText;
    expect(result.current.able).toBeUndefined();
    root.dataset.ads = 'openbook';
    await waitFor(() => expect(read('--primary')).toBe(ableTokens.openbook.light.accent));
    expect(read('--radius-md')).toBe('0.375rem');
    expect(read('--radius-sm')).toBe('0.25rem');
    expect(read('--radius-lg')).toBe('0.5rem');
    expect(read('--radius-xl')).toBe('0.75rem');
    expect(read('--background')).toMatch(/ 100%$/);
    expect(read('--desk')).toBe(composeAppearance(DEFAULT_APPEARANCE, 'light').desk);
    expect(read('--color-sidebar-selection')).toBe(`hsl(${ableTokens.openbook.light.onAccentSubtle})`);
    act(() => result.current.setMode('dark'));
    expect(root.classList.contains('dark')).toBe(true);
    expect(read('--primary')).toBe(ableTokens.openbook.dark.accent);
    root.dataset.ads = 'mix';
    const originalDark = composeAppearance(DEFAULT_APPEARANCE, 'dark');
    await waitFor(() => expect(read('--primary')).toBe(originalDark.primary));
    expect(read('--placeholder-foreground')).toBe('');
    expect(read('--color-sidebar-selection-wash')).toContain(ableTokens.openbook.dark.onAccentSubtle);
    expect(read('--danger-button')).toBe(originalDark.destructive);
    expect(read('--destructive')).toBe(ableTokens.openbook.dark.dangerText);
    expect(read('--input')).toBe(originalDark.input);
    expect(read('--outline-border')).toBe(originalDark.input);
    expect(read('--switch-off')).not.toBe(read('--outline-border'));
    expect(read('--switch-off')).not.toBe(read('--input'));
    root.dataset.ads = 'house';
    await waitFor(() => expect(read('--radius-md')).toBe('0.625rem'));
    expect(read('--primary')).toBe(houseTokens.dark.accent);
    expect(localStorage.getItem('openbook.appearance')).toBeNull();
    act(() => result.current.setMode('light'));
    delete root.dataset.ads;
    await waitFor(() => expect(root.style.cssText).toBe(original));
  });

  it('takes quiet outlines from the composed global and page greys', async () => {
    const root = document.documentElement;
    root.dataset.ads = 'mix';
    const {result} = renderHook(useTheme, {
      wrapper: ({children}) => <ThemeProvider defaultColorMode="light">{children}</ThemeProvider>,
    });
    await waitFor(() => expect(result.current.able).toBeDefined());
    for (const themeId of ['slate', 'graphite']) {
      for (const interfaceIntensity of [2, 3] as const) {
        const override = {themeId, interfaceIntensity};
        act(() => result.current.setAppearance(override));
        const input = composeAppearance({...DEFAULT_APPEARANCE, ...override}, 'light').input;
        expect(root.style.getPropertyValue('--outline-border')).toBe(input);
        const page = composePageAppearance(DEFAULT_APPEARANCE, override, 'light', result.current.able);
        expect(page?.['--outline-border']).toBe(input);
        expect(page?.['--input']).toBe(input);
        expect(page?.['--field-ink']).toBe(composeAppearance(DEFAULT_APPEARANCE, 'light').foreground);
      }
    }
  });

  for (const scheme of ['light', 'dark'] as const) {
    it(`mix ${scheme} keeps today's field edges across themes and intensities`, () => {
      const mix = resolveAble('mix', scheme)!;
      const full = resolveAble('openbook', scheme);
      for (const theme of themes) {
        for (const sidebar of ['tinted', 'accent'] as const) {
          for (const interfaceIntensity of [0, 1, 2, 3] as const) {
            const opts = {...DEFAULT_APPEARANCE, themeId: theme.id, sidebar, interfaceIntensity};
            const today = composeAppearance(opts, scheme);
            const expected = scheme === 'light'
              ? {...composeAppearance(opts, scheme, full), input: today.input}
              : {...today, destructive: mix.colors.dangerText};
            expect(composeAppearance(opts, scheme, mix)).toEqual(expected);
          }
        }
      }
    });

    for (const name of ['mix', 'openbook', 'house']) {
      it(`${name} ${scheme} takes both kit borders with increased contrast`, () => {
        const more = resolveAble(name, scheme, true)!;
        const tokens = composeAppearance(DEFAULT_APPEARANCE, scheme, more);
        const today = composeAppearance(DEFAULT_APPEARANCE, scheme);
        const lightness = (value: string) => parseFloat(value.split(' ')[2]);
        expect(lightness(tokens.input)).toBeCloseTo(lightness(more.colors.controlBorder), 1);
        expect(lightness(tokens.border)).toBeCloseTo(lightness(more.colors.border), 1);
        expect(tokens.input).not.toBe(today.input);
        expect(tokens.border).not.toBe(today.border);
      });
    }
  }

  for (const name of ['openbook', 'house'] as const) {
    const kit = name === 'house' ? houseTokens : ableTokens.openbook;
    for (const scheme of ['light', 'dark'] as const) {
      const p = kit[scheme];
      const preview = resolveAble(name, scheme)!;

      it(`${name} ${scheme} keeps accent choices, sidebar modes and page scopes independent`, () => {
        for (const theme of themes) {
          const opts = {...DEFAULT_APPEARANCE, themeId: theme.id};
          const tinted = composeAppearance(opts, scheme, preview);
          const full = composeAppearance({...opts, sidebar: 'accent'}, scheme, preview);
          expect(full.desk).toBe(tinted.desk);
          expect(full.sheet1).not.toBe(tinted.sheet1);
          expect(tinted.sheet1Foreground).toBe(p.label);
          if (name === 'openbook') {
            const legacy = composeAppearance(opts, scheme);
            expect(tinted.border).toBe(legacy.border);
            expect(tinted.input).not.toBe(legacy.input);
          }
          if (theme.id !== 'default') {
            const legacy = composeAppearance({...opts, sidebar: 'accent'}, scheme);
            for (const key of ['primary', 'primaryForeground', 'ring', 'brand', 'brandSubtle',
              'sheet1', 'sheet2', 'sheet1Foreground', 'sheetVeil'] as const) {
              expect(full[key]).toBe(legacy[key]);
            }
          }
        }
        const global = {...DEFAULT_APPEARANCE, themeId: 'forest'};
        const page = composePageAppearance(global, {themeId: 'default', background: 'pink'}, scheme, preview);
        expect(page?.['--background']).toBe(PAGE_BACKGROUNDS.pink[scheme]);
        expect(page?.['--primary']).toBe(p.accent);
        expect(page?.['--color-primary']).toBe('hsl(var(--primary))');
        expect(page?.['--foreground']).toBe(p.label);
        expect(composeAppearance(global, scheme, preview).primary).not.toBe(p.accent);
        expect(composePageAppearance(global, null, scheme, preview)).toBeUndefined();
      });

      it(`${name} ${scheme} preserves gray families and both intensity controls`, () => {
        const compose = (themeId: string) => composeAppearance({...DEFAULT_APPEARANCE, themeId}, scheme, preview);
        expect(compose('sandstone').muted).toMatch(/^40 /);
        expect(compose('slate').muted).toMatch(/^220 /);
        expect(compose('graphite').muted).toContain(' 0% ');
        const levels = ([0, 1, 2, 3] as const).map(level =>
          composeAppearance({...DEFAULT_APPEARANCE, interfaceIntensity: level, controlIntensity: level}, scheme, preview));
        for (const key of ['accent', 'muted', 'sheet1'] as const) {
          expect(new Set(levels.map(t => t[key])).size).toBe(4);
        }
      });
    }
  }
});
