/** Whose recording it is. Sound, transcript and their place in the page stay with whoever
 *  started recording: while they are away nothing of it is sent, and it goes on when they are
 *  back. The library kept on this device belongs to whoever uses it, so there it doesn't matter. */
import {isAway, lastPerson, watchPerson} from '@/lib/person';

/** `null`: nobody was signed in. Whoever signs in next goes on with it, as with typed text. */
const authors = new Map<object, string | null>();
let shared = true;
let stop: (() => void) | undefined;

/** Whether the open library may have other people in it. */
export const recordsForOthers = (value: boolean): void => { shared = value; };

/** Whoever is here now starts something. `onChange` hears which recordings are now somebody's who
 *  signed in, and which ones have another person, or nobody, here instead of their author. */
export function takeRecording(recording: object, onChange: (theirs: object[], left: object[]) => void): void {
  if (!shared) { authors.delete(recording); return; }
  authors.set(recording, lastPerson());
  stop ??= watchPerson(() => {
    const person = lastPerson();
    const theirs = person === null ? [] : [...authors.keys()].filter((each) => authors.get(each) === null);
    theirs.forEach((each) => authors.set(each, person));
    onChange(theirs, [...authors.keys()].filter(hasLeft));
  });
}

/** Once nothing is left of it to store. */
export function dropRecording(recording: object): void {
  authors.delete(recording);
  if (authors.size) return;
  stop?.();
  stop = undefined;
}

export const authorOf = (recording: object): string | null | undefined => authors.get(recording);

/** Somebody else is here, or nobody. */
export function hasLeft(recording: object): boolean {
  const author = authors.get(recording);
  return typeof author === 'string' && author !== lastPerson();
}

/** Nothing can be sent as the author now: they left, or their sign-in is gone for a moment. */
export const isAwaited = (recording: object): boolean => hasLeft(recording) || (typeof authors.get(recording) === 'string' && isAway());

/** Waits until something changes: who is here, or the recording. */
export const recordingChanges = (subscribe: (listener: () => void) => () => void): Promise<void> => new Promise((resolve) => {
  const done = (): void => { stops.forEach((each) => each()); resolve(); };
  const stops = [watchPerson(done), subscribe(done)];
});
