// @vitest-environment node
import {expect, it} from 'vitest';
import {signInAnswer, trustSavedLibraries} from '../signInServers';

it('a page rendered without a browser starts without anybody’s answers', () => {
  expect(typeof localStorage).toBe('undefined');
  expect(() => trustSavedLibraries(['https://id.example#mira'], ['https://books.example'])).not.toThrow();
  expect(signInAnswer('https://id.example#mira', 'https://books.example')).toBeUndefined();
});
