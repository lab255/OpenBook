import {describe, it, expect, afterEach, beforeEach, vi} from 'vitest';
import {act, render, screen, cleanup, fireEvent} from '@testing-library/react';
import type {DataClient} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import Settings from '../Settings';
import SettingsPanel from '../SettingsPanel';
import {ConfirmProvider, HudProvider, I18nProvider, PlatformCapabilitiesProvider, PreferencesProvider, useHud, type PlatformCapabilities} from '@/providers';

// Somebody who can change the library. Which tabs work for them is decided for real.
vi.mock('@/lib/useCanWrite', async (original) => ({...await original<object>(), useWriteAccess: () => 'yes'}));
const noop = () => {};
const client = {getInstanceInfo: () => new Promise(() => {})} as unknown as DataClient;

function renderPanel(
  tab: Parameters<typeof SettingsPanel>[0]['tab'],
  onTabChange: (tab: Parameters<typeof SettingsPanel>[0]['tab']) => void = noop,
  platform: PlatformCapabilities = {},
) {
  return render(
    <I18nProvider>
      <HudProvider>
        <PreferencesProvider>
          {/* Several tabs ask through useConfirm; in the app the whole modal is
              nested in ConfirmProvider. */}
          <PlatformCapabilitiesProvider value={platform}>
            <ConfirmProvider>
              <DataProvider client={client}>
                <SettingsPanel tab={tab} onTabChange={onTabChange} mode="modal" onModeChange={noop} onClose={noop} />
              </DataProvider>
            </ConfirmProvider>
          </PlatformCapabilitiesProvider>
        </PreferencesProvider>
      </HudProvider>
    </I18nProvider>,
  );
}

describe('SettingsPanel', () => {
  afterEach(() => cleanup());

  it('renders the four grouped section headers in the nav', () => {
    renderPanel('general');
    expect(screen.getByText('Preferences')).toBeTruthy();
    expect(screen.getByText('You')).toBeTruthy();
    expect(screen.getByText('Library')).toBeTruthy();
    expect(screen.getByText('Advanced')).toBeTruthy();
  });

  it('renders the active panel (General) and its sections', () => {
    renderPanel('general');
    // The General screen's behavior section + a wired toggle.
    expect(screen.getByText('Behavior')).toBeTruthy();
    expect(screen.getByText('Confirm before trashing pages')).toBeTruthy();
  });

  it.each([true, false])('has Updates, in the rail and in search, only where the app can update itself (%s)', (can) => {
    localStorage.setItem('updates.cadence', 'never');
    renderPanel('updates', noop, can ? {updates: {
      getAppVersion: async () => '4.4.0',
      checkForUpdate: async () => ({status: 'up-to-date'}),
      downloadAndInstall: async () => false,
      relaunch: async () => {},
    }} : {});
    expect(screen.queryAllByRole('button', {name: 'Updates'})).toHaveLength(can ? 1 : 0);
    // A link to it still opens Settings.
    expect(screen.getByRole('heading', {level: 3}).textContent).toBe(can ? 'Updates' : 'General');
    fireEvent.change(screen.getByPlaceholderText('Search settings…'), {target: {value: 'automatic updates'}});
    expect(screen.queryAllByRole('option')).toHaveLength(can ? 1 : 0);
  });

  it('keeps retired stub tabs (Sign up / Support / Integrations) out of the rail', () => {
    renderPanel('general');
    expect(screen.queryByText('Sign up')).toBeNull();
    expect(screen.queryByText('Support OpenBook')).toBeNull();
    expect(screen.queryByText('Integrations')).toBeNull();
  });

  it('replaces the rail with matching setting rows while searching', () => {
    renderPanel('general');
    const search = screen.getByPlaceholderText('Search settings…');
    // The group headers show in the normal rail…
    expect(screen.getByText('Preferences')).toBeTruthy();
    fireEvent.change(search, {target: {value: 'sharing'}});
    // …and are replaced by result rows once a query is typed.
    expect(screen.queryByText('Preferences')).toBeNull();
    expect(screen.getAllByRole('option').length).toBeGreaterThan(0);
  });

  it('shows a no-results message for a non-matching query', () => {
    renderPanel('general');
    const search = screen.getByPlaceholderText('Search settings…');
    fireEvent.change(search, {target: {value: 'zzzznomatch'}});
    expect(screen.getByText('No settings match your search.')).toBeTruthy();
  });

  it('activates a result → switches tab (onTabChange)', () => {
    const onTabChange = vi.fn();
    renderPanel('general', onTabChange);
    const search = screen.getByPlaceholderText('Search settings…');
    fireEvent.change(search, {target: {value: 'diagnostics'}});
    fireEvent.click(screen.getAllByRole('option')[0]);
    expect(onTabChange).toHaveBeenCalledWith('diagnostics');
  });

  it('marks the open tab for assistive technology', () => {
    renderPanel('general');
    expect(screen.getByRole('button', {name: 'General'}).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', {name: 'Appearance'}).getAttribute('aria-current')).toBeNull();
  });

  it('marks the open tab by colour, not weight', () => {
    renderPanel('general');
    const weights = (name: string) => screen.getByRole('button', {name}).className.split(' ').filter((c) => /^font-/.test(c));
    expect(weights('General')).toEqual(['font-normal']);
    expect(weights('Appearance')).toEqual(['font-normal']);
  });

  describe('narrow layout', () => {
    beforeEach(() => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query.includes('max-width: 639px'), media: query,
        addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop,
      }));
    });
    afterEach(() => vi.unstubAllGlobals());

    it('swaps the tab list for a picker and keeps search one tap away', () => {
      const onTabChange = vi.fn();
      renderPanel('general', onTabChange);
      expect(screen.queryByRole('button', {name: 'Appearance'})).toBeNull();
      expect(screen.getByRole('combobox', {name: 'Settings'}).textContent).toContain('General');
      fireEvent.click(screen.getByRole('button', {name: 'Search settings…'}));
      const search = screen.getByRole('combobox', {name: 'Search settings…'});
      expect(document.activeElement).toBe(search);
      fireEvent.change(search, {target: {value: 'diagnostics'}});
      fireEvent.click(screen.getAllByRole('option')[0]);
      expect(onTabChange).toHaveBeenCalledWith('diagnostics');
      expect(screen.queryByRole('combobox', {name: 'Search settings…'})).toBeNull();
    });

    it.each(['Escape', 'Cancel'])('closes search with %s and returns focus to its button', (how) => {
      renderPanel('general');
      fireEvent.click(screen.getByRole('button', {name: 'Search settings…'}));
      if (how === 'Escape') fireEvent.keyDown(screen.getByRole('combobox', {name: 'Search settings…'}), {key: 'Escape'});
      else fireEvent.click(screen.getByRole('button', {name: 'Cancel'}));
      expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Search settings…'}));
    });

    // Radix hears Escape on the document before the field does, so this needs the real dialog.
    it('closes only the search with Escape, then Settings with the next one', () => {
      let hud: ReturnType<typeof useHud>;
      const Open = () => {
        hud = useHud();
        return null;
      };
      render(
        <I18nProvider>
          <HudProvider>
            <PreferencesProvider>
              <ConfirmProvider><DataProvider client={client}><Open /><Settings /></DataProvider></ConfirmProvider>
            </PreferencesProvider>
          </HudProvider>
        </I18nProvider>,
      );
      act(() => hud.setHud((draft) => {
        draft.settings.open = true;
        return draft;
      }));
      const escape = () => fireEvent.keyDown(document.activeElement!, {key: 'Escape'});
      for (const focus of ['Search settings…', 'Cancel']) {
        fireEvent.click(screen.getByRole('button', {name: 'Search settings…'}));
        screen.getByRole(focus === 'Cancel' ? 'button' : 'combobox', {name: focus}).focus();
        escape();
        expect(hud!.hud.settings.open).toBe(true);
        expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Search settings…'}));
      }
      escape();
      expect(hud!.hud.settings.open).toBe(false);
    });
  });
});
