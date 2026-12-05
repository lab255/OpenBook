import {expect, test} from 'vitest';
import {assertHolds, assertViolates, explore} from '../explore';
import {ledgerApiModel, ledgerModel} from './write-ledger';
function record(result: ReturnType<typeof explore>): void {
  expect(result.complete).toBe(true);
  console.info(result.model, { states: result.states, transitions: result.transitions });
}
for (const serialized of [true, false]) {
  for (const [slot, fingerprint] of [[0, 0], [0, 1], [1, 0]]) {
    test(`W5 generator consistency: two requests, two fingerprints, <=2 composite slots, one GC/slot, serialized=${serialized} slot=${slot} fp=${fingerprint}`, () => {
      const start = performance.now();
      const result = explore(ledgerModel({
        requests: [{slot: 0, fingerprint: 0}, {slot: slot!, fingerprint: fingerprint!}],
        backend: serialized ? 'PGlite' : 'READ COMMITTED',
      }));
      record(result);
      assertHolds(result);
      console.info('wall ms', performance.now() - start);
    });
  }
}
for (const [fault, property] of [['duplicate', 'once'], ['replay', 'replay'], ['fingerprint', 'fingerprint'], ['abort', 'abort'], ['gc', 'gc'], ['probe', 'probe']] as const) {
  test(`W5 mutation ${fault} is detected at two requests / one key`, () => {
    const result = explore(ledgerModel({
      requests: [{slot: 0, fingerprint: 0}, {slot: 0, fingerprint: fault === 'fingerprint' ? 1 : 0}],
      backend: 'READ COMMITTED',
      fault,
    }));
    record(result);
    assertViolates(result, property);
  });
}
test('W5 trace generator coverage only: seven operations at depth three', () => {
  const result = explore(ledgerApiModel());
  record(result);
  expect([result.states, result.transitions]).toEqual([14, 56]);
});
test('TTL expiry deliberately permits a second committed effect for the same key', () => {
  const model = ledgerModel({ requests: [{ slot: 0, fingerprint: 0 }, { slot: 0, fingerprint: 0 }], backend: 'READ COMMITTED' });
  const result = explore({ ...model, invariants: { eternalDedup: s => s.total.every(n => n <= 1) } });
  record(result);
  assertViolates(result, 'eternalDedup');
});
