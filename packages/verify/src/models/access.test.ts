import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { assertHolds, explore } from '../explore';
import { accessModel, acls, contexts, decide, golden, serializeGolden, laws, pageAt, vias, type Decide } from './access';
for (const via of vias)
  test(`A1–A5 exhaustive ${via}, 157248 states, zero transitions`, () => {
    const start = performance.now();
    const result = explore(accessModel(via, decide));
    expect(result.complete).toBe(true);
    expect(result.states).toBe(157248);
    expect(result.transitions).toBe(0);
    assertHolds(result);
    console.info(`${via}: ${result.states} states, ${result.transitions} transitions, ${(performance.now() - start).toFixed(0)}ms`);
  });
test('decision golden regenerates byte-for-byte (943488 decisions)', () => {
  const path = new URL('./access.golden.json', import.meta.url);
  const generated = serializeGolden(golden(decide));
  if (process.env.REGENERATE_ACCESS_GOLDEN === '1')
    writeFileSync(path, generated);
  expect(readFileSync(path, 'utf8')).toBe(generated);
});
test('every law detects a seeded fault for the right reason', () => {
  const faults: Record<string, Decide> = {
    A1: () => ({ canRead: false, canWrite: true, reason: 'fault' }),
    A2: () => ({ canRead: true, canWrite: false, reason: 'fault' }),
    A3: () => ({ canRead: true, canWrite: true, reason: 'fault' }),
    A4: (p, page, c) => decide(p, { ...page, acl: page.acl.map((a) => a.email ? { subject: p.subject, level: a.level } : a) }, c),
    A5: (p, page, c) => decide(p, { ...page, acl: page.acl.map((a) => a.subject ? { ...a, subject: p.subject } : a) }, c),
  };
  for (const [id, fault] of Object.entries(faults)) {
    let caught = false;
    for (const point of contexts()) {
      if (acls.some((_, i) => !laws(point, pageAt(i, point.ctx), fault)[id])) {
        caught = true;
        break;
      }
    }
    expect(caught, `${id} mutation must fail its own predicate`).toBe(true);
  }
});
