import {invoke} from '@tauri-apps/api/core';
import {getCurrentWindow} from '@tauri-apps/api/window';
import {saveBeforeLeaving, type useTranslation} from '@book.dev/ui';

type Translate = ReturnType<typeof useTranslation>['t'];

let listening: Promise<unknown> | undefined;

/**
 * This window's part in quitting, and in closing on its own (src-tauri/src/quit.rs): the
 * host asks, the window saves and answers. The host only waits for windows that have called
 * this. Call it again when the language changes. It keeps listening even if the app shows
 * its error screen.
 */
export async function readyToQuit(t: Translate): Promise<void> {
  // The host asks again after someone answered a question elsewhere: they had time to type.
  let last = {round: 0, given: new Set<string>()};
  listening ??= getCurrentWindow().listen<{round: number}>('save-before-quit', ({payload: {round}}) => {
    if (last.round !== round) last = {round, given: new Set()};
    void saveBeforeLeaving((state) => void invoke('quit_reply', {round, state}), last.given);
  });
  await listening;
  await invoke('quit_ready', {texts: {
    title: t('leave.title'),
    body: t('leave.body'),
    keep: t('leave.keep'),
    quit: t('leave.quit'),
    restart: t('leave.restart'),
    close: t('leave.close'),
  }});
}
