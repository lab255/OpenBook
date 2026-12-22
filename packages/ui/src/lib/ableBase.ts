import {ableTokens} from './ableTokens.gen';
import {houseTokens} from './ableHouse.gen';
import type {ThemeTokens} from './themes';

export type AbleAppearance = {
  keepPalette: boolean;
  dark: boolean;
  keepHairline: boolean;
  keepFieldEdges: boolean;
  paper: boolean;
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
  const house = (import.meta.env.DEV || import.meta.env.VITE_ADS_CAPTURE === '1') && name === 'house';
  if (!house && name !== 'openbook' && name !== 'mix') return undefined;
  const kit = house ? houseTokens : ableTokens.openbook;
  const colors = more ? kit[`${scheme}More`] : kit[scheme];
  const paper = scheme === 'light' && !house;
  const keepPalette = name === 'mix' && scheme === 'dark';
  return {
    colors, radius: kit.radius, more, paper, keepPalette, dark: scheme === 'dark',
    keepHairline: !house && !more,
    keepFieldEdges: name === 'mix' && !more,
    sheetBackground: paper || keepPalette ? undefined : colors.sidebarBackground,
  };
}

/** Replace the base before OpenBook applies user choices, including page-local choices. */
export function ableBase(
  base: ThemeTokens,
  {paper, keepHairline, keepFieldEdges, keepPalette, dark, colors: p}: AbleAppearance,
  defaultAccent: boolean,
): ThemeTokens {
  // Destructive is ink. Solid actions get a separate fill in applyAbleRoles.
  const controls = {
    destructive: p.dangerText,
    destructiveForeground: dark ? base.destructiveForeground : p.onDanger,
    border: keepHairline ? base.border : p.border,
    input: keepFieldEdges ? base.input : p.controlBorder,
  };
  if (keepPalette) return {...base, ...controls};
  return {
    ...base,
    ...controls,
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
