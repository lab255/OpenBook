/**
 * A random UUID (version 4) for places without `crypto.randomUUID`. Browsers leave
 * that out on plain http, which is how OpenBook is opened from another device on
 * the same network. `getRandomValues` is there on every address.
 *
 * App code can call `crypto.randomUUID()`: `installRandomUUID.ts` fills the gap.
 * The HTTP client calls this directly, because other pages use it on its own.
 */
export function randomUUID(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return Array.from(bytes, (byte, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + byte.toString(16).padStart(2, '0')).join('');
}
