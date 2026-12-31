import {followWrites, pendingWrites, type PendingWrite} from '@book.dev/sdk';
import {schemaSaves} from '@/components/database/saveDatabaseSchema';
import {meetingSessionsStoring, stopAllMeetingSessions} from '@/blockeditor/meetingSessions';
import {conflictedPageIds, confirmPageLeave} from './pageDocActions';
import {flushPageSaves, openPageIds, pageHasUnsavedEdits} from './pageSaveStatus';
import {waitForSave} from './saveDeadline';
import {isStoringUnsaved} from './unsavedPages';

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
export function leaveField(): () => void {
  const field = document.activeElement;
  if (!(field instanceof HTMLElement) || field === document.body) return () => {};
  field.blur();
  return () => { if (field.isConnected) field.focus({preventScroll: true}); };
}

// An open page, one that was left before it was saved, and a column or view change try again by
// themselves, and know how it ended.
const judgedElsewhere = ({method, path}: PendingWrite): boolean => {
  const row = /^\/api\/databases\/[^/]+\/rows\/([^/]+)(\/links)?$/.exec(path);
  if (row) return isStoringUnsaved(decodeURIComponent(row[1]));
  const [, kind, id, part] = /^\/api\/(pages|databases)\/([^/]+?)(\/updates\/apply|\/properties)?$/.exec(path) ?? [];
  if (kind === 'databases') return method === 'PATCH' && schemaSaves.running(decodeURIComponent(id));
  if (kind === 'pages' && isStoringUnsaved(decodeURIComponent(id))) return true;
  return kind === 'pages' && part !== '/properties' && (method === 'PUT' || method === 'PATCH') && openPageIds().includes(decodeURIComponent(id));
};

let question: {about: string[]; answer: Promise<boolean>} | undefined;

/**
 * Saves everything in this window and says how it went. The one step before every way out;
 * any host can call it: report each state, then act on the answer.
 *
 * A page in conflict keeps its own question, asked first and once, however often the host
 * calls. Pages whose changes the person gives up are added to `given`: pass the same set to
 * ask nothing twice. Recordings stop, and their sound is stored like any other change.
 */
export async function saveBeforeLeaving(report: (state: LeaveState) => void = () => {}, given = new Set<string>()): Promise<LeaveAnswer> {
  const answer = (state: LeaveAnswer): LeaveAnswer => { report(state); return state; };
  const newConflicts = () => conflictedPageIds().filter(id => !given.has(id));
  while (newConflicts().length) {
    const about = newConflicts();
    report('asking');
    const asked = question ??= {about, answer: confirmPageLeave(about).finally(() => { question = undefined; })};
    if (!await asked.answer) return answer('stay');
    asked.about.forEach(id => given.add(id));
  }
  report('saving');
  const deadline = Date.now() + LEAVE_LIMIT_MS;
  const failedBefore = schemaSaves.failed();
  let refused = false;
  const unfollow = followWrites(write => {
    if (!judgedElsewhere(write)) void write.done.then(accepted => { refused ||= !accepted; });
  });
  stopAllMeetingSessions();
  const returnToField = leaveField();
  const unsaved = () => openPageIds().filter(id => !given.has(id) && pageHasUnsavedEdits(id));

  try {
    while (Date.now() < deadline) {
      await nextTask(); // What leaving the field, or the last answer, set in motion starts first.
      await waitForSave(Promise.all(unsaved().map(id => flushPageSaves(id).catch(() => undefined))), deadline);
      await waitForSave(Promise.all(pendingWrites().map(write => write.done)), deadline);
      await nextTask();
      // A conflict found just now needs an answer in the window, not another try.
      if (refused || schemaSaves.failed() > failedBefore || newConflicts().length) break;
      if (!pendingWrites().length && !schemaSaves.running() && !meetingSessionsStoring(given) && !unsaved().length) return answer('saved');
      await nextTask(RETRY_MS);
    }
  } finally { unfollow(); }
  returnToField();
  return answer('failed');
}
