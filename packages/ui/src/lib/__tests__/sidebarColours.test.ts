// @ts-expect-error -- Vitest runs in Node; the browser package omits Node ambient types.
import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {resolveAble} from '@/lib/ableBase';
import {composeAppearance, DEFAULT_APPEARANCE, themes} from '@/lib/themes';

type Rgb = [number, number, number];
const css: string = readFileSync('src/lib/sidebarColours.css', 'utf8');

const rgb = (triple: string): Rgb => {
  const [h, s, l] = triple.split(/\s+/).map(parseFloat);
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    return l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4)];
};
const mix = (top: Rgb, under: Rgb, alpha: number) => top.map((c, i) => c * alpha + under[i] * (1 - alpha)) as Rgb;
const luminance = (c: Rgb) => {
  const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** A token's share of the accent and of the ink, or its one alpha. */
const read = (selector: string, token: string): number[] => {
  const block = css.slice(css.indexOf(`${selector} {`)).split('}')[0];
  const value = block.match(new RegExp(`--color-${token}: ([^;]+);`))![1];
  return value.startsWith('color-mix') ? [...value.matchAll(/(\d+)%/g)].map((m) => Number(m[1]) / 100) : [Number(value.match(/\/ ([\d.]+)/)![1])];
};

const BASE = 'html.ob-app .ob-accent-chrome';
const DARK = 'html.ob-app.dark .ob-accent-chrome';
const ACCENT = 'html.ob-app[data-sidebar=\'accent\'] .ob-accent-chrome';
const ACCENT_DARK = 'html.ob-app.dark[data-sidebar=\'accent\'] .ob-accent-chrome';
const RING = Number(readFileSync('src/lib/focusRing.css', 'utf8').match(/hsl\(var\(--ring\)\) (\d+)%/)![1]) / 100;

describe('sidebar selection and hover', () => {
  for (const scheme of ['light', 'dark'] as const) for (const mixLook of [false, true]) for (const mode of ['neutral', 'tinted', 'accent'] as const) {
    it(`${mode}, ${scheme}, Mix ${mixLook ? 'on' : 'off'}: the current page stands out and reads, in every accent`, () => {
      for (const theme of themes) {
        const tokens = composeAppearance({
          ...DEFAULT_APPEARANCE, themeId: theme.id, interfaceIntensity: mode === 'neutral' ? 0 : 2, sidebar: mode === 'accent' ? 'accent' : 'tinted',
        }, scheme, mixLook ? resolveAble('mix', scheme) : undefined);
        const [sheet, ink, primary, veil] = [tokens.sheet1, tokens.sheet1Foreground, tokens.primary, tokens.sheetVeil].map(rgb);
        const full = mode === 'accent';
        const rule = full ? (scheme === 'dark' ? ACCENT_DARK : ACCENT) : (scheme === 'dark' ? DARK : BASE);
        const [accentShare, inkShare = 0] = read(rule, 'sidebar-selection-wash');
        const wash = full ? mix(veil, sheet, accentShare)
          : sheet.map((c, i) => c * (1 - accentShare - inkShare) + primary[i] * accentShare + ink[i] * inkShare) as Rgb;
        const hover = mix(full ? veil : ink, sheet, read(full ? rule : BASE, 'hover')[0]);
        const label = full ? ink : mix(primary, ink, read(BASE, 'sidebar-selection')[0]);
        // The fill is the only mark of the current page. Butter's full-accent sidebar is close to white
        // already, so a veil shows a little less there.
        expect.soft(ratio(wash, sheet), `${theme.id}: selected on the sidebar`).toBeGreaterThanOrEqual(full ? 1.16 : 1.18);
        expect.soft(ratio(wash, sheet) / ratio(hover, sheet), `${theme.id}: selected over hover`).toBeGreaterThanOrEqual(full ? 1.06 : 1.1);
        expect.soft(ratio(label, wash), `${theme.id}: label`).toBeGreaterThanOrEqual(4.5);
        // focusRing.css: the ring lies on the row, and in a full-accent sidebar it takes the row's ink.
        const ring = full ? ink : mix(rgb(tokens.ring), rgb(tokens.foreground), RING);
        expect.soft(ratio(ring, sheet), `${theme.id}: ring on the sidebar`).toBeGreaterThanOrEqual(3);
        // In the settings rail the hover fill goes with the keyboard, and lies under the selection.
        const lit = full ? mix(veil, hover, accentShare)
          : hover.map((c, i) => c * (1 - accentShare - inkShare) + primary[i] * accentShare + ink[i] * inkShare) as Rgb;
        for (const fill of [wash, lit]) expect.soft(ratio(ring, fill), `${theme.id}: ring on the current row`).toBeGreaterThanOrEqual(3);
      }
    });
  }
});
