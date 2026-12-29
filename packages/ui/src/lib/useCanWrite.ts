import {useCallback, useEffect, useSyncExternalStore} from 'react';
import {markNetworkViewOnly, type DataClient, type InstanceInfo} from '@book.dev/sdk';
import {useData} from '@/data';
import {isSignedOut} from '@/components/settings/adminGate';
import {isOwnLibrary} from '@/lib/networkAudience';
import {useNetworkViewOnly} from '@/lib/networkView';
import {isAway, isSigningIn, lastPerson, onArrival, present, watchPerson} from '@/lib/person';
import {usePlatformCapabilities} from '@/providers/PlatformCapabilitiesProvider';

/**
 * Whether the current caller may WRITE this instance — the signal that decides
 * if a page renders editable or whole-document read-only (OB-205; contract roles
 * admin=full, viewer=locked).
 *
 * ## Sourcing (UI-only, {@link DataClient.getInstanceInfo})
 * Read from the server-stamped {@link InstanceInfo.youRole} (P1-8) — the caller's
 * *effective* instance role, computed server-side from the SAME `authorize()`
 * ownership ladder that enforces writes:
 *
 *  - `owner` / `admin` → writer (full editing, unchanged);
 *  - `viewer` → locked, whole-document read-only (OB-205) — no more "show chrome
 *    that no-ops then 403s"; a signed-in roster viewer now renders read-only;
 *  - `null` (a guest / signed-in stranger, or a pre-P1-8 server that omits the
 *    field) → fall through to the coarse gate below.
 *
 * The coarse fallback (for `youRole == null`) keeps the pre-P1-8 behaviour so a
 * transient/old server never newly strands a writer:
 *
 *  - the loopback owner (`verifiedVia==='local'`) and any signed-in (`jws`) user
 *    are treated as writers;
 *  - a guest (or other non-`jws`) writes only when the guest gate is open
 *    (`guestAccess==='write'`); everything else renders read-only.
 *
 * UI-only: the server's per-page `authorize()` stays the sole write enforcement,
 * so a wrong/absent `youRole` can never grant a write the server would 403, nor
 * lock out the legitimate owner (who resolves to `owner`).
 *
 * ### Known coarse residual (errs toward writable = hide-not-break)
 * Per-page ACL-write grantees and per-page visibility aren't reflected here (they
 * need the per-page `authorize()` inputs, not on the client `DataClient`); such a
 * user still leans on the server's decision. Only the clear instance-viewer case
 * locks.
 *
 * ### Until the server has answered
 * The answer is about whoever asked. It is asked for again whenever that changes, and one
 * to an earlier question is dropped. Meanwhile it is `waiting`: nothing can be edited yet,
 * and nothing says that it can't. The library kept on this device doesn't wait, because its
 * owner always writes. Somebody without a sign-in who isn't let in can't write. Nobody waits
 * either for a server that can't be reached, takes too long or gives
 * an answer that says nothing: an offline owner can still edit.
 */
export type WriteAccess = 'yes' | 'no' | 'waiting';

export function useWriteAccess(): WriteAccess {
  const client = useData();
  const viewOnly = useNetworkViewOnly();
  const own = isOwnLibrary(client, !!usePlatformCapabilities().serverControls);
  const access = useAnswer(client, own);
  return viewOnly ? 'no' : access;
}

/** Whether editing is offered. Background identity repair opts into `defaultWritable: false`:
 *  it needs the server's own yes, also while it can't be reached. */
export function useCanWrite({defaultWritable = true}: {defaultWritable?: boolean} = {}): boolean {
  const client = useData();
  const viewOnly = useNetworkViewOnly();
  const access = useWriteAccess();
  const confirmed = useSyncExternalStore(
    useCallback((listener: () => void) => subscribe(client, listener), [client]),
    () => questionOf(client).answer === true,
    () => false,
  );
  return defaultWritable ? access === 'yes' : confirmed && !viewOnly;
}

/** What the open library says about itself and about who asks, kept current like the write
 *  access. `said`: whether it has said anything yet, or can't be asked. */
export function useInstanceAnswer(): {info: InstanceInfo | null; said: boolean} {
  const client = useData();
  const listen = useCallback((listener: () => void) => subscribe(client, listener), [client]);
  const info = useSyncExternalStore(listen, () => questionOf(client).info, () => null);
  const failed = useSyncExternalStore(listen, () => questionOf(client).failed !== null, () => false);
  const expected = useSyncExternalStore(listen, () => isSigningIn() || isAway(), () => false);
  // An owner can change what others may do, so what shows it asks anew.
  useEffect(() => {
    const question = questionOf(client);
    if (question.done !== question.turn || isAway()) return;
    question.turn++;
    ask(question);
  }, [client]);
  return {info, said: !expected && (info !== null || failed)};
}

/** How long a library may take before it counts as one that can't be reached. */
const ANSWER_WITHIN_MS = 10_000;

/** What one client's server said, shared by everything that asks. */
interface Question {
  client: DataClient;
  /** Who asked. */
  who: string | null;
  /** What the server said last to them, or null, and whether they may write by that. */
  info: InstanceInfo | null;
  answer: boolean | null;
  /** Why there is no newer answer. */
  failed: 'refused' | 'unreachable' | null;
  /** Counts what makes an earlier answer worthless. */
  turn: number;
  /** The turn that was asked for, the one the server is done with, and `changes` at that time. */
  asked: number;
  done: number;
  changes: number;
  listeners: Set<() => void>;
}
const questions = new WeakMap<DataClient, Question>();
/** Those that somebody listens to. */
const open = new Set<Question>();
/** Counts the changes of who is signed in. */
let changes = 0;
let watching = false;

function questionOf(client: DataClient): Question {
  let question = questions.get(client);
  if (!question) {
    question = {client, who: lastPerson(), info: null, answer: null, failed: null, turn: 1, asked: 0, done: 0, changes, listeners: new Set()};
    questions.set(client, question);
  }
  return question;
}

const tell = (question: Question): void => [...question.listeners].forEach((listener) => listener());

function subscribe(client: DataClient, listener: () => void): () => void {
  if (!watching) {
    watching = true;
    watchPerson(() => {
      changes++;
      open.forEach(askAgain);
    });
    onArrival(() => open.forEach(tell));
  }
  const question = questionOf(client);
  question.listeners.add(listener);
  open.add(question);
  if (question.changes !== changes) askAgain(question);
  else if (question.asked !== question.turn) ask(question);
  else if (question.failed && question.done === question.turn) { // it may be back by now
    question.turn++;
    ask(question);
  }
  return () => {
    question.listeners.delete(listener);
    if (question.listeners.size === 0) open.delete(question);
  };
}

/** Somebody else asks now, or the same person with another sign-in. */
function askAgain(question: Question): void {
  const who = lastPerson();
  question.changes = changes;
  question.turn++;
  // A new sign-in can end a refusal. It doesn't bring back a library that can't be reached.
  if (question.failed === 'refused' || who !== question.who) question.failed = null;
  if (who !== question.who) {
    // What everybody may do, somebody who signs in may do too.
    if (question.who !== null || !question.answer) question.answer = question.info = null;
    question.who = who;
    tell(question);
  }
  // Away for a moment: what a stranger may do says nothing about them.
  if (isAway() && question.answer !== null) question.asked = question.done = question.turn;
  // A sign-out clears the sign-in first and the person after that; ask once.
  else queueMicrotask(() => { if (question.asked !== question.turn) ask(question); });
}

function ask(question: Question): void {
  const {client, turn} = question;
  question.asked = turn;
  const late = setTimeout(() => {
    if (turn !== question.turn) return;
    question.failed = 'unreachable'; // until the answer comes after all
    tell(question);
  }, ANSWER_WITHIN_MS);
  client.getInstanceInfo().then((info) => {
    if (info.networkViewOnly) markNetworkViewOnly(client);
    return {info, answer: canWriteFromInstance(info)}; // or throws, when what it needs isn't there
  }).finally(() => clearTimeout(late)).then(({info, answer}) => {
    if (turn !== question.turn) return;
    question.done = turn;
    question.info = info;
    question.answer = answer;
    question.failed = null;
    tell(question);
  }, (error: unknown) => {
    if (turn !== question.turn) return;
    question.done = turn;
    question.failed = isSignedOut(error) ? 'refused' : 'unreachable';
    tell(question);
  });
}

function useAnswer(client: DataClient, own: boolean): WriteAccess {
  return useSyncExternalStore(
    useCallback((listener: () => void) => subscribe(client, listener), [client]),
    () => {
      const {answer, failed} = questionOf(client);
      if (answer) return 'yes';
      const expected = isSigningIn() || isAway();
      if (answer === false) return expected ? 'waiting' : 'no';
      // The library lets nobody in without a sign-in, and none is coming.
      if (!own && failed === 'refused' && present() === null && !expected) return 'no';
      return own || (failed === 'unreachable' && !isSigningIn()) ? 'yes' : 'waiting';
    },
    () => 'waiting',
  );
}

/** The write decision (see {@link useCanWrite}). Pure, so it's unit-testable. */
export function canWriteFromInstance(info: InstanceInfo): boolean {
  if (info.networkViewOnly) return false;
  // Server-stamped effective role (P1-8) is the exact viewer/admin/owner decision.
  // `null`/absent (guest, stranger, or a pre-P1-8 server) falls through to coarse.
  const {youRole} = info;
  if (youRole === 'owner' || youRole === 'admin') return true;
  if (youRole === 'viewer') return false;

  const {you, guestAccess, ownerSubject} = info;
  // Loopback owner + the claimed owner always write.
  if (you.verifiedVia === 'local') return true;
  if (ownerSubject != null && you.subject === ownerSubject) return true;
  // Any signed-in user is treated as a writer (owner / admin / ACL) — viewers
  // lean on the server's 403 until `youRole` lands (documented v1 gap).
  if (you.verifiedVia === 'jws') return true;
  // A guest / anonymous reader writes only on an *unclaimed* instance whose
  // guest gate is open. Once the instance is claimed (`ownerSubject` set) the
  // server's authorize() grants a guest no write regardless of `guestAccess`
  // (claiming downgrades write→read, but the value can be stale), so mirror
  // that here — never render a claimed-instance guest editor editable, or it
  // saves into a 403. See packages/sdk/src/authorize.ts (rule 0 vs rules 1-4).
  if (ownerSubject != null) return false;
  return guestAccess === 'write';
}
