import {ableTokens} from './ableTokens.gen';
import {houseTokens} from './ableHouse.gen';
import type {ThemeTokens} from './themes';

export type AbleAppearance = {
  keepHairline: boolean;
  paper: boolean;
  scaleRadii: boolean;
  sheetBackground?: string;
  more: boolean;
  colors: Record<keyof typeof ableTokens.openbook.light, string>;
  radius: Record<keyof typeof ableTokens.openbook.radius, string>;
};

export function resolveAble(
  name: string | undefined,
  scheme: 'light' | 'dark',
  more = false,
): AbleAppearance | undefined {
  // Vite folds this branch at build time and drops the reference palette.
  const scaleRadii = (import.meta.env.DEV || import.meta.env.VITE_ADS_CAPTURE === '1') && name === 'house';
  if (!scaleRadii && name !== 'openbook') return undefined;
  const kit = scaleRadii ? houseTokens : ableTokens.openbook;
  const colors = more ? kit[`${scheme}More`] : kit[scheme];
  const paper = scheme === 'light' && !scaleRadii;
  return {
    colors, radius: kit.radius, more, paper,
    keepHairline: !scaleRadii && !more,
    scaleRadii,
    sheetBackground: paper ? undefined : colors.sidebarBackground,
  };
}

/** Replace the base before OpenBook applies user choices, including page-local choices. */
export function ableBase(
  base: ThemeTokens,
  {paper, keepHairline, colors: p}: AbleAppearance,
  defaultAccent: boolean,
): ThemeTokens {
  return {
    ...base,
    background: paper ? p.controlBackground : p.windowBackground,
    card: p.controlBackground,
    popover: p.elevatedBackground,
    desk: paper ? base.desk : p.sidebarBackground,
    foreground: p.label,
    cardForeground: p.label,
    popoverForeground: p.label,
    secondaryForeground: p.label,
    accentForeground: p.label,
    mutedForeground: p.secondaryLabel,
    muted: p.fillHover,
    secondary: p.fillHover,
    accent: p.fillPressed,
    destructive: p.danger,
    destructiveForeground: p.onDanger,
    border: keepHairline ? base.border : p.border,
    input: p.controlBorder,
    scrim: p.scrim,
    ...(defaultAccent && {
      primary: p.accent,
      primaryForeground: p.onAccent,
      brand: p.accent,
      brandForeground: p.onAccent,
      brandSubtle: p.accentSubtle,
      ring: p.focusRing,
    }),
  };
}
