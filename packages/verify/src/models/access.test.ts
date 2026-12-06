import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { assertHolds, explore } from '../explore';
import { accessModel, acls, contexts, decide, golden, serializeGolden, laws, pageAt, vias, type Decide } from './access';
for (const via of vias) {
  test(`A1–A5 exhaustive ${via}, 157248 states, zero transitions`, () => {
    const start = performance.now();
    const result = explore(accessModel(via, decide));
    expect(result.complete).toBe(true);
    expect(result.states).toBe(157248);
    expect(result.transitions).toBe(0);
    assertHolds(result);
    console.info(`${via}: ${result.states} states, ${result.transitions} transitions, ${(performance.now() - start).toFixed(0)}ms`);
  });
}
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
    A4: (p, page, c) => decide(p, {
      ...page, acl: page.acl.map((a) => a.email ? { subject: p.subject, level: a.level } : a)
    }, c),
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
test('A5 detects a pinned-issuer grant to a different email', () => {
  const point = contexts('jws').find((p) => p.roster === 'none'
    && p.ctx.config.ownerSubject && p.ctx.effectiveVisibility === 'restricted'
    && p.ctx.emailIsAuthoritative)!;
  const page = {
    visibility: point.ctx.effectiveVisibility,
    acl: [
      {
        email: 'other@example.test', issuer: point.ctx.config.emailAuthority, level: 'write' as const
      }
    ]
  };
  expect(laws(point, page).A5).toBe(true);
  const fault: Decide = (p, input, c) => decide(p, { ...input,
    acl: input.acl.map((a) => a.email ? { ...a, email: p.email } : a) }, c);
  expect(laws(point, page, fault).A5).toBe(false);
});

test('generated points have 95004 distinct inputs on fields read by authorize', () => {
  const distinct = new Set(contexts().map(({principal: p, ctx: c}) => JSON.stringify([
    p.verifiedVia, p.subject, p.email, c.config.ownerSubject, c.config.guestAccess,
    c.config.emailAuthority, c.role, c.effectiveVisibility, c.emailIsAuthoritative,
  ])));
  expect(distinct.size).toBe(348);
  expect(distinct.size * acls.length).toBe(95004);
});
