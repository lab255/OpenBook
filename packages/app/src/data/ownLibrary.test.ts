import {expect, it, vi} from 'vitest';

const h = vi.hoisted(() => ({managed: true, asked: [] as unknown[]}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args?: unknown) => {
    if (command === 'server_info') return {managed: h.managed};
    h.asked.push([command, args]);
    throw 'busy';
  },
}));

import {ownLibraryHere} from './ownLibrary';

it('the app asks about a new owner where it runs the library’s server, and only there', async () => {
  const own = await ownLibraryHere();
  await expect(own!('jws', 'de')).rejects.toBe('busy');
  expect(h.asked).toEqual([['library_own', {identity: 'jws', language: 'de'}]]);
  h.managed = false;
  expect(await ownLibraryHere()).toBeUndefined();
});
