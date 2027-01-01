import {Repeat, type DataClient} from '@book.dev/sdk';
import {lastPerson} from '@/lib/person';

/** Actions that failed, for whoever did them, by what they were. */
const failed = new WeakMap<DataClient, Map<string, {repeat: Repeat; at: number}[]>>();
/** Somebody who does the same after this long means something new. */
const SAME_MS = 10 * 60_000;

/**
 * Everything a person makes goes through here, so that trying again makes nothing twice: if
 * `run` failed, the next call with the same `action` goes on from there. `action` says all
 * that the person chose. `once` is the library for it, and is called that everywhere
 * (saveOnce.test.ts looks for it).
 */
export async function saveOnce<T>(client: DataClient, action: string, run: (once: DataClient, repeat: Repeat) => Promise<T>): Promise<T> {
  const actions = failed.get(client) ?? new Map<string, {repeat: Repeat; at: number}[]>();
  failed.set(client, actions);
  const mine = JSON.stringify([lastPerson(), action]);
  const before = (actions.get(mine) ?? []).filter(({at}) => Date.now() - at < SAME_MS);
  const repeat = before.shift()?.repeat.again() ?? new Repeat();
  if (before.length) actions.set(mine, before);
  else actions.delete(mine);
  try {
    return await run(repeat.through(client), repeat);
  } catch (error) {
    actions.set(mine, [...actions.get(mine) ?? [], {repeat, at: Date.now()}]);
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
