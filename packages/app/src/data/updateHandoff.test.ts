import {afterEach, expect, it, vi} from 'vitest';
import {clearMocks, mockIPC, mockWindows} from '@tauri-apps/api/mocks';
import {startSettingsExport} from './storageBridge';
import {createDesktopUpdates} from './updates';

vi.mock('@book.dev/ui', () => ({checkForUpdateViaAccount: vi.fn()}));

afterEach(() => {
  clearMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// Use the installed updater's check(), Update.rawJson, download and install.
// Only the native IPC boundary is simulated. No real storage or Keychain.
async function desktop(target: string, marker: unknown, version = '4.5.0', label = 'main') {
  vi.stubGlobal('window', Object.assign(new EventTarget(), {crypto}));
  vi.stubGlobal('Storage', class {});
  vi.stubGlobal('localStorage', {length: 0});
  if (target === 'darwin') Object.assign(window, {__OPENBOOK_MAC_BRIDGE__: true});
  mockWindows(label);
  const calls: string[] = [];
  const state = {failWrite: false, readable: true};
  let saved: unknown;
  mockIPC((cmd, args) => {
    calls.push(cmd);
    switch (cmd) {
    case 'plugin:updater|check':
      return {rid: 1, currentVersion: '4.4.0', version, rawJson: {
        version, openbookMacBundleId: marker,
        platforms: {'darwin-aarch64': {url: 'https://example.org/OpenBook.app.tar.gz', signature: 'fixture'}},
      }};
    case 'update_target': return {target, arch: 'aarch64'};
    case 'plugin:updater|download': return 2;
    case 'save_web_settings':
      if (state.failWrite) throw new Error('disk full');
      saved = (args as {settings: string}).settings;
      break;
    case 'web_settings_status':
      return {decryptable: state.readable && saved === (args as {expected: string}).expected};
    }
  }, {shouldMockEvents: true});
  startSettingsExport();
  await Promise.resolve();
  if (label === 'main') expect(saved).toBe('{"version":1,"values":{}}');
  calls.length = 0;
  const {backgroundChecks, downloadAndInstall: install} = createDesktopUpdates();
  return {state, calls, install, backgroundChecks};
}

it.each([
  ['windows', 'pub.book.open'], ['linux', 'pub.book.open'],
  ['darwin', undefined], ['darwin', true], ['darwin', 'future'],
] as const)('leaves the ordinary installer alone on %s with marker %s', async (target, marker) => {
  const {calls, install} = await desktop(target, marker);
  await expect(install()).resolves.toBe(true);
  expect(calls).toContain('plugin:updater|download_and_install');
  expect(calls).not.toContain('save_web_settings');
  expect(calls).not.toContain('web_settings_status');
});

it('redirects a marked secondary window before download and leaves scheduling to main', async () => {
  const {calls, install, backgroundChecks} = await desktop('darwin', 'pub.book.open', '5.0.0', 'win-2');
  expect(backgroundChecks).toBe(false);
  const beforeInstall = vi.fn();
  await expect(install({major: 5, beforeInstall})).rejects.toThrow('OPENBOOK_UPDATE_IN_MAIN');
  expect(beforeInstall).not.toHaveBeenCalled();
  expect(calls).toEqual(['plugin:updater|check', 'update_target', 'focus_update_window', 'plugin:resources|close']);
});

it('forces a fresh write after Restart and checks that snapshot before installing', async () => {
  const {calls, install} = await desktop('darwin', 'pub.book.open', '5.0.0');
  await install({major: 5, beforeInstall: async () => { calls.push('Restart'); }});
  expect(calls).toEqual([
    'plugin:updater|check', 'update_target', 'plugin:updater|download', 'Restart',
    'save_web_settings', 'web_settings_status', 'plugin:updater|install', 'plugin:resources|close',
  ]);
});

it.each(['write', 'read'])('blocks a marked patch on %s failure and lets the user retry', async (failure) => {
  vi.useFakeTimers();
  const {calls, state, install} = await desktop('darwin', 'pub.book.open');
  state.failWrite = failure === 'write';
  state.readable = failure !== 'read';
  await expect(install()).rejects.toThrow('OPENBOOK_SETTINGS_SAVE_FAILED');
  expect(calls).not.toContain('plugin:updater|install');
  expect(calls).not.toContain('plugin:updater|download_and_install');
  state.failWrite = false;
  state.readable = true;
  vi.advanceTimersByTime(60_000);
  await expect(install()).resolves.toBe(true);
  expect(calls).toContain('plugin:updater|install');
});
