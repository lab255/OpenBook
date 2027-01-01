import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {answered, forServer, hasUnsent, hear, inRow, isOlder, joined, mayDiffer, oneAtATime, sinceEarlier, withOwnSites, type LibraryRecord, type SentList} from '../accountLibraries';
import type {Library} from '../LibraryProvider';

const LOCAL: Library = {id: 'local', icon: '🏡', name: 'My Library', serverUrl: null};
const lib = (name: string): Library => ({id: name, icon: '📚', name, serverUrl: `https://${name}.example`});
const [a, b, c] = [lib('a'), lib('b'), lib('c')];
const names = ({libraries}: LibraryRecord): string[] | undefined => libraries?.map((entry) => entry.name);
const at = (second: number): string => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
const heard = (libraries: Library[], server = libraries): LibraryRecord => ({libraries, heardLibraries: server, heardAt: at(1)});
const sent = (libraries: Library[], when = 0): SentList => ({key: libraries.map((entry) => entry.id).join(), at: when, libraries});

describe('the server’s list, once heard', () => {
  it('leaves those in their order that were put back', () => {
    const [d] = [lib('d')];
    expect(names(hear(heard([LOCAL, a, b, c, d], [LOCAL, a, d]), [LOCAL, a, d], at(2)))).toEqual(['My Library', 'a', 'b', 'c', 'd']);
  });
  it('gets what was done here put on top', () => {
    const here = heard([LOCAL, {...a, name: 'renamed'}, c], [LOCAL, a, b]);
    const next = hear(here, [LOCAL, a, b, lib('elsewhere')], at(2));
    expect(names(next)).toEqual(['My Library', 'renamed', 'elsewhere', 'c']);
    expect(hasUnsent(next)).toBe(true);
  });
  it('takes off what was removed elsewhere', () => {
    expect(names(hear(heard([LOCAL, a, b]), [LOCAL, b], at(2)))).toEqual(['My Library', 'b']);
  });
  it('removes nothing if the server has no list', () => {
    const next = hear(heard([LOCAL, a]), null, at(2));
    expect(names(next)).toEqual(['My Library', 'a']);
    expect(hasUnsent(next)).toBe(true);
  });
  it('keeps the local library', () => {
    expect(names(hear(heard([LOCAL, a]), [b], at(2)))).toEqual(['My Library', 'b']);
  });
  it('lists an address once', () => {
    expect(names(hear(heard([LOCAL, {...a, id: 'mine'}], [LOCAL]), [LOCAL, a], at(2)))).toEqual(['My Library', 'a']);
  });
  it('doesn’t send what is only kept here', () => {
    const next = hear({libraries: [LOCAL, {...a, onlyHere: true}]}, [LOCAL, b], at(2));
    expect([names(next), forServer(next).map((entry) => entry.name), hasUnsent(next)]).toEqual([['My Library', 'b', 'a'], ['My Library', 'b'], false]);
  });
  it('removes one that was sent without an answer and then removed here', () => {
    const here: LibraryRecord = {...heard([LOCAL], [LOCAL]), sendingLibraries: [sent([LOCAL, a])]};
    expect([hasUnsent(here), mayDiffer(here)]).toEqual([false, true]);
    const next = hear(here, [LOCAL, a, b], at(2), 1_000);
    expect(names(next)).toEqual(['My Library', 'b']);
  });
});

describe('the person’s own web addresses', () => {
  const recipes = {prefix: 'recipes', host: 'recipes.book.cloud'};
  const entry = (serverUrl: string): Library => ({...lib('by hand'), serverUrl});
  const addresses = ({libraries}: LibraryRecord): Array<string | null> => libraries!.map((one) => one.serverUrl);

  it('come on the list once, and are sent', () => {
    const next = withOwnSites(heard([LOCAL, a]), [recipes]);
    expect(addresses(next)).toEqual([null, a.serverUrl, 'https://recipes.book.cloud']);
    expect(hasUnsent(next)).toBe(true);
    expect(withOwnSites(next, [recipes])).toBe(next);
  });
  it.each(['https://recipes.book.cloud', 'https://recipes.book.pub/', 'https://books.example'])('don’t come twice where somebody added %s', (url) => {
    expect(addresses(withOwnSites(heard([LOCAL, entry(url)]), [{...recipes, host: 'books.example'}]))).toEqual([null, url]);
  });
  it('stay away once they were removed, here or elsewhere', () => {
    const all = withOwnSites(heard([LOCAL]), [recipes]).libraries!;
    const [local] = all;
    expect(addresses(withOwnSites({...heard(all), libraries: [local]}, [recipes]))).toEqual([null]);
    expect(addresses(withOwnSites(hear(heard(all), [local], at(2)), [recipes]))).toEqual([null]);
  });
  it('stay away also if the entry that notes them was edited here meanwhile', () => {
    const [local] = withOwnSites(heard([LOCAL]), [recipes]).libraries!;
    const here = heard([{...LOCAL, icon: '🏠'}], [LOCAL]);
    const next = withOwnSites(hear(here, [local], at(2)), [recipes]);
    expect([addresses(next), next.libraries![0].icon]).toEqual([[null], '🏠']);
  });
  it('make way for an entry that somebody made, under each name of the address', () => {
    for (const url of ['https://recipes.book.cloud', 'https://recipes.book.pub']) {
      const grandma = {...entry(url), name: 'Grandma'};
      const incoming = withOwnSites(heard([LOCAL]), [recipes]).libraries!;
      const next = hear(heard([LOCAL, grandma], [LOCAL]), incoming, at(2));
      expect(next.libraries!.slice(1)).toEqual([grandma]);
      expect(next.libraries!.length).toBe(2);
      expect(withOwnSites(hear(heard(incoming), next.libraries!, at(3)), [recipes]).libraries!.slice(1)).toEqual([grandma]);
    }
  });
  it('count as made by somebody once they were renamed', () => {
    const [local, auto] = withOwnSites(heard([LOCAL]), [recipes]).libraries!;
    const mine = {...auto, name: 'Grandma'};
    expect(names(hear(heard([local, mine], [local, auto]), [local, auto], at(2)))).toEqual(['My Library', 'Grandma']);
  });
  it('have the same id on each device, so that two at once mean one', () => {
    const [one, two] = [LOCAL, LOCAL].map((local) => withOwnSites(heard([local]), [recipes]));
    expect(addresses(hear(one, two.libraries!, at(2)))).toEqual([null, 'https://recipes.book.cloud']);
  });
  it.each(['', 'a.book.cloud@evil.example', 'evil.example/a.book.cloud', 'evil.example?', 'evil.example#', ' a.book.cloud'])('have nothing but a host (%s)', (host) => {
    expect(withOwnSites(heard([LOCAL]), [{prefix: 'a', host}])).toEqual(heard([LOCAL]));
  });
  it('don’t come a second time under an id that is on the list', () => {
    const moved = {...lib('my'), id: 'web-recipes'};
    expect(addresses(withOwnSites(heard([LOCAL, moved]), [recipes]))).toEqual([null, moved.serverUrl]);
  });
});

describe('two saves that crossed', () => {
  // This device sent [a, b] and then [a, b, c]; the first one came in last.
  const here: LibraryRecord = {...heard([LOCAL, a, b, c]), sendingLibraries: [sent([LOCAL, a, b])]};
  it('are put right at the next sync', () => {
    const next = hear(here, [LOCAL, a, b], at(3), 1_000);
    expect(names(next)).toEqual(['My Library', 'a', 'b', 'c']);
    expect(hasUnsent(next)).toBe(true);
    const save = sent(forServer(next));
    expect(hasUnsent(answered({...next, sendingLibraries: [save]}, save, at(4)))).toBe(false);
  });
  it('are taken for a change made elsewhere after a minute', () => {
    expect(names(hear(here, [LOCAL, a, b], at(3), 61_000))).toEqual(['My Library', 'a', 'b']);
  });
});

it('an answer older than what is known changes nothing but that it is here', () => {
  const save = sent([LOCAL, a]);
  const here: LibraryRecord = {...heard([LOCAL, a, b]), heardAt: at(5), sendingLibraries: [save]};
  expect([isOlder(at(4), here), isOlder(at(5), here), isOlder(null, here)]).toEqual([true, false, true]);
  expect(answered(here, save, at(4))).toEqual({...here, sendingLibraries: undefined});
});

it('two lists of one person become one, with what neither has sent', () => {
  expect(names(joined(heard([LOCAL, a, b]), heard([LOCAL, b, c], [LOCAL, a, b])))).toEqual(['My Library', 'b', 'c']);
  expect(names(joined({}, heard([LOCAL, a])))).toEqual(['My Library', 'a']);
});

describe('an account’s row, when this version starts again', () => {
  const here = heard([LOCAL, a, b, c], [LOCAL, a]);
  it('is as it was if no earlier version ran', () => {
    expect(sinceEarlier(here, inRow(here), [LOCAL, a, b, c])).toEqual(here);
    const fresh: LibraryRecord = {libraries: [LOCAL, a]};
    expect(sinceEarlier(fresh, inRow(fresh), [])).toEqual(fresh);
  });
  it('has nothing left to send that an earlier version has sent', () => {
    const next = sinceEarlier(here, {}, []);
    expect(hasUnsent(next)).toBe(false);
    expect(names(hear(next, [LOCAL, a, c], at(2)))).toEqual(['My Library', 'a', 'c']); // b was removed there
  });
  it('gets what an earlier version hasn’t sent', () => {
    const server = heard([LOCAL, a]);
    expect(names(sinceEarlier(server, {unsentLibraries: [b]}, []))).toEqual(['My Library', 'a', 'b']);
    expect(names(sinceEarlier(server, {sentLibraryIds: ['local', 'a']}, [LOCAL, a, c]))).toEqual(['My Library', 'a', 'c']);
    expect(names(sinceEarlier({}, {unsentLibraries: [b]}, []))).toEqual(['b']);
  });
});

describe('one at a time', () => {
  /** Locks as browsers have them: one after the other, until somebody gives up waiting. */
  const locks = () => {
    let last: Promise<unknown> = Promise.resolve();
    return {request: (_name: string, {signal}: {signal: AbortSignal}, job: () => Promise<unknown>) => {
      const before = last;
      const mine = new Promise((resolve, reject) => {
        let gone = false;
        signal.addEventListener('abort', () => { gone = true; reject(new DOMException('', 'AbortError')); });
        void before.then(() => { if (!gone) job().then(resolve, reject); });
      });
      last = mine.catch(() => undefined);
      return mine;
    }};
  };
  const job = (log: string[], name: string, ms: number) => async (): Promise<string> => {
    log.push(`${name} starts`);
    await new Promise((resolve) => setTimeout(resolve, ms));
    log.push(`${name} ends`);
    return name;
  };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('waits for the other window', async () => {
    vi.stubGlobal('navigator', {locks: locks()});
    const log: string[] = [];
    const both = Promise.all([oneAtATime('x', job(log, 'first', 100)), oneAtATime('x', job(log, 'second', 100))]);
    await vi.advanceTimersByTimeAsync(300);
    expect(await both).toEqual(['first', 'second']);
    expect(log).toEqual(['first starts', 'first ends', 'second starts', 'second ends']);
  });
  it('goes ahead after five seconds, and once only', async () => {
    vi.stubGlobal('navigator', {locks: locks()});
    const log: string[] = [];
    const both = Promise.all([oneAtATime('x', job(log, 'first', 60_000)), oneAtATime('x', job(log, 'second', 100))]);
    await vi.advanceTimersByTimeAsync(5_200);
    expect(log).toEqual(['first starts', 'second starts', 'second ends']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await both).toEqual(['first', 'second']);
    expect(log).toHaveLength(4);
  });
  it('passes on what went wrong without doing it again', async () => {
    vi.stubGlobal('navigator', {locks: locks()});
    const failing = vi.fn(() => Promise.reject(new Error('refused')));
    await expect(oneAtATime('x', failing)).rejects.toThrow('refused');
    expect(failing).toHaveBeenCalledTimes(1);
  });
  it('works where there are no locks', async () => {
    vi.stubGlobal('navigator', {});
    await expect(oneAtATime('x', () => Promise.resolve('done'))).resolves.toBe('done');
  });
});
