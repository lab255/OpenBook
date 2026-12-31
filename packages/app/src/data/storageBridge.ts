import {invoke} from '@tauri-apps/api/core';
import {emit} from '@tauri-apps/api/event';
import {getCurrentWindow} from '@tauri-apps/api/window';

type FlushResult = 'saved' | 'unchanged' | 'failed';

let mainFlush: ReturnType<typeof watchSettings> | undefined;

export function startSettingsExport() {
  const main = getCurrentWindow();
  if (main.label === 'main') {
    const flush = watchSettings(localStorage, (settings) => invoke('save_web_settings', {settings}));
    mainFlush = flush;
    let notice: number | undefined;
    void main.listen('update-in-main', async () => {
      const {isToastOpen, showToast, t} = await import('@book.dev/ui');
      if (notice !== undefined && isToastOpen(notice)) return;
      notice = showToast({message: t('updates.inMainWindow'), durationMs: Infinity});
    });
    void main.listen<{force: boolean} | null>('flush-web-settings', async ({payload}) => {
      const result = await flush(payload?.force === true);
      await emit('web-settings-flushed', result);
    });
  }
}

// v1 inventory in docs/macos-settings.md. Treat even preferences as sensitive:
// URLs, plugin storage and user-entered values can contain credentials.
const keys = new Set([
  'theme', 'hud',
  'openbook.locale', 'openbook.appearance', 'openbook.theme', 'openbook.preferences',
  'openbook.currentPageId', 'openbook.recents', 'openbook.favorites', 'openbook.iconRecents',
  'openbook.sidebar.sections', 'openbook.onboarding.publishNudge', 'openbook.home.widgets',
  'openbook.deviceId', 'openbook.accounts', 'openbook.accounts.active',
  'openbook.serverUrl', 'openbook.guestName', 'openbook.accountUrl',
  'openbook.libraries', 'openbook.libraries.device', 'openbook.workspaces', 'openbook.forwarding.enabled', 'openbook.forwarding.audience', 'openbook.forwarding.account',
  'openbook.forwarding.signedOut', 'openbook.forwarding.keepAwake', 'openbook.accounts.former', 'openbook.signInServers',
  'openbook.trustedRegistries', 'openbook.pluginStores', 'openbook.storeRevocations',
  'openbook.storePluginProvenance', 'openbook.bundledPluginsDismissed',
  'updates.cadence', 'updates.securityOnly', 'updates.advisorySnooze', 'updates.dismissedAdvisoryIds',
  'updates.lastSeenAdvisory', 'updates.majorAnnounced', 'updates.latestMajorSeen',
]);
const prefixes = [
  'openbook.forwarding.pendingUnbind:', 'openbook.plugin.', 'openbook.groupsync.',
  'openbook.icon.', 'openbook.pagetheme.', 'openbook.cover.', 'openbook.pagefont.', 'openbook.fullwidth.',
  'ob.board.lanes.', 'ob.timeline.bands.', 'ob.timeline.scale.',
];
const carries = (name: string) => keys.has(name) || prefixes.some((prefix) => name.startsWith(prefix));
const completed = 'openbook.settingsImported.v1';

function snapshot(storage: Storage): string {
  const values: Record<string, string> = {};
  for (let i = 0; i < storage.length; i++) {
    const name = storage.key(i);
    if (!name || !carries(name)) continue;
    const value = storage.getItem(name);
    if (value !== null) values[name] = value;
  }
  return JSON.stringify({version: 1, values});
}

// Only the main window owns the writer. Await it directly: a broadcast
// shutdown acknowledgement cannot prove the current settings were saved.
export async function prepareSettingsHandoff(): Promise<boolean> {
  if (!mainFlush || await mainFlush(true) !== 'saved') return false;
  const expected = snapshot(localStorage);
  const status = await invoke<{decryptable: boolean}>('web_settings_status', {expected});
  // A Keychain prompt may have kept this open while another window edited.
  return status.decryptable === true && expected === snapshot(localStorage);
}

// Called only by the future identity's hidden, same-origin bootstrap, before
// even index.html (which reads theme). An interrupted load never opens the UI.
export async function importSettingsOnce(
  storage: Storage,
  load: () => Promise<string> = () => invoke<string>('load_web_settings')
): Promise<void> {
  if (storage.getItem(completed) === '1') return;
  const data = JSON.parse(await load());
  const values = data?.values;
  if (
    data?.version !== 1 ||
    !values ||
    typeof values !== 'object' ||
    Array.isArray(values) ||
    Object.entries(values).some(([name, value]) => !carries(name) || typeof value !== 'string')
  ) {
    throw new Error('Unsupported OpenBook settings snapshot');
  }
  for (const [name, value] of Object.entries<string>(values)) {
    // Never attach a pre-existing orphaned access token to an imported URL.
    if (name === 'openbook.serverUrl' && storage.getItem('openbook.serverToken') !== null) continue;
    if (storage.getItem(name) === null) storage.setItem(name, value);
  }
  // Last write, in the same store. Retrying after quota failure or a crash
  // fills the remaining holes. Later launches respect intentional deletions.
  storage.setItem(completed, '1');
}

export function watchSettings(storage: Storage, save: (settings: string) => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve<FlushResult>('unchanged');
  let last: string | undefined;
  let retryAfter = 0;

  // Serialize blur/quit behind any in-flight write and read the latest values
  // only when ready to save. Never acknowledge quit ahead of an earlier write.
  // An explicit handoff can require a fresh write even if settings match the
  // last save. It must still respect a Keychain failure cooldown.
  function flush(force = false) {
    clearTimeout(timer);
    timer = undefined;
    pending = pending.then(async (): Promise<FlushResult> => {
      if (Date.now() < retryAfter) return 'failed';
      try {
        const next = snapshot(storage);
        if (!force && next === last) return 'unchanged';
        await save(next);
        last = next;
        return 'saved';
      } catch {
        // Regaining focus after a denied Keychain prompt must not cause a
        // prompt loop. Keep the last file and retry on a later change or focus.
        retryAfter = Date.now() + 60_000;
        console.warn('OpenBook could not save macOS migration settings. Check Keychain access and disk space.');
        return 'failed';
      }
    });
    return pending;
  }

  function refresh() {
    // Bound both the serialization cost and the write rate under continuous
    // changes. A trailing debounce alone could starve a long editing session.
    timer ??= setTimeout(flush, 1500);
  }

  // WebKit only sends storage events to *other* windows. Observe this
  // window's successful mutations too. Leave sessionStorage alone.
  const proto = Storage.prototype;
  const {setItem, removeItem, clear} = proto;
  proto.setItem = function (name, value) {
    setItem.call(this, name, value);
    if (this === storage && typeof name === 'string' && carries(name)) refresh();
  };
  proto.removeItem = function (name) {
    removeItem.call(this, name);
    if (this === storage && typeof name === 'string' && carries(name)) refresh();
  };
  proto.clear = function () {
    clear.call(this);
    if (this === storage) refresh();
  };
  window.addEventListener('storage', refresh);
  window.addEventListener('focus', refresh);
  window.addEventListener('blur', () => void flush());
  void flush();
  return flush;
}
