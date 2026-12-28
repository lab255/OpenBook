import {randomUUID} from './uuid.js';

/**
 * Browsers leave `crypto.randomUUID` out on plain http, and so do older ones.
 * Import this first wherever OpenBook starts running in a browser: at the web
 * app's entry, and in each worker, which has a `crypto` of its own. Without it
 * new pages fail, and `shortId` counts from 1 again on every visit, so that a new
 * block or column can get the id of an old one.
 */
if (typeof globalThis.crypto.randomUUID !== 'function') {
  globalThis.crypto.randomUUID = randomUUID as Crypto['randomUUID'];
}
