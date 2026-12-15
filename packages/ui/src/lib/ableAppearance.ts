import {useEffect, useMemo, useState} from 'react';
import {resolveAble, type AbleAppearance} from './ableBase';
import type {ThemeTokens} from './themes';
export type {AbleAppearance} from './ableBase';

/** App-only preview. The viewer has no ThemeProvider. Never persist this in a page or profile. */
export function useAbleAppearance(scheme: 'light' | 'dark'): AbleAppearance | undefined {
  const [preview, setPreview] = useState<{kit?: string; more: boolean}>();
  useEffect(() => {
    const root = document.documentElement;
    const contrast = window.matchMedia('(prefers-contrast: more)');
    const read = () => {
      const kit = root.dataset.ads;
      setPreview(kit ? {kit, more: contrast.matches} : undefined);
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
    return resolveAble(preview.kit, scheme, preview.more);
  }, [preview, scheme]);
}

/** These roles normally come from index.css, outside composeAppearance.
 * Restore the previous inline values when leaving the preview. */
export function applyAbleRoles(
  root: HTMLElement,
  {scaleRadii, colors, radius, keepPalette, dark, more}: AbleAppearance,
  original: ThemeTokens,
  defaultAccent: boolean,
) {
  const roles = {
    '--outline-border': more ? colors.border : original.input,
    '--switch-off': more ? colors.controlBorder : dark ? '0 0% 48%' : '0 0% 55%',
    '--danger-button': dark ? original.destructive : colors.danger,
    '--radius-md': radius.control,
    // The OpenBook control is 6px. The app's base (8px), inline (4px),
    // menu (8px) and dialog (12px) still come from the shared stylesheet.
    ...(scaleRadii && {
      '--radius': radius.control,
      '--radius-sm': radius.small,
      '--radius-lg': radius.large,
      '--radius-xl': radius.xl,
    }),
    ...(!keepPalette && {
      '--placeholder-foreground': colors.placeholder,
      '--muted-foreground-strong': colors.secondaryLabel,
    }),
    // On the lighter legacy dark sheet, tint the actual sheet with selection
    // ink. The opaque kit wash barely differs from that sheet. Full-accent
    // chrome still remaps all three roles on its own subtree.
    ...(defaultAccent && {
      '--color-sidebar-selection': `hsl(${colors.onAccentSubtle})`,
      '--color-sidebar-selection-wash': keepPalette ? `hsl(${colors.onAccentSubtle} / 0.155)` : 'hsl(var(--brand-subtle))',
      '--color-sidebar-selection-wash-strong': keepPalette ? `hsl(${colors.onAccentSubtle} / 0.16)`
        : 'color-mix(in srgb, hsl(var(--brand-subtle)), hsl(var(--primary)) 5%)',
    }),
  };
  const previous = Object.keys(roles).map(key => [key, root.style.getPropertyValue(key)]);
  for (const [key, value] of Object.entries(roles)) root.style.setProperty(key, value);
  return () => {
    for (const [key, value] of previous) root.style.setProperty(key, value);
  };
}
