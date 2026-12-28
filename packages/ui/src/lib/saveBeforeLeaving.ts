import {pendingWrites, type PendingWrite} from '@book.dev/sdk';
import {meetingSessionsStoring, stopAllMeetingSessions} from '@/blockeditor/meetingSessions';
import {conflictedPageIds, confirmPageLeave} from './pageDocActions';
import {flushPageSaves, openPageIds, pageHasUnsavedEdits, schemaSavePending} from './pageSaveStatus';
import {waitForSave} from './saveDeadline';

/**
 * What a window tells its host while it gets ready to go. `asking` and `saving` are news on
 * the way: a host may hide the window at `saving`, and must leave it up while `asking`.
 */
export type LeaveState = 'asking' | 'saving' | LeaveAnswer;
/** `saved`: go ahead. `stay`: the person chose to stay. `failed`: something isn't on the server. */
export type LeaveAnswer = 'saved' | 'stay' | 'failed';

/** A little under the host's own three seconds, so that the host hears an answer, not silence. */
export const LEAVE_LIMIT_MS = 2800;
const RETRY_MS = 100;
const nextTask = (ms = 0) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/** Fields that save when you leave them (cells, column names, settings) save as if you had. */
function leaveField(): () => void {
  const field = document.activeElement;
  if (!(field instanceof HTMLElement) || field === document.body) return () => {};
  field.blur();
  return () => { if (field.isConnected) field.focus({preventScroll: true}); };
}

// An open page retries its own content and title and knows when they have arrived.
const retriedByPage = ({method, path}: PendingWrite): boolean => {
  const id = /^\/api\/pages\/([^/]+)$/.exec(path)?.[1];
  return !!id && (method === 'PUT' || method === 'PATCH') && openPageIds().includes(decodeURIComponent(id));
};

let question: Promise<boolean> | undefined;

/**
 * Saves everything in this window and says how it went. The one step before every way out;
 * any host can call it: report each state, then act on the answer.
 *
 * A page in conflict keeps its own question, asked first and once, however often the host
 * calls. Recordings stop, and their sound is stored like any other change.
 */
export async function saveBeforeLeaving(report: (state: LeaveState) => void = () => {}, limitMs = LEAVE_LIMIT_MS): Promise<LeaveAnswer> {
  const answer = (state: LeaveAnswer): LeaveAnswer => { report(state); return state; };
  const abandoned = new Set(conflictedPageIds());
  if (abandoned.size) {
    report('asking');
    question ??= confirmPageLeave(abandoned).finally(() => { question = undefined; });
    if (!await question) return answer('stay');
  }
  report('saving');
  const deadline = Date.now() + limitMs;
  stopAllMeetingSessions();
  const returnToField = leaveField();
  let refused = false;
  const watched = new Set<PendingWrite>();
  const watch = (): Promise<unknown> => Promise.all(pendingWrites().map(write => {
    if (watched.has(write)) return write.done;
    watched.add(write);
    return write.done.then(accepted => { if (!accepted && !retriedByPage(write)) refused = true; });
  }));

  while (Date.now() < deadline) {
    await nextTask(); // What leaving the field, or the last answer, set in motion starts first.
    const pages = openPageIds().filter(id => !abandoned.has(id) && pageHasUnsavedEdits(id));
    const writes = watch();
    await waitForSave(Promise.all(pages.map(id => flushPageSaves(id).catch(() => undefined))), deadline);
    await waitForSave(Promise.all([writes, watch()]), deadline);
    await nextTask();
    // A conflict found just now needs an answer in the window, not another try.
    if (refused || conflictedPageIds().some(id => !abandoned.has(id))) break;
    if (!pendingWrites().length && !schemaSavePending() && !meetingSessionsStoring()
      && !openPageIds().some(id => !abandoned.has(id) && pageHasUnsavedEdits(id))) return answer('saved');
    await nextTask(RETRY_MS);
  }
  returnToField();
  return answer('failed');
}
