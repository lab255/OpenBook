import {inAppWindow} from './inAppWindow';
import {saveBeforeLeaving, type LeaveState} from './saveBeforeLeaving';

declare global {
  interface Window {
    /** One more state of the save step `run`, the one after the `seen` that the window has. */
    openbookSave?: (run: number, round: number, seen: number) => Promise<LeaveState>;
  }
}

/**
 * In a window of the app the page saves when the window asks, before it closes or reloads and
 * before the app quits (src-tauri/src/library_window/save.js). The window gets one state for
 * each call, until it has the answer. It asks again in the same `round` after a question
 * elsewhere; nothing that was given up is asked about twice then. This stays, even if the page
 * shows its error screen.
 */
export function saveForWindow(): void {
  if (!inAppWindow()) return;
  const runs = new Map<number, {states: LeaveState[]; more: () => void}>();
  let last = {round: -1, given: new Set<string>()};
  const start = (run: number, round: number) => {
    if (round !== last.round) last = {round, given: new Set()};
    const news = {states: [] as LeaveState[], more: () => {}};
    runs.set(run, news);
    void saveBeforeLeaving((state) => { news.states.push(state); news.more(); }, last.given);
    return news;
  };
  window.openbookSave = async (run, round, seen) => {
    const news = runs.get(run) ?? start(run, round);
    while (news.states.length <= seen) await new Promise<void>((more) => { news.more = more; });
    const state = news.states[seen];
    if (state !== 'asking' && state !== 'saving') runs.delete(run);
    return state;
  };
}
