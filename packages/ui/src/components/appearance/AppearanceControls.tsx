import {type ReactNode} from 'react';
import {CheckIcon} from '@radix-ui/react-icons';
import {cn} from '@/lib/utils';
import {useTheme, useTranslation} from '@/providers';
import {DEFAULT_THEME_ID, themes, type AccentGroup, type Level} from '@/lib/themes';
import type {TKey} from '@/i18n';
import {Segmented} from '@/components/ui/choice-controls';
import {SWATCH, SWATCH_OFF, SWATCH_ON} from '@/components/settings/settings-app-classes';

/** A labelled section wrapper used throughout the appearance UI. */
export function Field({label, hint, children}: {label: string; hint?: string; children: ReactNode}) {
  return (
    <section className="flex flex-col gap-2">
      <span className="text-sm font-medium">{label}</span>
      {hint && <span className="-mt-1 text-xs text-muted-foreground">{hint}</span>}
      {children}
    </section>
  );
}

const GROUP_LABEL: Record<AccentGroup, TKey> = {
  gray: 'appearance.accentGray',
  bold: 'appearance.accentBold',
  pastel: 'appearance.accentPastel',
};
const GROUP_ORDER: AccentGroup[] = ['gray', 'bold', 'pastel'];

/** The accent-palette picker: swatches grouped by bold / pastel / neutral. */
export function AccentPicker({
  value,
  onChange,
  scheme,
}: {
  value: string;
  onChange: (id: string) => void;
  scheme: 'light' | 'dark';
}) {
  const {t} = useTranslation();
  const {able} = useTheme();
  return (
    <div className="flex flex-col gap-3">
      {GROUP_ORDER.map((group) => {
        const group_themes = themes.filter((th) => (th.group ?? 'bold') === group);
        if (group_themes.length === 0) return null;
        return (
          <div key={group} className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              {t(GROUP_LABEL[group])}
            </span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {group_themes.map((theme) => {
                const tokens = able && !able.keepPalette && theme.id === DEFAULT_THEME_ID
                  ? {primary: able.colors.accent, primaryForeground: able.colors.onAccent}
                  : theme[scheme];
                const active = theme.id === value;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    onClick={() => onChange(theme.id)}
                    aria-pressed={active}
                    className={cn(SWATCH, active ? SWATCH_ON : SWATCH_OFF)}
                  >
                    <span
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border"
                      style={{backgroundColor: `hsl(${tokens.primary})`}}
                    >
                      {active && (
                        <CheckIcon
                          className="h-3.5 w-3.5"
                          style={{color: `hsl(${tokens.primaryForeground})`}}
                        />
                      )}
                    </span>
                    <span className="truncate">{t(theme.nameKey as TKey)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** A 0–3 level picker (interface intensity / control intensity). */
export function LevelPicker({
  label,
  value,
  onChange,
  labels,
  native,
}: {
  label: string;
  value: Level;
  onChange: (v: Level) => void;
  labels: [string, string, string, string];
  native?: boolean;
}) {
  const opts = labels.map((label, i) => ({value: i as Level, label}));
  return <Segmented label={label} options={opts} value={value} onChange={onChange} native={native} />;
}
