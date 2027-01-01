import React from 'react';
import {describe, it, expect, beforeEach, afterEach} from 'vitest';
import {act, renderHook, cleanup} from '@testing-library/react';
import {getServerToken, setServerToken, setServerUrlOverride} from '@book.dev/sdk';
import {answerSignIn, signInAnswer} from '@/lib/signInServers';
import {LibraryProvider, useLibrary, LIBRARIES_KEY, LEGACY_LIBRARIES_KEY, type ListKeeper} from '../LibraryProvider';

const wrapper = ({children}: {children: React.ReactNode}) => <LibraryProvider>{children}</LibraryProvider>;

describe('LibraryProvider — openbook.workspaces → openbook.libraries migration', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('migrates a list saved under the legacy key when the new key is absent', () => {
    // A pre-rename install: the list lives under `openbook.workspaces` only.
    const saved = [{id: 'ws-acme', icon: '📗', name: 'Acme Corp', serverUrl: null}];
    localStorage.setItem(LEGACY_LIBRARIES_KEY, JSON.stringify(saved));

    const {result} = renderHook(() => useLibrary(), {wrapper});

    // The saved data is loaded (not the bare default).
    expect(result.current.libraries).toEqual(saved);

    // …and re-persisted under the new key, with the old key removed.
    expect(JSON.parse(localStorage.getItem(LIBRARIES_KEY) ?? '[]')).toEqual(saved);
    expect(localStorage.getItem(LEGACY_LIBRARIES_KEY)).toBeNull();
  });

  it('prefers the new key and ignores the legacy key (no clobber)', () => {
    const current = [{id: 'lib-new', icon: '📘', name: 'Current', serverUrl: null}];
    const legacy = [{id: 'lib-old', icon: '📙', name: 'Stale', serverUrl: null}];
    localStorage.setItem(LIBRARIES_KEY, JSON.stringify(current));
    localStorage.setItem(LEGACY_LIBRARIES_KEY, JSON.stringify(legacy));

    const {result} = renderHook(() => useLibrary(), {wrapper});

    // The new key wins; the legacy list is never adopted.
    expect(result.current.libraries).toEqual(current);
    expect(result.current.libraries.some((l) => l.id === 'lib-old')).toBe(false);

    // The new key is not clobbered, and the untouched legacy key is left as-is
    // (migration only runs when the new key is absent).
    expect(JSON.parse(localStorage.getItem(LIBRARIES_KEY) ?? '[]')).toEqual(current);
    expect(JSON.parse(localStorage.getItem(LEGACY_LIBRARIES_KEY) ?? '[]')).toEqual(legacy);
  });

  it('falls back to the default local library when neither key is present', () => {
    const {result} = renderHook(() => useLibrary(), {wrapper});

    expect(result.current.libraries).toHaveLength(1);
    expect(result.current.libraries[0].id).toBe('local');
    expect(result.current.libraries[0].serverUrl).toBeNull();
    expect(localStorage.getItem(LEGACY_LIBRARIES_KEY)).toBeNull();
  });

  it('falls back to the default (without throwing) when the legacy value is malformed', () => {
    localStorage.setItem(LEGACY_LIBRARIES_KEY, '{not valid json');

    // Must not throw while hydrating from a corrupt legacy blob.
    const {result} = renderHook(() => useLibrary(), {wrapper});

    expect(result.current.libraries).toHaveLength(1);
    expect(result.current.libraries[0].id).toBe('local');
    expect(result.current.libraries[0].serverUrl).toBeNull();
  });
});

describe('the access key of a library, and whether people sign in there', () => {
  const [one, two] = ['https://one.example', 'https://two.example'];
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(LIBRARIES_KEY, JSON.stringify([
      {id: 'here', icon: '', name: 'Here', serverUrl: null}, {id: 'one', icon: '', name: 'One', serverUrl: one}, {id: 'two', icon: '', name: 'Two', serverUrl: two},
    ]));
    setServerToken(one, 'key of one');
    setServerToken(two, 'key of two');
    for (const who of ['mira', 'firm']) for (const server of [one, two]) answerSignIn(who, server, true);
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });
  const keys = () => {
    const stored = [getServerToken(one), getServerToken(two)];
    for (const who of ['mira', 'firm']) expect([one, two].map((server) => signInAnswer(who, server) ?? null)).toEqual(stored.map((key) => key && true));
    return stored;
  };

  it('are forgotten when the library is removed or gets another address', () => {
    const {result} = renderHook(() => useLibrary(), {wrapper});
    act(() => result.current.removeLibrary('one'));
    expect(keys()).toEqual([null, 'key of two']);
    act(() => result.current.updateLibrary('two', {name: 'Second', serverUrl: `${two}/books`}));
    expect(keys()).toEqual([null, 'key of two']);
    act(() => result.current.updateLibrary('two', {serverUrl: 'https://three.example'}));
    expect(keys()).toEqual([null, null]);
    expect(getServerToken('https://three.example')).toBeNull();
  });
  /** The list with somebody signed in, as the account provider keeps it. */
  const openAs = (who: string | null) => {
    const {result} = renderHook(() => useLibrary(), {wrapper});
    let list = result.current.libraries;
    const keeper = (result.current as unknown as {keeper: {current: ListKeeper | null}}).keeper;
    keeper.current = {read: () => list, write: (next) => { list = next; localStorage.setItem(LIBRARIES_KEY, JSON.stringify(next)); }, addresses: () => [], person: () => who, answersAs: () => who};
    return result;
  };

  it('come back with the library, in its place, and are only in memory until then', () => {
    const result = openAs('mira');
    const before = result.current.libraries;
    let removed: ReturnType<typeof result.current.removeLibrary>;
    act(() => { removed = result.current.removeLibrary('one'); });
    expect(JSON.stringify({...localStorage}) + JSON.stringify({...sessionStorage})).not.toContain('key of one');
    act(() => result.current.restoreLibrary(removed!));
    expect(result.current.libraries).toEqual(before);
    expect(JSON.parse(localStorage.getItem(LIBRARIES_KEY)!)).toEqual(before);
    expect([getServerToken(one), getServerToken(two)]).toEqual(['key of one', 'key of two']);
    // Nobody answers for somebody else.
    expect([signInAnswer('mira', one), signInAnswer('firm', one)]).toEqual([true, undefined]);
  });

  it('come back only for exactly the address that is on the list then', () => {
    const [pub, cloud] = ['https://recipes.book.pub', 'https://recipes.book.cloud'];
    const result = openAs('mira');
    act(() => void result.current.addLibrary({name: 'Recipes', serverUrl: pub}));
    setServerToken(pub, 'key of pub');
    answerSignIn('mira', pub, true);
    let removed: ReturnType<typeof result.current.removeLibrary>;
    act(() => { removed = result.current.removeLibrary(result.current.libraries.find((l) => l.serverUrl === pub)!.id); });
    act(() => void result.current.addLibrary({name: 'Recipes', serverUrl: cloud}));
    act(() => result.current.restoreLibrary(removed!));
    expect(result.current.libraries.map((l) => l.serverUrl)).toEqual([null, one, two, cloud]);
    expect([pub, cloud].map((server) => [getServerToken(server), signInAnswer('mira', server)])).toEqual([[null, undefined], [null, undefined]]);
  });

  it('come back also where the library was opened meanwhile', () => {
    const result = openAs('mira');
    let removed: ReturnType<typeof result.current.removeLibrary>;
    act(() => { removed = result.current.removeLibrary('one'); });
    act(() => setServerUrlOverride(one));
    act(() => result.current.restoreLibrary(removed!));
    expect(result.current.libraries.map((l) => l.id)).toEqual(['here', 'one', 'two']);
    expect([result.current.library.id, getServerToken(one)]).toEqual(['one', 'key of one']);
    act(() => setServerUrlOverride(null));
  });

  it('stay with the open library when another name of its web address is added', () => {
    const [pub, cloud] = ['https://recipes.book.pub', 'https://recipes.book.cloud'];
    const {result} = renderHook(() => useLibrary(), {wrapper});
    act(() => void result.current.addLibrary({name: '', serverUrl: pub}));
    setServerToken(pub, 'key of pub');
    act(() => setServerUrlOverride(pub));
    act(() => void result.current.addLibrary({name: 'Recipes', serverUrl: cloud}));
    act(() => setServerUrlOverride(null));
    expect(result.current.libraries.slice(3).map((l) => [l.name, l.serverUrl])).toEqual([['Recipes', pub]]);
    const {id} = result.current.libraries[3];
    act(() => void result.current.removeLibrary(id));
    expect(getServerToken(pub)).toBeNull();
  });

  it.each([[['one', 'two']], [['two', 'one']]])('come back to their places, whichever is first (%s)', (first) => {
    const {result} = renderHook(() => useLibrary(), {wrapper});
    act(() => void result.current.addLibrary({name: 'Three', serverUrl: 'https://three.example'}));
    const before = result.current.libraries;
    const removed = new Map<string, ReturnType<typeof result.current.removeLibrary>>();
    for (const id of ['one', 'two']) act(() => void removed.set(id, result.current.removeLibrary(id)));
    for (const id of first) act(() => result.current.restoreLibrary(removed.get(id)!));
    expect(result.current.libraries).toEqual(before);
  });

  it('stay as they are now if the library was added again meanwhile', () => {
    const {result} = renderHook(() => useLibrary(), {wrapper});
    let removed: ReturnType<typeof result.current.removeLibrary>;
    act(() => { removed = result.current.removeLibrary('one'); });
    act(() => void result.current.addLibrary({name: 'Again', serverUrl: one}));
    setServerToken(one, 'a newer key');
    act(() => result.current.restoreLibrary(removed!));
    expect(result.current.libraries.map((l) => l.name)).toEqual(['Here', 'Two', 'Again']);
    expect(getServerToken(one)).toBe('a newer key');
  });

  it('stay while the server is open or another library is there', () => {
    setServerUrlOverride(two);
    const {result} = renderHook(() => useLibrary(), {wrapper});
    act(() => result.current.updateLibrary('two', {serverUrl: 'https://three.example'})); // typed, not yet connected
    act(() => void result.current.addLibrary({name: 'Also there', serverUrl: `${one}/also`}));
    act(() => result.current.removeLibrary('one'));
    expect(keys()).toEqual(['key of one', 'key of two']);
  });
});

describe('LibraryProvider — adding a library', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);
  const url = 'https://recipes.example';
  const stored = () => JSON.parse(localStorage.getItem(LIBRARIES_KEY) ?? '[]');

  it('stores it at once, before anything is drawn again', () => {
    const {result} = renderHook(() => useLibrary(), {wrapper});
    act(() => {
      result.current.addLibrary({name: 'Recipes', serverUrl: url});
      expect(stored()).toHaveLength(2);
    });
  });

  it('stays one entry while the open one gets another address', () => {
    localStorage.setItem(LIBRARIES_KEY, JSON.stringify([{id: 'open', icon: '🍲', name: 'Recipes', serverUrl: url}]));
    setServerUrlOverride(url);
    const {result} = renderHook(() => useLibrary(), {wrapper});
    act(() => result.current.updateLibrary('open', {serverUrl: 'https://new.example'}));
    expect(result.current.libraries.map((lib) => lib.serverUrl)).toEqual([null, 'https://new.example']);
    expect(result.current.library.id).toBe('open');
    setServerUrlOverride(null);
  });

  it('follows the open library where it stays when another one is opened', () => {
    const {result} = renderHook(() => useLibrary(), {wrapper});
    act(() => {
      result.current.addLibrary({name: 'Recipes', serverUrl: url});
      setServerUrlOverride(url);
    });
    expect(result.current.library.name).toBe('Recipes');
    act(() => setServerUrlOverride(null));
    expect(result.current.library.serverUrl).toBeNull();
  });

  it('lists a web address once, under each of its names, and forgets the key of the one before', () => {
    localStorage.setItem(LIBRARIES_KEY, JSON.stringify([{id: 'here', icon: '', name: 'Here', serverUrl: null}, {id: 'web-recipes', icon: '🌐', name: 'recipes.book.cloud', serverUrl: 'https://recipes.book.cloud'}]));
    setServerToken('https://recipes.book.cloud', 'its key');
    const {result} = renderHook(() => useLibrary(), {wrapper});
    act(() => void result.current.addLibrary({name: 'Grandma', serverUrl: 'https://recipes.book.pub'}));
    expect(result.current.libraries.map((l) => [l.name, l.serverUrl])).toEqual([['Here', null], ['Grandma', 'https://recipes.book.pub']]);
    expect(getServerToken('https://recipes.book.cloud')).toBeNull();
    act(() => result.current.updateLibrary('web-recipes', {serverUrl: 'https://nas.example'}));
    act(() => void result.current.addLibrary({name: 'Recipes', serverUrl: 'https://recipes.book.cloud'}));
    expect(result.current.libraries.map((l) => l.name)).toEqual(['Here', 'Grandma', 'Recipes']);
  });

  it('recognises a web address by the address alone, and keeps it encrypted', () => {
    const moved = {id: 'web-recipes', icon: '🌐', name: 'recipes.book.cloud', serverUrl: 'https://my.example'};
    localStorage.setItem(LIBRARIES_KEY, JSON.stringify([{id: 'here', icon: '', name: 'Here', serverUrl: null}, moved]));
    setServerToken(moved.serverUrl, 'its key');
    const {result} = renderHook(() => useLibrary(), {wrapper});
    for (const url of ['https://recipes.book.cloud', 'http://recipes.book.cloud', 'http://recipes.book.cloud:80/']) act(() => void result.current.addLibrary({name: '', serverUrl: url}));
    expect(result.current.libraries.map((l) => l.serverUrl)).toEqual([null, moved.serverUrl, 'https://recipes.book.cloud']);
    expect(getServerToken(moved.serverUrl)).toBe('its key');
    act(() => void result.current.addLibrary({name: '', serverUrl: 'http://nas.local:4319'}));
    expect(result.current.libraries[3].serverUrl).toBe('http://nas.local:4319');
  });

  it('lists an address once, with the latest name', () => {
    const {result} = renderHook(() => useLibrary(), {wrapper});
    act(() => void result.current.addLibrary({name: 'Recipes', icon: '🍲', serverUrl: url}));
    act(() => void result.current.addLibrary({name: '', serverUrl: url}));
    expect(stored()[1]).toMatchObject({name: 'Recipes', icon: '🍲'});
    act(() => void result.current.addLibrary({name: 'Cooking', serverUrl: url}));
    expect(result.current.libraries).toHaveLength(2);
    expect(stored()[1]).toMatchObject({name: 'Cooking', icon: '🍲'});
  });
});
