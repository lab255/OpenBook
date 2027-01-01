import {afterEach, beforeEach, expect, it} from 'vitest';
import {directAddress, setForwardingAudience} from '@book.dev/sdk';
import {otherLibraryAddress} from '@/lib/otherLibrary';
import {audienceOf, keepsThisLibrary, takesIdentity} from '../identityTarget';

const MINE = 'mira.book.cloud';
beforeEach(() => setForwardingAudience(MINE));
afterEach(() => setForwardingAudience(null));

it('knows this computer’s library, which is opened without an address', () => {
  expect(keepsThisLibrary(null)).toBe(true);
  expect(otherLibraryAddress({connectionBaseUrl: ''})).toBeNull();
  expect([audienceOf(null), takesIdentity(null)]).toEqual([MINE, true]);
});

it.each([
  ['http://localhost:4319', 'localhost:4319'],
  ['http://127.0.0.1:4319/', '127.0.0.1:4319'],
  ['http://[::1]:4319', '[::1]:4319'],
  ['http://localhost:4320', 'localhost:4320'],
  ['http://localhost', 'localhost'],
  ['http://192.168.1.5:4319', '192.168.1.5:4319'],
  ['http://localhost.example:4319', 'localhost.example:4319'],
  ['https://books.example/our/books', 'books.example'],
])('and takes no other server for it (%s)', (server, name) => {
  expect(keepsThisLibrary(server)).toBe(false);
  expect(otherLibraryAddress({connectionBaseUrl: server})).toBe(server);
  expect([audienceOf(server), takesIdentity(server)]).toEqual([name, true]);
});

it('sends no identity to a library that is connected directly, which is another computer’s', () => {
  expect([keepsThisLibrary(directAddress('1')), takesIdentity(directAddress('1'))]).toEqual([false, false]);
});

it.each(['https://anna.book.cloud', 'https://ANNA.book.cloud./', `https://${MINE}`])('and sends no identity to a web address (%s)', (server) => {
  expect(takesIdentity(server)).toBe(false);
});
