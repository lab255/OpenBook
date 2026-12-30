import {useEffect, useMemo, useRef, useState, type ComponentType, type KeyboardEvent as ReactKeyboardEvent} from 'react';
import {
  Cross2Icon,
  EnterFullScreenIcon,
  ExitFullScreenIcon,
  MagnifyingGlassIcon,
  PersonIcon,
  MixerHorizontalIcon,
  AvatarIcon,
} from '@radix-ui/react-icons';
import {ArchiveBoxIcon, ArrowDownCircleIcon, CpuChipIcon, GlobeAltIcon, KeyIcon, LifebuoyIcon, PaintBrushIcon, PuzzlePieceIcon, Square3Stack3DIcon, UsersIcon, WrenchIcon} from '@heroicons/react/24/outline';
import {FluidHover} from '@/components/ui/fluid-hover';
import {Button} from '@/components/ui/button';
import {IconButton} from '@/components/ui/icon-button';
import {Input} from '@/components/ui/input';
import {Select} from '@/components/ui/select';
import {SETTINGS_PANEL_INSET, SETTINGS_RAIL, SETTINGS_RAIL_CONTROLS, SETTINGS_RAIL_CORNERS, SETTINGS_RAIL_FIELD, SETTINGS_RAIL_ICON, SETTINGS_RAIL_LIST, SETTINGS_RESULT_FILL, SETTINGS_SEARCH_FIELD, SETTINGS_SEARCH_ICON, SETTINGS_TAB, SETTINGS_TAB_ON} from '@/components/settings/settings-app-classes';
import AppearanceSettings from '@/components/AppearanceSettings';
import GeneralSettings from '@/components/GeneralSettings';
import AiSettings from '@/components/AiSettings';
import {loadChoiceControls} from '@/components/ui/choice-controls';
import ExtensionsSettings from '@/components/ExtensionsSettings';
import ProfileSettings from '@/components/settings/ProfileSettings';
import CustomisationSettings from '@/components/settings/CustomisationSettings';
import UpdatesSettings from '@/components/settings/UpdatesSettings';
import LibrarySettings from '@/components/settings/LibrarySettings';
import AccessSettings from '@/components/settings/AccessSettings';
import SharingPublishingSettings from '@/components/settings/SharingPublishingSettings';
import AdminSettings from '@/components/settings/AdminSettings';
import AccountSettings from '@/components/settings/AccountSettings';
import AgentTokensSettings from '@/components/settings/AgentTokensSettings';
import DiagnosticsSettings from '@/components/settings/DiagnosticsSettings';
import {useIsSettingsAdmin} from '@/components/settings/adminGate';
import {cn} from '@/lib/utils';
import {useMediaQuery} from '@/lib/useMediaQuery';
import SelfLine from '@/components/account/SelfLine';
import {PERSON_AVATAR} from '@/components/ui/menu-app-classes';
import {useSettingsTabWorks} from '@/lib/networkView';
import {useHud, useTranslation} from '@/providers';
import type {TKey} from '@/i18n';
import {DEFAULT_SETTINGS_TAB, SETTINGS_SECTIONS, SETTINGS_SECTION_PEOPLE, type SettingsMode, type SettingsTab} from '@/lib/hud';
import {ADMIN_ONLY_TABS, filterSettingsIndex, type SettingsSearchEntry} from '@/lib/settingsIndex';

const TAB_META: Record<SettingsTab, {labelKey: TKey; icon: ComponentType<{className?: string}>}> = {
  general: {labelKey: 'settings.tab.general', icon: WrenchIcon},
  libraries: {labelKey: 'settings.tab.libraries', icon: Square3Stack3DIcon},
  profile: {labelKey: 'settings.tab.profile', icon: PersonIcon},
  appearance: {labelKey: 'settings.tab.appearance', icon: PaintBrushIcon},
  customisation: {labelKey: 'settings.tab.customisation', icon: MixerHorizontalIcon},
  updates: {labelKey: 'settings.tab.updates', icon: ArrowDownCircleIcon},
  signin: {labelKey: 'settings.tab.signin', icon: AvatarIcon},
  access: {labelKey: 'settings.tab.access', icon: UsersIcon},
  sharing: {labelKey: 'settings.tab.sharing', icon: GlobeAltIcon},
  extensions: {labelKey: 'settings.tab.extensions', icon: PuzzlePieceIcon},
  ai: {labelKey: 'settings.tab.ai', icon: CpuChipIcon},
  admin: {labelKey: 'settings.tab.admin', icon: ArchiveBoxIcon},
  agents: {labelKey: 'settings.tab.agents', icon: KeyIcon},
  diagnostics: {labelKey: 'settings.tab.diagnostics', icon: LifebuoyIcon},
};

const SECTION_LABEL: Record<(typeof SETTINGS_SECTIONS)[number]['id'], TKey> = {
  preferences: 'settings.section.preferences',
  account: 'settings.section.account',
  library: 'settings.section.library',
  advanced: 'settings.section.advanced',
};

const PANELS: Record<SettingsTab, ComponentType> = {
  general: GeneralSettings,
  libraries: LibrarySettings,
  ai: AiSettings,
  profile: ProfileSettings,
  appearance: AppearanceSettings,
  customisation: CustomisationSettings,
  updates: UpdatesSettings,
  signin: AccountSettings,
  access: AccessSettings,
  sharing: SharingPublishingSettings,
  extensions: ExtensionsSettings,
  admin: AdminSettings,
  agents: AgentTokensSettings,
  diagnostics: DiagnosticsSettings,
};

export interface SettingsPanelProps {
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  mode: SettingsMode;
  onModeChange: (mode: SettingsMode) => void;
  onClose: () => void;
}

/** A small user chip at the foot of the nav; clicking it opens the Profile tab. */
function ProfileChip({onClick}: {onClick: () => void}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full shrink-0 items-center gap-2 rounded-md px-2 py-1 text-left transition-colors duration-(--motion-fast) hover:bg-hover"
    >
      <SelfLine avatar={PERSON_AVATAR} />
    </button>
  );
}

/**
 * The settings UI (grouped tab rail + active panel + window controls), fully
 * controlled. Rendered identically inside the modal and fullscreen surfaces so
 * the two only differ in how the surrounding surface is sized.
 */
export default function SettingsPanel({tab: chosenTab, onTabChange, mode, onModeChange, onClose}: SettingsPanelProps) {
  const fullscreen = mode === 'fullscreen';
  const {t} = useTranslation();
  const {hud, setHud} = useHud();
  const tabWorks = useSettingsTabWorks();
  const tab = tabWorks(chosenTab) ? chosenTab : DEFAULT_SETTINGS_TAB;
  const Panel = PANELS[tab];
  // Fetched as Settings opens, so they are ready by the tab or dialog that shows them.
  useEffect(() => { void loadChoiceControls(); }, []);
  // Access and "Agents & AI admin" are admin-only: hide them from the rail entirely
  // for a confirmed non-admin (the panels still self-gate for a deep-link). Shown only
  // on an explicit `true`, so it never flashes for a viewer while the probe runs.
  const isAdmin = useIsSettingsAdmin();
  const canSeeAgents = isAdmin === true;
  const tabVisible = (id: SettingsTab) => tabWorks(id) && (!ADMIN_ONLY_TABS.has(id) || canSeeAgents);

  // Generic in-tab landing (SET2-3): a search result (or any deep-link) sets the
  // transient `hud.settings.section` anchor; once the target tab's panel has
  // mounted, scroll that section into view and move focus to it, then clear the
  // one-shot — the same machinery the People roster uses (MembersSettings), which
  // still owns its own anchor, so we skip it here to avoid double-handling.
  const section = hud.settings.section;
  useEffect(() => {
    if (!section || section === SETTINGS_SECTION_PEOPLE) return;
    let raf = 0;
    let tries = 0;
    const land = () => {
      const el = document.getElementById(section);
      if (el) {
        const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        el.scrollIntoView({behavior: reduce ? 'auto' : 'smooth', block: 'start'});
        if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.tabIndex = -1;
        (el as HTMLElement).focus({preventScroll: true});
        setHud((draft) => {
          draft.settings.section = null;
          return draft;
        });
        return;
      }
      // The panel may mount a tick after the tab switch (async data); retry a few
      // frames before giving up so we don't clear the anchor prematurely.
      if (tries++ < 12) raf = requestAnimationFrame(land);
      else
        setHud((draft) => {
          draft.settings.section = null;
          return draft;
        });
    };
    raf = requestAnimationFrame(land);
    return () => cancelAnimationFrame(raf);
  }, [section, tab, setHud]);

  // ── In-panel search (SET2-3) ──────────────────────────────────────────────
  // Typing replaces the rail's group/tab list with matching setting rows drawn
  // from the shared registry; activating one lands on its tab and scrolls/focuses
  // the section via the same `hud.settings.section` anchor the People roster uses.
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const searching = query.trim().length > 0;
  // Below 640px the rail sits on top of the panel, so a picker stands in for the
  // list and search waits behind its icon.
  const narrow = useMediaQuery('(max-width: 639px)');
  const [searchOpen, setSearchOpen] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const closeSearch = () => {
    setQuery('');
    setSearchOpen(false);
    returnFocus.current = searchOpen;
  };
  // The field unmounts with the search, so focus goes back to the button that opened it.
  useEffect(() => {
    if (searchOpen || !returnFocus.current) return;
    returnFocus.current = false;
    searchButton.current?.focus({preventScroll: true});
  }, [searchOpen]);
  const results = useMemo(
    () => (searching ? filterSettingsIndex(query, (key) => t(key), {includeAgents: canSeeAgents}).filter((entry) => tabWorks(entry.tab)) : []),
    [query, searching, canSeeAgents, tabWorks, t],
  );
  // Keep the highlighted row in range as the result set shrinks/grows.
  useEffect(() => setActiveIndex(0), [query]);

  const openResult = (entry: SettingsSearchEntry) => {
    onTabChange(entry.tab);
    setHud((draft) => {
      draft.settings.section = entry.sectionId;
      return draft;
    });
    closeSearch();
  };

  const onSearchKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (!searching) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      const entry = results[activeIndex];
      if (entry) {
        e.preventDefault();
        openResult(entry);
      }
    }
  };
  // Escape leaves the search before it leaves Settings. The dialog hears the key
  // first, so it looks for this marker (see Settings.tsx) and lets the nav have it.
  const searchActive = searching || (narrow && searchOpen);
  const onNavKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Escape' || !searchActive) return;
    e.preventDefault();
    e.stopPropagation();
    closeSearch();
  };

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col sm:flex-row">
      <nav
        aria-label={t('settings.title')}
        data-settings-search={searchActive || undefined}
        onKeyDown={onNavKeyDown}
        className={cn(SETTINGS_RAIL, !fullscreen && SETTINGS_RAIL_CORNERS)}
      >
        {/* The window controls float over this row when the rail is on top. */}
        <h4 className="flex h-control-sm shrink-0 items-center px-2 text-sm font-semibold">{t('settings.title')}</h4>
        <div className="flex shrink-0 items-center gap-1 px-1">
          {narrow && !searchOpen ? (
            <>
              <Select
                inputSize="sm"
                value={tab}
                onChange={(e) => onTabChange(e.target.value as SettingsTab)}
                aria-label={t('settings.title')}
                wrapperClassName="min-w-0 flex-1"
                className={SETTINGS_RAIL_FIELD}
              >
                {SETTINGS_SECTIONS.map((section) => (
                  <optgroup key={section.id} label={t(SECTION_LABEL[section.id])}>
                    {section.tabs.filter(tabVisible).map((id) => (
                      <option key={id} value={id}>{t(TAB_META[id].labelKey)}</option>
                    ))}
                  </optgroup>
                ))}
              </Select>
              <IconButton ref={searchButton} className={SETTINGS_RAIL_ICON} aria-label={t('settings.searchPlaceholder')} title={t('settings.searchPlaceholder')} onClick={() => setSearchOpen(true)}>
                <MagnifyingGlassIcon className="h-4 w-4" />
              </IconButton>
            </>
          ) : (
            <>
              <div className="relative min-w-0 flex-1">
                <MagnifyingGlassIcon className={SETTINGS_SEARCH_ICON} />
                <Input
                  type="search"
                  inputSize="sm"
                  role="combobox"
                  autoFocus={narrow}
                  aria-label={t('settings.searchPlaceholder')}
                  aria-expanded={searching}
                  aria-controls="settings-search-listbox"
                  aria-activedescendant={searching && results[activeIndex] ? `settings-search-opt-${activeIndex}` : undefined}
                  placeholder={t('settings.searchPlaceholder')}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={onSearchKeyDown}
                  className={SETTINGS_SEARCH_FIELD}
                />
              </div>
              {narrow && (
                <Button variant="ghost" size="sm" className="shrink-0 px-2" onClick={closeSearch}>{t('common.cancel')}</Button>
              )}
            </>
          )}
        </div>

        {(searching || !narrow) && <div className={SETTINGS_RAIL_LIST}>
          <FluidHover surface="settings" selector="[data-settings-tab]" className={searching ? SETTINGS_RESULT_FILL : undefined}
            selected={searching ? '#settings-search-listbox [aria-selected="true"]' : undefined} />
          {searching ? (
            <div id="settings-search-listbox" className="flex flex-col gap-0.5" role="listbox" aria-label={t('settings.searchPlaceholder')}>
              {results.length === 0 ? (
                <p className="px-2 py-3 text-xs text-muted-foreground">{t('settings.searchNoResults')}</p>
              ) : (
                results.map((entry, i) => {
                  const {icon: Icon} = TAB_META[entry.tab];
                  return (
                    <button
                      key={`${entry.tab}:${entry.sectionId}`}
                      id={`settings-search-opt-${i}`}
                      data-settings-tab={entry.tab}
                      type="button"
                      role="option"
                      aria-selected={i === activeIndex}
                      onMouseEnter={() => setActiveIndex(i)}
                      onClick={() => openResult(entry)}
                      className="flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors"
                    >
                      <span className="flex w-full items-center gap-2">
                        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                        <span className="truncate text-sm">{t(entry.labelKey)}</span>
                      </span>
                      <span className="truncate pl-6 text-[11px] text-muted-foreground">{t(TAB_META[entry.tab].labelKey)}</span>
                    </button>
                  );
                })
              )}
            </div>
          ) : (
            SETTINGS_SECTIONS.map((section) => (
              <div key={section.id} className="flex shrink-0 flex-col gap-0.5">
                <span className="px-2 pb-0.5 pt-2 text-xs font-medium text-muted-foreground">
                  {t(SECTION_LABEL[section.id])}
                </span>
                {section.tabs
                  .filter(tabVisible)
                  .map((id) => {
                    const {labelKey, icon: Icon} = TAB_META[id];
                    return (
                      <Button
                        key={id}
                        data-settings-tab={id}
                        data-active={tab === id || undefined}
                        size="sm"
                        aria-current={tab === id ? 'page' : undefined}
                        variant="ghost"
                        className={cn(SETTINGS_TAB, tab === id && SETTINGS_TAB_ON)}
                        onClick={() => onTabChange(id)}
                      >
                        <Icon className="h-4 w-4 shrink-0" />
                        <span className="truncate">{t(labelKey)}</span>
                      </Button>
                    );
                  })}
              </div>
            ))
          )}
        </div>}
        {!narrow && tabWorks('profile') && <ProfileChip onClick={() => onTabChange('profile')} />}
      </nav>

      {/* The panel wrapper carries the tab's screen-level anchor (`settings-<tab>`),
          so a search result pointing at a screen's top lands here immediately;
          sub-section results resolve to their own inner ids inside the panel. */}
      <div
        id={`settings-${tab}`}
        className={cn('flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-y-auto overscroll-contain px-4 pb-10 sm:px-8 sm:pb-12', SETTINGS_PANEL_INSET)}
      >
        <Panel />
      </div>

      <div className={cn('absolute right-3 top-3 flex items-center gap-1', narrow && SETTINGS_RAIL_CONTROLS)}>
        <IconButton
          aria-label={fullscreen ? t('settings.exitFullscreen') : t('settings.enterFullscreen')}
          title={fullscreen ? t('settings.exitFullscreen') : t('settings.fullscreen')}
          onClick={() => onModeChange(fullscreen ? 'modal' : 'fullscreen')}
        >
          {fullscreen ? <ExitFullScreenIcon className="h-4 w-4" /> : <EnterFullScreenIcon className="h-4 w-4" />}
        </IconButton>
        <IconButton
          aria-label={t('settings.closeSettings')}
          title={t('common.close')}
          onClick={onClose}
        >
          <Cross2Icon className="h-4 w-4" />
        </IconButton>
      </div>
    </div>
  );
}
