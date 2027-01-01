import {isSameServer, isThisComputer} from '@book.dev/sdk';

/**
 * On which servers somebody uses a sign-in that names no library. The account service names
 * only the libraries it knows, and one without a name is good at every library, so each
 * person says for each server that they trust it. Kept on this device only: it isn't synced,
 * and ends when they sign out here or the library is removed.
 */
const KEY = 'openbook.signInServers';
/** By person (`issuer#subject`), then by origin: yes, or not now. */
type Answers = Record<string, Record<string, boolean>>;

/** Used once this device couldn't store them, so that an answer still counts in this window. */
let unstored: Answers | null = null;

const originOf = (server: string): string | null => {
  try {
    const {origin} = new URL(server);
    return origin === 'null' ? null : origin; // no web address
  } catch {
    return null;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function read(): Answers {
  if (unstored) return unstored;
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (!isRecord(stored)) return {};
    return Object.fromEntries(Object.entries(stored).filter(([, servers]) => isRecord(servers))) as Answers;
  } catch {
    return {};
  }
}

function write(answers: Answers): void {
  const kept = Object.fromEntries(Object.entries(answers).filter(([, servers]) => Object.keys(servers).length));
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
    unstored = null;
  } catch {
    unstored = kept;
  }
}

/** What `who` said about the server: true, false for “Not now”, or undefined. */
export function signInAnswer(who: string, server: string): boolean | undefined {
  const origin = originOf(server);
  const answer = origin && read()[who]?.[origin];
  return typeof answer === 'boolean' ? answer : undefined;
}

export function answerSignIn(who: string, server: string, yes: boolean): void {
  const origin = originOf(server);
  const answers = read();
  if (origin) write({...answers, [who]: {...answers[who], [origin]: yes}});
}

/** Nothing `who` said counts any more. */
export function forgetPersonsAnswers(who: string): void {
  const {[who]: said, ...others} = read();
  if (said) write(others);
}

const without = (servers: Record<string, boolean>, goes: (origin: string) => boolean) =>
  Object.fromEntries(Object.entries(servers).filter(([origin]) => !goes(origin)));

/** Nothing anybody said about this server counts any more. */
export function forgetServersAnswers(server: string): void {
  write(Object.fromEntries(Object.entries(read()).map(([who, servers]) => [who, without(servers, (origin) => isSameServer(origin, server))])));
}

/** What people said about this server, and a way to have it count again. */
export function answersAbout(server: string): () => void {
  const said = Object.entries(read()).flatMap(([who, servers]) =>
    Object.entries(servers).filter(([origin]) => isSameServer(origin, server)).map(([origin, yes]) => ({who, origin, yes})));
  return () => said.forEach(({who, origin, yes}) => { if (signInAnswer(who, origin) === undefined) answerSignIn(who, origin, yes); });
}

/** Of what `who` said, only what is about the libraries on their list still counts. */
export function keepAnswersFor(who: string, libraries: Array<string | null>): void {
  const answers = read();
  if (!answers[who]) return;
  write({...answers, [who]: without(answers[who], (origin) => !libraries.some((server) => isSameServer(origin, server)))});
}

/** Whether what is sent to the server goes there without encryption, and not only inside this
 *  computer. */
export function isReadableOnTheWay(server: string): boolean {
  const {protocol, hostname} = new URL(server);
  return protocol === 'http:' && !isThisComputer(hostname);
}

/** Once, after an update: whoever is signed in here goes on using their sign-in in the
 *  libraries that are on this device already. Where it goes there without encryption, they
 *  are asked once: that address can also be another computer in another network. */
export function trustSavedLibraries(people: Array<string | null>, libraries: Array<string | null>): void {
  if (typeof localStorage === 'undefined' || localStorage.getItem(KEY) !== null || unstored) return;
  const origins = libraries.map((server) => server && originOf(server)).filter((origin) => !!origin && !isReadableOnTheWay(origin));
  const servers = Object.fromEntries(origins.map((origin) => [origin, true]));
  write(Object.fromEntries(people.filter((who) => who !== null).map((who) => [who, servers])));
}

/** Hears of answers given in another window. */
export function onOtherAnswers(listener: () => void): () => void {
  const heard = (event: StorageEvent) => { if (event.key === KEY) listener(); };
  window.addEventListener('storage', heard);
  return () => window.removeEventListener('storage', heard);
}
