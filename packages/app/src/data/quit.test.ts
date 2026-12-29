import {afterEach, expect, it, vi} from 'vitest';
import {emit} from '@tauri-apps/api/event';
import {clearMocks, mockIPC, mockWindows} from '@tauri-apps/api/mocks';
import {readyToQuit} from './quit';

vi.mock('@book.dev/ui', () => ({
  saveBeforeLeaving: async (report: (state: string) => void, given: Set<string>) => { report('saving'); given.add('p'); report(`saved ${given.size}`); },
}));
afterEach(() => { clearMocks(); vi.unstubAllGlobals(); });

it('answers the host once per question, in the current language', async () => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), {crypto}));
  mockWindows('win-2');
  const calls: unknown[] = [];
  mockIPC((cmd, args) => { calls.push([cmd, args]); }, {shouldMockEvents: true});
  const inLanguage = (language: string) => readyToQuit(((key: string) => `${language} ${key}`) as never);
  await inLanguage('en');
  await inLanguage('de');
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(['quit_ready', {texts: {
    title: 'de leave.title', body: 'de leave.body', keep: 'de leave.keep', quit: 'de leave.quit', restart: 'de leave.restart', close: 'de leave.close',
  }}]);
  calls.length = 0;
  await emit('save-before-quit', {round: 7});
  await vi.waitFor(() => expect(calls).toEqual([
    ['quit_reply', {round: 7, state: 'saving'}],
    ['quit_reply', {round: 7, state: 'saved 1'}],
  ]));
});
