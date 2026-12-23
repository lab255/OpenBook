/** Hover and press colours for a filled button.
 *
 * The fill moves away from its label, so the label gets easier to read rather
 * than harder. The label decides the direction, not the scheme: Teal keeps a white
 * label in dark mode, and lightening it would hurt. White has little room above a
 * light fill, so the amount grows until the step shows.
 */
type Rgb = [number, number, number];

/** Contrast between rest and hover, and between hover and press. */
export const FILL_STEP = 1.12;
const MIN_PERCENT = 8;

function toRgb(triple: string): Rgb {
  const [h, s, l] = triple.replace(/%/g, '').trim().split(/\s+/).map(Number);
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    return l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4)];
}

const luminance = (rgb: Rgb): number => {
  const [r, g, b] = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: Rgb, b: Rgb): number => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

export function fillStates(fill: string, label: string): {hover: string; press: string} {
  const rest = toRgb(fill);
  const labelRgb = toRgb(label);
  const pole = luminance(labelRgb) > luminance(rest) ? 0 : 1;
  const mix = (percent: number) => rest.map((c) => c + (pole - c) * (percent / 100)) as Rgb;
  const next = (from: Rgb, start: number): number => {
    let percent = start;
    while (percent < 100 && contrast(from, mix(percent)) < FILL_STEP) percent += 1;
    return percent;
  };
  const hover = next(rest, MIN_PERCENT);
  const press = next(mix(hover), hover + MIN_PERCENT);
  const css = (percent: number) => `rgb(${mix(percent).map((c) => Math.round(c * 255)).join(' ')})`;
  return {hover: css(hover), press: css(press)};
}
