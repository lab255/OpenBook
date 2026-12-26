// Tests that call setLocale directly bypass the provider's asynchronous load.
import {beforeAll} from 'vitest';
import {loadLocale, LOCALES} from '../index';

beforeAll(async () => {
  await Promise.all(LOCALES.map(({code}) => loadLocale(code)));
});
