/**
 * A random UUID (version 4). Use this instead of `crypto.randomUUID()` in
 * anything that runs in a browser: browsers leave that one out on plain http,
 * which is how OpenBook is opened from another device on the same network.
 * `getRandomValues` is there on every address.
 */
export function randomUUID(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return Array.from(bytes, (byte, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + byte.toString(16).padStart(2, '0')).join('');
}
