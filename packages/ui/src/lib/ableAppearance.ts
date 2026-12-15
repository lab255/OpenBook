import {useEffect, useMemo, useState} from 'react';
import {ableTokens} from './ableTokens.gen';
import type {ThemeTokens} from './themes';

export type AbleAppearance = {
  name: keyof typeof ableTokens;
  colors: Record<keyof typeof ableTokens.openbook.light, string>;
  radius: Record<keyof typeof ableTokens.openbook.radius, string>;
};

/** App-only preview. The viewer has no ThemeProvider. Never persist this in a page or profile. */
export function useAbleAppearance(scheme: 'light' | 'dark'): AbleAppearance | undefined {
  const [preview, setPreview] = useState<{kit: keyof typeof ableTokens; more: boolean}>();
  useEffect(() => {
    const root = document.documentElement;
    const contrast = window.matchMedia('(prefers-contrast: more)');
    const read = () => {
      const kit = root.dataset.ads;
      setPreview(kit === 'openbook' || kit === 'house' ? {kit, more: contrast.matches} : undefined);
    };
    const observer = new MutationObserver(read);
    observer.observe(root, {attributes: true, attributeFilter: ['data-ads']});
    contrast.addEventListener('change', read);
    read();
    return () => {
      observer.disconnect();
      contrast.removeEventListener('change', read);
    };
  }, []);
  return useMemo(() => {
    if (!preview) return undefined;
    const kit = ableTokens[preview.kit];
    const colors = preview.more ? kit[`${scheme}More`] : kit[scheme];
    return {name: preview.kit, radius: kit.radius, colors};
  }, [preview, scheme]);
}

/** Replace the base before OpenBook applies user choices, including page-local choices. */
export function ableBase(
  base: ThemeTokens,
  {name, colors: p}: AbleAppearance,
  scheme: 'light' | 'dark',
  defaultAccent: boolean,
): ThemeTokens {
  const paper = name === 'openbook' && scheme === 'light';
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
    border: name === 'openbook' ? base.border : p.border,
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

/** These roles normally come from index.css, outside composeAppearance.
 * Restore the previous inline values when leaving the preview. */
export function applyAbleRoles(root: HTMLElement, {name, colors, radius}: AbleAppearance, defaultAccent: boolean) {
  const roles = {
    '--radius-md': radius.control,
    // The OpenBook control is 6px. The app's base (8px), inline (4px),
    // menu (8px) and dialog (12px) still come from the shared stylesheet.
    ...(name === 'house' && {
      '--radius': radius.control,
      '--radius-sm': radius.small,
      '--radius-lg': radius.large,
      '--radius-xl': radius.xl,
    }),
    '--placeholder-foreground': colors.placeholder,
    '--muted-foreground-strong': colors.secondaryLabel,
    // A fill accent used as ink fails on today's 15% wash. Keep the
    // solved pair together. Full-accent chrome remaps both on its subtree.
    ...(defaultAccent && {
      '--color-sidebar-selection': `hsl(${colors.onAccentSubtle})`,
      '--color-sidebar-selection-wash': 'hsl(var(--brand-subtle))',
      '--color-sidebar-selection-wash-strong': 'color-mix(in srgb, hsl(var(--brand-subtle)), hsl(var(--primary)) 5%)',
    }),
  };
  const previous = Object.keys(roles).map(key => [key, root.style.getPropertyValue(key)]);
  for (const [key, value] of Object.entries(roles)) root.style.setProperty(key, value);
  return () => {
    for (const [key, value] of previous) root.style.setProperty(key, value);
  };
}
