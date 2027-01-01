import {useCallback, useEffect, useSyncExternalStore} from 'react';
import {markNetworkViewOnly, onAddressRefusal, type DataClient, type InstanceInfo} from '@book.dev/sdk';
import {useData} from '@/data';
import {isSignedOut} from '@/components/settings/adminGate';
import {isOwnLibrary} from '@/lib/networkAudience';
import {useNetworkViewOnly} from '@/lib/networkView';
import {isAway, isSigningIn, lastPerson, onArrival, present, watchPerson} from '@/lib/person';
import {usePlatformCapabilities} from '@/providers/PlatformCapabilitiesProvider';

/**
 * Whether the current caller may WRITE this instance: what they may do with a new page, or
 * with the library. Whether they may change one page is {@link usePageAccess}: a page can be
 * open to more people than the library, or to fewer.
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
 *  - the loopback owner (`verifiedVia==='local'`) is a writer, and so is anybody signed in to
 *    a library without an owner, or to a server that is too old to say who they are to it;
 *  - a guest (or other non-`jws`) writes only when the guest gate is open
 *    (`guestAccess==='write'`); everything else renders read-only.
 *
 * UI-only: the server's per-page `authorize()` stays the sole write enforcement,
 * so a wrong/absent `youRole` can never grant a write the server would 403, nor
 * lock out the legitimate owner (who resolves to `owner`).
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
    () => known(client).answer === true,
    () => false,
  );
  return defaultWritable ? access === 'yes' : confirmed && !viewOnly;
}

/**
 * Whether whoever is here may change this page, by the server's own answer
 * ({@link DataClient.getMyPageAccess}). Their role says it only for those who may change every
 * page, so that they don't wait. Everybody else waits: editing isn't offered and then taken
 * away. The answer comes with the page, and until then the one from an earlier visit counts. It
 * is kept current while a page is open, and a refused save ends it ({@link refusedPageWrite}). `confirmed`: the server has said yes, also while it can't be reached.
 *
 * A client that can't ask about a page goes by the library, as does a document without a page.
 */
export function usePageAccess(pageId: string | null | undefined): {access: WriteAccess; confirmed: boolean} {
  const client = useData();
  const viewOnly = useNetworkViewOnly();
  const own = isOwnLibrary(client, !!usePlatformCapabilities().serverControls);
  const id = pageId && client.getMyPageAccess ? pageId : null;
  const library = useAnswer(client, own);
  const listen = useCallback((listener: () => void) => subscribe(client, listener, id), [client, id]);
  const page = useSyncExternalStore<WriteAccess>(listen, () => pageAnswer(client, id, own), () => 'waiting');
  const confirmed = useSyncExternalStore(listen, () => known(client, id).answer === true, () => false);
  return {access: viewOnly ? 'no' : id ? page : library, confirmed: confirmed && !viewOnly};
}

function pageAnswer(client: DataClient, pageId: string | null, own: boolean): WriteAccess {
  if (!pageId) return 'waiting';
  const {answer, failed, who} = known(client, pageId);
  if (answer) return 'yes';
  // What a visitor may do says nothing against somebody whose sign-in is on its way. What the
  // server said to them before they were away for a moment still counts.
  if (answer === false) return who === null && isSigningIn() ? 'waiting' : 'no';
  if (own) return 'yes';
  if (failed === 'refused' && present() === null && !isSigningIn() && !isAway()) return 'no';
  const {info} = known(client);
  return info && mayWriteEveryPage(info) ? 'yes' : 'waiting';
}

/** Whether what the server says of somebody already settles it for every page. */
function mayWriteEveryPage(info: InstanceInfo): boolean {
  if (info.networkViewOnly) return false;
  if (info.device) return info.device.everyPage;
  if (info.youRole === 'owner' || info.youRole === 'admin' || info.you?.verifiedVia === 'local') return true;
  return info.claimed === false && info.guestAccess === 'write';
}

/** The server refused to save this page for `by`. Whatever it said before, it can't be edited
 *  now. What wasn't saved stays on the page, which says so. */
export function refusedPageWrite(client: DataClient, pageId: string, by: string | null): void {
  if (!client.getMyPageAccess || by !== lastPerson() || isAway() || isSigningIn()) return;
  const question = questionOf(client, pageId);
  if (!open.has(question)) return;
  // What is asked already can be newer than the refusal, so it is asked once more. Not otherwise:
  // a yes would send the same save again.
  const asking = isAsking(question);
  question.asked = question.done = ++question.turn;
  question.answer = false;
  tell(question);
  if (asking) refresh(question);
}

/** What the server said about a page that is open, for what isn't a component. */
export const isPageReadOnly = (client: DataClient, pageId: string): boolean =>
  !!questions.get(client)?.has(pageId) && known(client, pageId).answer === false;

/** Something else on the page was refused: ask whether it can still be changed. */
export function askPageAccess(client: DataClient, pageId: string): void {
  const question = questions.get(client)?.get(pageId);
  if (question) refresh(question);
}

/** What the open library says about itself and about who asks, kept current like the write
 *  access. `said`: whether it has said anything yet, or can't be asked. `anew`: asks as it is
 *  shown, because an owner can change what others may do. */
export function useInstanceAnswer(anew = true): {info: InstanceInfo | null; said: boolean} {
  const client = useData();
  const listen = useCallback((listener: () => void) => subscribe(client, listener), [client]);
  const info = useSyncExternalStore(listen, () => known(client).info, () => null);
  const failed = useSyncExternalStore(listen, () => known(client).failed !== null, () => false);
  const expected = useSyncExternalStore(listen, () => isSigningIn() || isAway(), () => false);
  useEffect(() => {
    if (!anew) return;
    const question = questionOf(client);
    if (question.done !== question.turn || isAway()) return;
    question.turn++;
    ask(question);
  }, [client, anew]);
  return {info, said: !expected && (info !== null || failed)};
}

/** How long a library may take before it counts as one that can't be reached. */
const ANSWER_WITHIN_MS = 10_000;

/** How soon a page is asked about again when the server couldn't be reached, and at most. */
const AGAIN_AFTER_MS = 5_000;
const AGAIN_WITHIN_MS = 60_000;
/** Coming back to the window asks again, unless the answer is this new. */
const FRESH_FOR_MS = 15_000;
/** How many pages that aren't open any more keep their answer, for going back to them. */
const KEPT_PAGES = 200;

/** What one client's server said, about the library or a page, shared by everything that asks. */
interface Question {
  client: DataClient;
  pageId: string | null;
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
  answeredAt: number;
  tries: number;
  again?: ReturnType<typeof setTimeout>;
  /** Stops hearing about changes of access. */
  stop?: () => void;
}
/** By page, with the one about the library under null. */
const questions = new WeakMap<DataClient, Map<string | null, Question>>();
/** Those that somebody listens to. */
const open = new Set<Question>();
/** Counts the changes of who is signed in. */
let changes = 0;
let watching = false;

function questionOf(client: DataClient, pageId: string | null = null): Question {
  let all = questions.get(client);
  if (!all) questions.set(client, all = new Map());
  let question = all.get(pageId);
  if (!question) {
    question = {client, pageId, who: lastPerson(), info: null, answer: null, failed: null, turn: 1, asked: 0, done: 0, changes, listeners: new Set(), answeredAt: 0, tries: 0};
    all.set(pageId, question);
  }
  return question;
}

/** What the server said to whoever is here. What it said to somebody before them doesn't count,
 *  except that a visitor may do something: then anybody may. */
function known(client: DataClient, pageId: string | null = null): Pick<Question, 'who' | 'info' | 'answer' | 'failed'> {
  const question = questionOf(client, pageId);
  const counts = question.who === lastPerson() || (question.who === null && question.answer);
  return counts ? question : {who: question.who, info: null, answer: null, failed: null};
}

const tell = (question: Question): void => [...question.listeners].forEach((listener) => listener());

function subscribe(client: DataClient, listener: () => void, pageId: string | null = null): () => void {
  if (!watching) {
    watching = true;
    watchPerson(() => {
      changes++;
      open.forEach(askAgain);
    });
    onArrival(() => open.forEach(tell));
    // The library takes a sign-in again that it refused, or refuses it now.
    onAddressRefusal(() => open.forEach((one) => { if (one.failed === 'refused' && !isAsking(one)) refresh(one); }));
    const back = (): void => {
      if (document.visibilityState === 'hidden') return;
      open.forEach((one) => { if (one.pageId !== null && !isAsking(one) && Date.now() - one.answeredAt > FRESH_FOR_MS) refresh(one); });
    };
    window.addEventListener('focus', back);
    window.addEventListener('online', back);
    document.addEventListener('visibilitychange', back);
  }
  const question = questionOf(client, pageId);
  const reopened = pageId !== null && !open.has(question) && question.done === question.turn;
  question.listeners.add(listener);
  open.add(question);
  question.stop ??= client.subscribeAccess?.(() => refresh(question));
  if (question.changes !== changes) askAgain(question);
  else if (question.asked !== question.turn) ask(question);
  else if (reopened || (question.failed && question.done === question.turn)) { // it may be back by now
    question.turn++;
    ask(question);
  }
  return () => {
    question.listeners.delete(listener);
    if (question.listeners.size > 0) return;
    open.delete(question);
    clearTimeout(question.again);
    question.stop?.();
    question.stop = undefined;
    // Nobody hears any more when this changes, so whoever opens the page next asks again.
    const all = questions.get(client)!;
    if (pageId === null || all.get(pageId) !== question) return;
    all.delete(pageId);
    all.set(pageId, question); // the last one to go
    if (all.size > KEPT_PAGES) for (const [id, one] of all) if (id !== null && !open.has(one)) { all.delete(id); break; }
  };
}

/** Ask again. What the server said last counts until it has answered. */
function refresh(question: Question): void {
  if (!open.has(question) || isAway()) return;
  clearTimeout(question.again);
  question.turn++;
  ask(question, true);
}

/** The server has yet to answer. */
const isAsking = (question: Question): boolean => question.asked === question.turn && question.done !== question.turn;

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

/** `again`: the server itself, and not what came with the page. */
function ask(question: Question, again = false): void {
  const {client, pageId, turn} = question;
  // As a visitor the server would answer about a visitor. It is asked when they are back.
  if (pageId !== null && isAway()) return;
  question.asked = turn;
  const late = setTimeout(() => {
    if (turn !== question.turn) return;
    question.failed = 'unreachable'; // until the answer comes after all
    tell(question);
  }, ANSWER_WITHIN_MS);
  const answers: Promise<{info: InstanceInfo | null; answer: boolean}> = pageId !== null
    // Whatever opens the page starts with this, and is given the time to say so.
    ? Promise.resolve().then(() => client.getMyPageAccess!(pageId, {again})).then((page) => ({info: null, answer: page?.edit ?? false}))
    : (async () => client.getInstanceInfo())().then((info) => {
      if (info.networkViewOnly) markNetworkViewOnly(client);
      return {info, answer: canWriteFromInstance(info)}; // or throws, when what it needs isn't there
    });
  answers.finally(() => clearTimeout(late)).then(({info, answer}) => {
    if (turn !== question.turn) return;
    question.done = turn;
    question.info = info;
    question.answer = answer;
    question.failed = null;
    question.answeredAt = Date.now();
    question.tries = 0;
    tell(question);
  }, (error: unknown) => {
    if (turn !== question.turn) return;
    question.done = turn;
    question.failed = isSignedOut(error) ? 'refused' : 'unreachable';
    if (pageId !== null && question.failed === 'unreachable' && open.has(question)) {
      question.again = setTimeout(() => refresh(question), Math.min(AGAIN_WITHIN_MS, AGAIN_AFTER_MS * 2 ** question.tries++));
    }
    tell(question);
  });
}

function useAnswer(client: DataClient, own: boolean): WriteAccess {
  return useSyncExternalStore(
    useCallback((listener: () => void) => subscribe(client, listener), [client]),
    () => {
      const {answer, failed} = known(client);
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
  if (info.device) return info.device.everyPage;
  // Server-stamped effective role (P1-8) is the exact viewer/admin/owner decision.
  // `null`/absent (guest, stranger, or a pre-P1-8 server) falls through to coarse.
  const {youRole} = info;
  if (youRole === 'owner' || youRole === 'admin') return true;
  if (youRole === 'viewer') return false;

  const {you, guestAccess, ownerSubject} = info;
  // Loopback owner + the claimed owner always write.
  if (you.verifiedVia === 'local') return true;
  if (ownerSubject != null && you.subject === ownerSubject) return true;
  // Somebody signed in without a role: into a library that has an owner they were let into
  // single pages at most, see usePageAccess. A server from before `youRole` can't say who they are.
  if (you.verifiedVia === 'jws') return youRole === undefined || !(info.claimed ?? ownerSubject != null);
  // A guest / anonymous reader writes only on an *unclaimed* instance whose
  // guest gate is open. Once the instance is claimed (`ownerSubject` set) the
  // server's authorize() grants a guest no write regardless of `guestAccess`
  // (claiming downgrades write→read, but the value can be stale), so mirror
  // that here — never render a claimed-instance guest editor editable, or it
  // saves into a 403. See packages/sdk/src/authorize.ts (rule 0 vs rules 1-4).
  if (info.claimed ?? ownerSubject != null) return false;
  return guestAccess === 'write';
}
