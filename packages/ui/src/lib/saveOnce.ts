import {Repeat, UsedSince, type DataClient} from '@book.dev/sdk';
import {beforeSignOut, lastPerson} from '@/lib/person';
import {readRecents} from '@/lib/recents';

/** Actions that failed, for whoever did them, by what they were. */
let failed: {client: DataClient; action: string; repeat: Repeat; at: number}[] = [];
/** Somebody who does the same after this long means something new. */
const SAME_MS = 10 * 60_000;
/** Counts sign-outs. What fails after one isn't kept either. */
let session = 0;
let watching: (() => void) | undefined;

/**
 * Everything a person makes goes through here, so that trying again makes nothing twice: if
 * `run` failed, the next call with the same `action` goes on from there. `action` says all
 * that the person chose. `once` is the library for it, and is called that everywhere
 * (saveOnce.test.ts looks for it). If they have opened or changed the page it began with, they
 * mean another one. `goesOn`: not with this one, which has a lot to make and is still unfinished.
 */
export async function saveOnce<T>(client: DataClient, action: string, run: (once: DataClient, repeat: Repeat) => Promise<T>, goesOn = false): Promise<T> {
  watching ??= beforeSignOut(() => {
    session += 1;
    failed = [];
  });
  const mine = {client, action: JSON.stringify([lastPerson(), action])};
  const started = session;
  failed = failed.filter(({at}) => Date.now() - at < SAME_MS);
  const before = failed.find((one) => one.client === client && one.action === mine.action);
  failed = failed.filter((one) => one !== before);
  let repeat = before?.repeat.again(goesOn ? undefined : (id) => readRecents().includes(id)) ?? new Repeat();
  const start = (): Promise<T> => run(repeat.through(client), repeat);
  try {
    return await start().catch((error: unknown) => {
      if (!(error instanceof UsedSince)) throw error;
      repeat = new Repeat();
      return start();
    });
  } catch (error) {
    if (session === started) failed.push({...mine, repeat, at: Date.now()});
    throw error;
  }
}

const submissions = new WeakMap<object, {key: string; at: string}>();
/** What one filled-in form is sent with. The same answers keep it, however often they are
 *  sent, until one of them changes or the form is filled in once more. `sentAs` is what is
 *  really sent of them. */
export function submissionOf(answers: object, sentAs: object = answers): {key: string; at: string} {
  const submission = submissions.get(answers) ?? {key: crypto.randomUUID(), at: new Date().toISOString()};
  submissions.set(answers, submission).set(sentAs, submission);
  return submission;
}
