import {describe, expect, it} from 'vitest';
import {fillStates, FILL_STEP} from '../fillStates';
import {appearanceStyle, composeAppearance, DEFAULT_APPEARANCE, themes} from '../themes';

const parse = (color: string): number[] => {
  if (color.startsWith('rgb(')) return color.slice(4, -1).split(' ').map((c) => Number(c) / 255);
  const [h, s, l] = color.replace(/%/g, '').split(' ').map(Number);
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  return [0, 8, 4].map((n) => {
    const k = (n + h / 30) % 12;
    return l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  });
};
const luminance = (color: string): number => {
  const [r, g, b] = parse(color).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

describe('filled button states', () => {
  it.each(themes.flatMap((theme) => (['light', 'dark'] as const).map((scheme) => [theme.id, scheme] as const)))(
    '%s in %s: each step shows, and the label gets easier to read',
    (themeId, scheme) => {
      const {primary, primaryForeground: label} = composeAppearance({...DEFAULT_APPEARANCE, themeId}, scheme);
      const {hover, press} = fillStates(primary, label);
      // Rounding to whole RGB steps can shave a little off the target.
      expect(contrast(primary, hover)).toBeGreaterThan(FILL_STEP - 0.01);
      expect(contrast(hover, press)).toBeGreaterThan(FILL_STEP - 0.01);
      expect(contrast(hover, label)).toBeGreaterThan(contrast(primary, label));
      expect(contrast(press, label)).toBeGreaterThan(contrast(hover, label));
    },
  );

  it('travels with a page that has its own accent', () => {
    const style = appearanceStyle({...DEFAULT_APPEARANCE, themeId: 'teal'}, 'dark');
    expect(style['--primary-hover']).toBe(fillStates(style['--primary'], style['--primary-foreground']).hover);
    expect(style['--primary-press']).toMatch(/^rgb\(/);
  });
});
