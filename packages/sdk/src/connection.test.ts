/**
 * Forwarding-audience persistence — in particular the stale-audience heal: an
 * audience recorded as `<prefix>.book.pub` before the `*.book.cloud` root move
 * can never mint again (the issuer only allowlists the new root), so
 * {@link getForwardingAudience} must rewrite it on read AND persist the healed
 * value — otherwise every identity refresh keeps requesting a dead audience.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  directAddress, directLibrary, getForwardingAudience, getIdentityCredential, getIdentityServer, getServerToken, identityFor, isSameServer, onIdentityChange, onLibraryOpen, onServerOverrideChange,
  getServerTokenOverride, setForwardingAudience, setIdentityToken, setServerToken, setServerTokenOverride, setServerUrlOverride,
} from './connection';

const KEY = 'openbook.forwarding.audience';

/** A minimal localStorage for the node test environment. */
function stubLocalStorage(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  });
  return store;
}

describe('getForwardingAudience — stale book.pub → book.cloud heal', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = stubLocalStorage();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('returns null when nothing is recorded', () => {
    expect(getForwardingAudience()).toBeNull();
  });

  it('round-trips a current *.book.cloud audience untouched', () => {
    setForwardingAudience('demo-xyz.book.cloud');
    expect(getForwardingAudience()).toBe('demo-xyz.book.cloud');
    expect(store.get(KEY)).toBe('demo-xyz.book.cloud');
  });

  it('heals a stale <prefix>.book.pub audience to <prefix>.book.cloud and writes it back', () => {
    store.set(KEY, 'demo-xyz.book.pub'); // persisted before the root migration
    expect(getForwardingAudience()).toBe('demo-xyz.book.cloud');
    // The heal is persisted, not just returned — the next read needs no rewrite.
    expect(store.get(KEY)).toBe('demo-xyz.book.cloud');
    expect(getForwardingAudience()).toBe('demo-xyz.book.cloud');
  });

  it('leaves non-book.pub hosts (self-hosted audiences) alone', () => {
    store.set(KEY, 'books.example.com');
    expect(getForwardingAudience()).toBe('books.example.com');
    expect(store.get(KEY)).toBe('books.example.com');
  });

  it('clearing with null removes the record', () => {
    setForwardingAudience('demo-xyz.book.cloud');
    setForwardingAudience(null);
    expect(getForwardingAudience()).toBeNull();
    expect(store.has(KEY)).toBe(false);
  });
});

describe('each library gets its own identity', () => {
  beforeEach(() => void stubLocalStorage());
  afterEach(() => {
    setIdentityToken(null);
    identityFor(null);
    vi.unstubAllGlobals();
  });
  const jws = (client: {getIdentity: () => {jws?: string}}) => client.getIdentity().jws;

  it('so a client presents only the one made for its server, also once another library opens', () => {
    const one = identityFor('https://one.example');
    setIdentityToken('for one');
    expect(jws(one)).toBe('for one');
    const here = identityFor(null);
    expect([jws(one), jws(here), getIdentityCredential().jws]).toEqual(['for one', undefined, undefined]);
    setIdentityToken('for here');
    expect([jws(one), jws(here), getIdentityCredential().jws]).toEqual([undefined, 'for here', 'for here']);
  });

  it('and signing out ends it, whichever library is open', () => {
    const one = identityFor('https://one.example');
    setIdentityToken('for one');
    const here = identityFor(null);
    const heard = vi.fn();
    const stop = onIdentityChange(heard);
    setIdentityToken(null);
    stop();
    expect([jws(one), jws(here)]).toEqual([undefined, undefined]);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('and the library is the one this window opened, not the one another window opened since', () => {
    const one = identityFor('https://one.example');
    setServerUrlOverride('https://two.example'); // the storage is shared
    expect(getIdentityServer()).toBe('https://one.example');
    setIdentityToken('for one');
    expect(jws(one)).toBe('for one');
  });

  it('and the app hears when another one is open, once identities are for that one', () => {
    identityFor('https://one.example');
    const heard: Array<string | null> = [];
    const stop = onLibraryOpen(() => heard.push(getIdentityServer()));
    identityFor('https://one.example'); // the same again, for a new key say
    setServerUrlOverride('https://two.example'); // chosen, but not open yet
    expect(heard).toEqual([]);
    identityFor('https://two.example');
    identityFor(null);
    expect(heard).toEqual(['https://two.example', null]);
    stop();
    identityFor('https://one.example');
    expect(heard).toHaveLength(2);
  });
});

describe('each library gets only its own access key', () => {
  let store: Map<string, string>;
  beforeEach(() => { store = stubLocalStorage(); });
  afterEach(() => vi.unstubAllGlobals());

  it('which is the one for its scheme, host and port', () => {
    setServerToken('https://one.example/books/', ' key of one ');
    setServerToken('http://two.example:4319', 'key of two');
    expect(getServerToken('https://ONE.example:443')).toBe('key of one');
    expect(getServerToken('http://two.example:4319/any')).toBe('key of two');
    for (const other of [
      'http://one.example', 'https://one.example:444', 'https://www.one.example', 'https://one.example.org', 'https://one.example@two.example',
      'http://two.example', 'https://two.example:4319', '', 'one.example', 'file:///one.example', null, undefined,
    ]) expect(getServerToken(other), String(other)).toBeNull();
    setServerToken('https://one.example', null);
    expect(getServerToken('https://one.example')).toBeNull();
    expect(getServerToken('http://two.example:4319')).toBe('key of two');
    setServerToken('http://two.example:4319', '  ');
    expect(store.size).toBe(0);
  });

  it('and nothing is stored for the library on this device', () => {
    setServerToken(null, 'key');
    setServerToken('not an address', 'key');
    expect(store.size).toBe(0);
    expect([isSameServer(null, null), isSameServer('', ''), isSameServer('https://one.example/a', 'https://one.example/b')]).toEqual([false, false, true]);
  });

  it('so a key stored without its server goes to the library that is open', () => {
    store.set('openbook.serverToken', 'key');
    store.set('openbook.serverUrl', 'https://one.example');
    setServerUrlOverride('https://two.example'); // before anything has read it
    expect([getServerToken('https://two.example'), getServerToken('https://one.example')]).toEqual([null, 'key']);
    expect(store.has('openbook.serverToken')).toBe(false);
  });

  it('and is dropped if that is the one on this device', () => {
    store.set('openbook.serverToken', 'key');
    setServerUrlOverride('https://one.example');
    expect(getServerToken('https://one.example')).toBeNull();
    expect([...store.keys()]).toEqual(['openbook.serverUrl']);
  });

  it('and the app hears of a new key for the open library, not of others', () => {
    setServerUrlOverride('https://one.example');
    const heard = vi.fn();
    const stop = onServerOverrideChange(heard);
    setServerToken('https://two.example', 'key');
    expect(heard).not.toHaveBeenCalled();
    setServerToken('https://one.example/', 'key');
    setServerToken('https://one.example/', 'key');
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
  });

  it('also when what is stored can’t be read', () => {
    for (const broken of ['{', '[]', 'null', '"key"', '{"https://one.example":1}']) {
      store.set('openbook.serverTokens', broken);
      expect(getServerToken('https://one.example'), broken).toBeNull();
    }
    setServerToken('https://one.example', 'key');
    expect(getServerToken('https://one.example')).toBe('key');
  });

  it('and the older functions, without an address, are about the open one only', () => {
    setServerUrlOverride('https://one.example');
    setServerTokenOverride(' key of one ');
    setServerUrlOverride('https://two.example');
    expect(getServerTokenOverride()).toBeNull();
    setServerTokenOverride('key of two');
    expect(getServerTokenOverride()).toBe('key of two');
    setServerTokenOverride(null);
    expect([getServerToken('https://one.example'), getServerToken('https://two.example')]).toEqual(['key of one', null]);
    setServerUrlOverride(null); // the library on this device needs none
    setServerTokenOverride('key');
    expect(getServerTokenOverride()).toBeNull();
  });
});

it('knows a direct connection by its id, and keeps no access key for one', () => {
  const store = stubLocalStorage();
  expect(['7', directAddress('7'), directAddress(''), 'https://a.example', null].map(directLibrary)).toEqual([null, '7', null, null, null]);
  setServerToken(directAddress('7'), 'key');
  expect([getServerToken(directAddress('7')), store.size]).toEqual([null, 0]);
  expect(isSameServer(directAddress('7'), directAddress('7'))).toBe(false);
  vi.unstubAllGlobals();
});
