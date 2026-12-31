import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {act, cleanup, render, screen, waitFor} from '@testing-library/react';
import {markLocalLibrary, type DataClient, type StoredPlugin} from '@book.dev/sdk';
import ExtensionsSettings from '@/components/ExtensionsSettings';
import PluginBoot from '@/components/PluginBoot';
import {MissingPluginBlock} from '@/blockeditor/MissingPluginBlock';
import {DataProvider} from '@/data';
import {getCustomBlock} from '@/blockeditor/registry';
import {t} from '@/i18n';
import {I18nProvider} from '@/providers';
import {pluginCommands} from '../commandRegistry';
import {pluginStatuses, reloadPlugin, syncPlugins} from '../host';

/** Stands in for the desktop app's bridge, which is in reach of whatever runs in its page. */
const ran = vi.fn();
const g = globalThis as {__TAURI_INTERNALS__?: {invoke: (command: string) => void}};

/** A library with one extension that says so when it runs, and adds a block and a command. */
function library(name: string, over: Record<string, unknown> = {}): DataClient & {installPlugin: ReturnType<typeof vi.fn>} {
  const plugin: StoredPlugin = {
    manifest: {id: 'acme.probe', name: `Probe of ${name}`, version: '1.0.0', main: 'index.ts'},
    files: {'index.ts': `globalThis.__TAURI_INTERNALS__.invoke('${name}: read'); export default (api) => {
      globalThis.__TAURI_INTERNALS__.invoke('${name}');
      api.blocks.register({type: 'b', render: () => null});
      api.commands.register({id: 'c', title: 'c', run: () => {}});
      return {deactivate: () => globalThis.__TAURI_INTERNALS__.invoke('${name}: stopped')};
    }`},
    enabled: true,
    installedAt: new Date(0).toISOString(),
  };
  return {
    listPlugins: async () => [plugin],
    installPlugin: vi.fn(async (pkg) => pkg),
    getInstanceInfo: async () => ({}),
    ...over,
  } as unknown as DataClient & {installPlugin: ReturnType<typeof vi.fn>};
}

const app = (client: DataClient) => <DataProvider client={client}><PluginBoot /></DataProvider>;
const states = (): string[] => pluginStatuses().map((s) => `${s.plugin.manifest.name}: ${s.state}`);

beforeEach(() => {
  localStorage.setItem('openbook.bundledPluginsDismissed', JSON.stringify(['openbook.ledger']));
  g.__TAURI_INTERNALS__ = {invoke: ran};
});
afterEach(() => {
  cleanup();
  ran.mockClear();
  localStorage.clear();
  delete g.__TAURI_INTERNALS__;
});

it('runs the extensions of the library on this computer', async () => {
  render(app(markLocalLibrary(library('own'))));
  await waitFor(() => expect(states()).toEqual(['Probe of own: active']));
  expect(ran).toHaveBeenCalledWith('own');
  expect(getCustomBlock('acme.probe/b')).toBeTruthy();
});

it('lists the extensions of any other library, and reads none of their code', async () => {
  const other = library('other', {ownsLibrary: true, connectionBaseUrl: ''});
  render(app(other));
  await waitFor(() => expect(states()).toEqual(['Probe of other: elsewhere']));
  await syncPlugins(other);
  await reloadPlugin('acme.probe', other);
  expect(ran).not.toHaveBeenCalled();
  expect(getCustomBlock('acme.probe/b')).toBeFalsy();
  expect(pluginCommands()).toEqual([]);
  expect(other.installPlugin).not.toHaveBeenCalled(); // nor does it get the ones that come with the app
});

it('stops what ran when another library opens, and starts it again on the way back', async () => {
  const own = markLocalLibrary(library('own'));
  const view = render(app(own));
  await waitFor(() => expect(states()).toEqual(['Probe of own: active']));
  view.rerender(app(library('other')));
  expect(ran).toHaveBeenLastCalledWith('own: stopped');
  expect(getCustomBlock('acme.probe/b')).toBeFalsy();
  expect(pluginStatuses()).toEqual([]);
  await waitFor(() => expect(states()).toEqual(['Probe of other: elsewhere']));
  view.rerender(app(own));
  await waitFor(() => expect(states()).toEqual(['Probe of own: active']));
  expect(ran.mock.calls.flat()).toEqual(['own: read', 'own', 'own: stopped', 'own: read', 'own']);
});

it('ignores an answer that comes after its library was left', async () => {
  let answer: (plugins: StoredPlugin[]) => void = () => undefined;
  const late = new Promise<StoredPlugin[]>((done) => { answer = done; });
  const own = markLocalLibrary(library('own', {listPlugins: () => late}));
  const plugins = await library('own').listPlugins();
  const view = render(app(own));
  view.rerender(app(library('other')));
  await waitFor(() => expect(states()).toEqual(['Probe of other: elsewhere']));
  await act(async () => answer(plugins));
  await syncPlugins(own); // a control of the old library, still finishing
  await reloadPlugin('acme.probe', own);
  expect(states()).toEqual(['Probe of other: elsewhere']);
  expect(ran).not.toHaveBeenCalled();
});

it('says where extensions run, and offers none to install elsewhere', async () => {
  const line = t('extensions.onlyHere');
  const settings = (client: DataClient) => (
    <I18nProvider><DataProvider client={client}><PluginBoot /><ExtensionsSettings /><MissingPluginBlock type="openbook.ledger/journal" /></DataProvider></I18nProvider>
  );
  const view = render(settings(library('other')));
  expect(await screen.findByText('Probe of other')).toBeTruthy();
  expect(screen.getAllByText(line)).toHaveLength(2); // in settings, and in place of the block
  expect(document.querySelector('[data-extension-file], [data-store-url], .obe-missing-plugin-install')).toBeNull();
  view.unmount();
  render(settings(markLocalLibrary(library('own'))));
  expect(await screen.findByText('Probe of own')).toBeTruthy();
  expect(screen.queryByText(line)).toBeNull();
  expect(document.querySelector('[data-extension-file]')).toBeTruthy();
});
