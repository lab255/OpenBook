import React from 'react';
import {flushSync} from 'react-dom';
import {
  applyAppearance,
  composeAppearance,
  getTheme,
  getSystemColorScheme,
  normalizeAppearance,
  themes,
  DEFAULT_THEME_ID,
  DEFAULT_APPEARANCE,
  type AppearanceOptions,
  type Theme,
} from '@/lib/themes';
import {applyAbleRoles, useAbleAppearance, type AbleAppearance} from '@/lib/ableAppearance';
import ableControls from '@/lib/ableControls.css?raw';
import mixFields from '@/lib/mixFields.css?raw';
import ableFields from '@/lib/ableFields.css?raw';
import menuInk from '@/lib/menuInk.css?raw';
import slashMenu from '@/lib/slashMenu.css?raw';
import touchControls from '@/lib/touchControls.css?raw';
import sidebarColours from '@/lib/sidebarColours.css?raw';
import focusRing from '@/lib/focusRing.css?raw';
import tableCells from '@/lib/tableCells.css?raw';
import print from '@/lib/print.css?raw';
import steppers from '@/lib/steppers.css?raw';
import {markLongCode, PrintingContext} from '@/lib/printing';
import {applyDataColors} from '@/lib/dataColorVars';
import {DataSchemeProvider} from '@/lib/dataScheme';
import {useAppStates} from '@/lib/useAppStates';

export type ColorScheme = 'light' | 'dark';
export type ColorMode = ColorScheme | 'system';

export type ThemeProviderProps = {
  children: React.ReactNode;
  defaultColorMode?: ColorMode;
  storageKey?: string;
}

type ThemeProviderState = {
  able?: AbleAppearance;
  colorScheme: ColorScheme;
  mode: ColorMode;
  setMode: (theme: ColorMode) => void;
  /** The full appearance choice (accent + tint + intensity + sidebar). */
  appearance: AppearanceOptions;
  /** Shallow-merge a patch into the appearance and persist it. */
  setAppearance: (patch: Partial<AppearanceOptions>) => void;
  /** The active named color theme (palette). Shorthand for `appearance.themeId`. */
  themeId: string;
  setThemeId: (id: string) => void;
  /** All available color themes. */
  themes: Theme[];
}

const APPEARANCE_KEY = 'openbook.appearance';
// Legacy: the palette id used to live alone under this key (pre-parametric).
const LEGACY_THEME_ID_KEY = 'openbook.theme';

function readSetting(key: string): string | null {
  try {
    return typeof window === 'undefined' ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Read the persisted appearance, merged over defaults, migrating the legacy
 *  single-theme key when the new shape hasn't been written yet. */
function readStoredAppearance(): AppearanceOptions {
  try {
    const raw = readSetting(APPEARANCE_KEY);
    if (raw) return {...DEFAULT_APPEARANCE, ...normalizeAppearance(JSON.parse(raw) as Record<string, unknown>)};
  } catch {
    // fall through to the legacy/default path
  }
  const legacy = readSetting(LEGACY_THEME_ID_KEY);
  return legacy ? {...DEFAULT_APPEARANCE, themeId: legacy} : DEFAULT_APPEARANCE;
}

const initialState: ThemeProviderState = {
  mode: 'system',
  colorScheme: 'light',
  setMode: () => null,
  appearance: DEFAULT_APPEARANCE,
  setAppearance: () => null,
  themeId: DEFAULT_THEME_ID,
  setThemeId: () => null,
  themes,
};

const ThemeProviderContext = React.createContext<ThemeProviderState>(initialState);

export function ThemeProvider({
  children,
  defaultColorMode = 'system',
  storageKey = 'theme',
  ...props
}: ThemeProviderProps) {
  useAppStates();
  const [mode, setMode] = React.useState<ColorMode>(() => {
    const saved = readSetting(storageKey);
    if (saved === null) return defaultColorMode;
    return saved === 'dark' || saved === 'light' ? saved : 'system';
  });
  const [colorScheme, setColorScheme] = React.useState<ColorScheme>(getSystemColorScheme);
  const [appearance, setAppearanceState] = React.useState<AppearanceOptions>(readStoredAppearance);

  // Paper is white, so a dark page prints with its light colours. The sheet is
  // taken as soon as the event returns, hence flushSync.
  const [printing, setPrinting] = React.useState(false);
  React.useEffect(() => {
    const start = () => {
      flushSync(() => setPrinting(true));
      markLongCode(true);
      window.addEventListener('focus', missed);
      window.addEventListener('pointerdown', missed);
    };
    const end = () => {
      setPrinting(false);
      markLongCode(false);
      window.removeEventListener('focus', missed);
      window.removeEventListener('pointerdown', missed);
    };
    // Some browsers never say that a print has ended.
    const missed = () => { if (!window.matchMedia('print').matches) end(); };
    window.addEventListener('beforeprint', start);
    window.addEventListener('afterprint', end);
    return () => {
      end();
      window.removeEventListener('beforeprint', start);
      window.removeEventListener('afterprint', end);
    };
  }, []);

  const resolvedScheme: ColorScheme = printing ? 'light' : mode === 'system' ? colorScheme : mode;

  const able = useAbleAppearance(resolvedScheme);
  const theme = getTheme(appearance.themeId);
  React.useEffect(() => {
    if (able) {
      const original = composeAppearance(appearance, resolvedScheme);
      return applyAbleRoles(document.documentElement, able, original);
    }
    return undefined;
  }, [able, appearance, theme, resolvedScheme]);

  // Apply the composed appearance whenever the choice or resolved scheme changes.
  React.useEffect(() => {
    applyAppearance(appearance, resolvedScheme, document.documentElement, able);
    // Data-colour palette (tags, charts, status lights) as CSS vars, for the
    // user's chosen scheme (OB-379). The `.dark` chip flip in the emitted CSS
    // follows the root `.dark` class below. Concrete-hex surfaces (charts, map
    // pins) read the scheme via the DataSchemeProvider instead.
    applyDataColors(appearance.dataColors);
  }, [appearance, resolvedScheme, able]);

  // Overlay blur is a global, scheme-independent preference: drive a single CSS
  // var that the dialog/search overlays read (default 0 = no blur).
  React.useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.style.setProperty('--overlay-blur', appearance.blurOverlays ? '8px' : '0px');
  }, [appearance.blurOverlays]);

  React.useEffect(() => {
    const onChangeModeListener = (e: MediaQueryListEvent) => {
      if (mode === 'system') {
        setColorScheme(e.matches ? 'dark' : 'light');
      }
    };
    if (typeof window !== 'undefined') {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', onChangeModeListener);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.matchMedia('(prefers-color-scheme: dark)').removeEventListener('change', onChangeModeListener);
      }
    };
  }, []);

  React.useEffect(() => {
    const root = window.document.documentElement;
    root.classList.remove('light', 'dark');
    if (printing) {
      root.classList.add('light');
    } else if (mode === 'system') {
      setColorScheme(window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      root.classList.add(colorScheme);
    } else {
      root.classList.add(mode);
    }
  }, [mode, colorScheme, printing]);

  const setAppearance = React.useCallback((patch: Partial<AppearanceOptions>) => {
    setAppearanceState((prev) => {
      const next = {...prev, ...patch};
      try {
        localStorage.setItem(APPEARANCE_KEY, JSON.stringify(next));
      } catch {
        // ignore (private mode / quota)
      }
      return next;
    });
  }, []);

  const value: ThemeProviderState = {
    able,
    mode,
    colorScheme: resolvedScheme,
    setMode: (theme: ColorMode) => {
      try {
        localStorage.setItem(storageKey, theme);
      } catch {
        // The choice still applies for this session when storage is blocked.
      }
      setMode(theme);
    },
    appearance,
    setAppearance,
    themeId: appearance.themeId,
    setThemeId: (id: string) => setAppearance({themeId: id}),
    themes,
  };

  // Into <head>, not rendered: static pages send no app markup, and an element
  // of ours would be the first thing to differ when the browser hydrates them.
  React.useInsertionEffect(() => {
    const sheet = document.createElement('style');
    sheet.textContent = menuInk + slashMenu + touchControls + sidebarColours + focusRing + steppers + tableCells + print;
    document.head.append(sheet);
    return () => sheet.remove();
  }, []);

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      {able && <style>{ableControls + (able.keepFieldEdges ? mixFields : ableFields)}</style>}
      <DataSchemeProvider value={appearance.dataColors}>
        <PrintingContext.Provider value={printing}>{children}</PrintingContext.Provider>
      </DataSchemeProvider>
    </ThemeProviderContext.Provider>
  );
}

export const useTheme = () => {
  const context = React.useContext(ThemeProviderContext);

  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }

  return context;
};
