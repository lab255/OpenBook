import {afterEach, expect, it, vi} from 'vitest';
import {importSettingsOnce, watchSettings} from './storageBridge';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('resumes a partial import, preserves current values and never revives later deletions', async () => {
  const store = new Map([['theme', 'dark']]);
  const storage = {
    getItem: (name: string) => store.get(name) ?? null,
    setItem(name: string, value: string) {
      if (name === 'hud' && !store.has('interrupted')) {
        store.set('interrupted', '1');
        throw new Error('quota');
      }
      store.set(name, value);
    },
  } as Storage;
  const values = {theme: 'light', 'openbook.locale': 'fr', hud: '{}'};
  const load = vi.fn(async () => JSON.stringify({version: 1, values}));
  await expect(importSettingsOnce(storage, async () => JSON.stringify({version: 2, values}))).rejects.toThrow('Unsupported');
  expect(store.size).toBe(1);
  await expect(importSettingsOnce(storage, load)).rejects.toThrow('quota');
  expect(store.get('openbook.locale')).toBe('fr');
  await importSettingsOnce(storage, load);
  expect(store.get('theme')).toBe('dark');
  expect(store.get('hud')).toBe('{}');
  store.delete('hud');
  await importSettingsOnce(storage, load);
  expect(store.has('hud')).toBe(false);
  expect(load).toHaveBeenCalledTimes(2);
});

it('serializes refreshes, includes opaque library settings and omits tokens, transient and unknown keys', async () => {
  class MemoryStorage {
    values = new Map<string, string>();
    get length() { return this.values.size; }
    key(i: number) { return [...this.values.keys()][i] ?? null; }
    getItem(name: string) { return this.values.get(name) ?? null; }
    setItem(name: string, value: string) { this.values.set(name, value); }
    removeItem(name: string) { this.values.delete(name); }
    clear() { this.values.clear(); }
  }
  vi.useFakeTimers();
  vi.stubGlobal('Storage', MemoryStorage);
  vi.stubGlobal('window', new EventTarget());
  const localStorage = new MemoryStorage();
  const saved: string[] = [];
  const first = Promise.withResolvers<void>();
  localStorage.setItem('openbook.libraries', '[{"serverUrl":"https://user:pass@example.org"}]');
  for (const key of [
    'openbook.serverTokens',
    'openbook.serverToken',
    'openbook.account.token.id',
    'openbook.account',
    'openbook.account.handoff',
    'openbook.dev.forwarding.site-identity.id',
    'ob.geocode.cache.v1',
    'unknown',
  ]) {
    localStorage.setItem(key, 'omit');
  }
  const quit = watchSettings(localStorage, async (value) => {
    saved.push(value);
    if (saved.length === 1) await first.promise;
  });
  await Promise.resolve();
  expect(JSON.parse(saved[0]).values).toEqual({'openbook.libraries': localStorage.getItem('openbook.libraries')});
  localStorage.removeItem('openbook.libraries');
  localStorage.setItem('openbook.plugin.demo.color', 'red');
  await Promise.resolve();
  expect(saved).toHaveLength(1);
  first.resolve();
  await vi.advanceTimersByTimeAsync(1499);
  expect(saved).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(saved).toHaveLength(2);
  expect(JSON.parse(saved[1])).toEqual({version: 1, values: {'openbook.plugin.demo.color': 'red'}});
  localStorage.values.set('theme', 'dark');
  window.dispatchEvent(new Event('storage'));
  window.dispatchEvent(new Event('blur'));
  await vi.advanceTimersByTimeAsync(0);
  expect(saved).toHaveLength(3);
  expect(JSON.parse(saved[2]).values.theme).toBe('dark');
  localStorage.clear();
  await expect(quit()).resolves.toBe('saved');
  await expect(quit()).resolves.toBe('unchanged');
  expect(saved).toHaveLength(4);
  expect(vi.getTimerCount()).toBe(0);
  expect(JSON.parse(saved[3]).values).toEqual({});
});

it('forces a fresh handoff but reports failure during a denied save and its cooldown', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('Storage', class {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const save = vi.fn(async () => {});
  const flush = watchSettings({length: 0} as Storage, save);
  await expect(flush()).resolves.toBe('unchanged'); // initial export already completed
  save.mockRejectedValueOnce(new Error('denied'));
  await expect(flush(true)).resolves.toBe('failed');
  await expect(flush(true)).resolves.toBe('failed');
  expect(save).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(60_000);
  await expect(flush(true)).resolves.toBe('saved');
  expect(save).toHaveBeenCalledTimes(3);
});
