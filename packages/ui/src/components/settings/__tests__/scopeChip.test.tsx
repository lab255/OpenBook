import {cleanup, render} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {I18nProvider} from '@/providers/I18nProvider';
import {PlatformCapabilitiesProvider, type PlatformCapabilities} from '@/providers/PlatformCapabilitiesProvider';
import {ScopeChip, type SettingsScope} from '../primitives';

const platform = vi.hoisted(() => ({mac: true}));
vi.mock('@/lib/shortcuts', async (original) => ({
  ...await original<typeof import('@/lib/shortcuts')>(),
  get isMacPlatform() { return platform.mac; },
}));
afterEach(cleanup);

const APP = {account: {redirectUri: 'openbook://auth-callback'}} as PlatformCapabilities;
const chip = (host: PlatformCapabilities, mac: boolean, scope: SettingsScope = 'device') => {
  platform.mac = mac;
  const {container, unmount} = render(<I18nProvider><PlatformCapabilitiesProvider value={host}><ScopeChip scope={scope} /></PlatformCapabilitiesProvider></I18nProvider>);
  const text = container.textContent;
  unmount();
  return text;
};

it('names the Mac in the Mac app only, and only for a device', () => {
  expect(chip(APP, true)).toBe('This Mac');
  expect(chip(APP, false)).toBe('This device');
  expect(chip({}, true)).toBe('This device');
  expect(chip(APP, true, 'library')).not.toContain('Mac');
});
