// @ts-expect-error -- node:fs is available to Vitest, not the browser SDK.
import {readFileSync} from 'node:fs';
import {expect, test} from 'vitest';
import {isOrderKey, keyBetween, keysBetween} from './orderKeys';

function boundedKeys(): string[] {
  let words = [''];
  const keys: string[] = [];
  for (let length = 1; length <= 3; length++) {
    words = words.flatMap(prefix => [...'01z'].map(digit => prefix + digit));
    keys.push(...words.filter(isOrderKey));
  }
  return keys.sort();
}
function check(a: string | null, b: string | null, keys: string[]): void {
  let previous = a;
  for (const key of keys) {
    expect(isOrderKey(key), 'C8 canonical key (including no trailing zero)').toBe(true);
    expect(previous === null || previous < key, 'C8 strictly ascending lower bound').toBe(true);
    expect(b === null || key < b, 'C8 upper bound').toBe(true);
    previous = key;
  }
}

test('C8 all length ≤3 keys over 01z, 378 pairs including open ends, n=0..8; Lean vectors', () => {
  const start = performance.now();
  const keys = boundedKeys();
  expect(keys).toHaveLength(26);
  const vectors: {a: string | null; b: string | null; key: string; batches: string[][]}[] = [];
  for (const a of [null, ...keys]) for (const b of [...keys, null]) {
    if (a !== null && b !== null && a >= b) continue;
    const key = keyBetween(a, b);
    check(a, b, [key]);
    const batches = Array.from({length: 9}, (_, n) => keysBetween(a, b, n));
    batches.forEach((batch, n) => {
      expect(batch).toHaveLength(n);
      check(a, b, batch);
    });
    vectors.push({a, b, key, batches});
  }
  expect(vectors).toHaveLength(378);
  const stored = JSON.parse(readFileSync(new URL('../../../verification/vectors/orderKeys.json', import.meta.url), 'utf8'));
  expect(stored).toEqual({alphabet: '01z', maxLength: 3, maxBatch: 8, vectors});
  console.info(`C8: 26 keys, 378 pairs, 3402 batches, ${Math.round(performance.now() - start)}ms`);
});

test('C8 every inverted/equal bounded pair and malformed bounds throws', () => {
  const keys = boundedKeys();
  let count = 0;
  for (const a of keys) for (const b of keys) if (a >= b) {
    expect(() => keyBetween(a, b)).toThrow(RangeError);
    for (let n = 1; n <= 8; n++) expect(() => keysBetween(a, b, n)).toThrow(RangeError);
    count++;
  }
  expect(count).toBe(351);
  for (const bad of ['', '0', '10', 'z0', '/', '{', 'a b', 'é', '🙂']) {
    expect(() => keyBetween(bad, null)).toThrow(RangeError);
    expect(() => keyBetween(null, bad)).toThrow(RangeError);
    expect(() => keysBetween(bad, null, 8)).toThrow(RangeError);
    expect(() => keysBetween(null, bad, 8)).toThrow(RangeError);
  }
  // n=0 is explicitly an empty request; it does not validate bounds.
  expect(keysBetween('bad!', '0', 0)).toEqual([]);
});

function mulberry32(seed: number): () => number {
  return () => {
    let t = seed += 0x6D2B79F5;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

test('C8 seeded 2048 repeated inserts into a narrowing gap records growth', () => {
  const random = mulberry32(0xC8);
  let a = '1';
  let b = 'z';
  let maxLength = 0;
  const growth: number[] = [];
  for (let i = 0; i < 2048; i++) {
    const mid = keyBetween(a, b);
    check(a, b, [mid]);
    maxLength = Math.max(maxLength, mid.length);
    if (random() < 0.5) a = mid;
    else b = mid;
    if ((i + 1) % 256 === 0) growth.push(maxLength);
  }
  expect(growth).toHaveLength(8);
  expect(maxLength).toBeGreaterThan(48);
  expect(maxLength).toBeLessThanOrEqual(2049);
  console.info(`C8 seed=200 inserts=2048 max lengths per 256: ${growth.join(',')}`);
});

test('C8 mutation probes detect equality, trailing zero, upper escape and batch inversion', () => {
  expect(() => check('1', 'z', ['1'])).toThrow(/lower bound/);
  expect(() => check('1', 'z', ['V0'])).toThrow(/canonical/);
  expect(() => check('1', 'z', ['z'])).toThrow(/upper bound/);
  expect(() => check('1', 'z', ['V', 'A'])).toThrow(/ascending/);
});
