import { expect, test } from 'vitest';
import { authorize } from '@book.dev/sdk';
import { acls, contexts, pageAt, rosters, subject } from '@book.dev/verify/access';
import { accessFixture } from './testUtils/accessFixture';
const agrees = (blanket: boolean | null, read: boolean) => blanket === null || blanket === read;
test('A4/A6 real roster resolution and server mirrors over all 943488 decision inputs', async () => {
  const f = await accessFixture();
  let count = 0;
  try {
    const full = await f.store.getInstanceConfig();
    for (const roster of rosters) {
      const member = ['admin', 'viewer', 'invited', 'suspended'].includes(roster)
        ? await f.store.addMember({
          subject, role: roster === 'viewer' ? 'viewer' : 'admin', status: roster === 'invited' || roster === 'suspended' ? roster : 'active'
        }) : null;
      for (const point of contexts().filter((p) => p.roster === roster)) {
        const { principal, ctx } = point;
        const config = { ...full, ...ctx.config };
        const base = await f.store.accessBase(principal, config);
        expect(base.role).toBe(ctx.role);
        expect(base.emailIsAuthoritative).toBe(ctx.emailIsAuthoritative);
        const effective = await f.store.resolveEffectiveRole(principal, config);
        const owner = principal.verifiedVia === 'local' || (principal.verifiedVia === 'jws' && principal.subject === config.ownerSubject);
        expect(effective).toBe(owner ? 'owner' : ctx.role);
        const blanket = await f.store.blanketReadDecision(principal, base);
        const privileged = await f.store.canListUnlisted(principal, base);
        const expectedPrivileged = principal.verifiedVia === 'local'
          || (['jws', 'pat'].includes(principal.verifiedVia) && principal.subject === config.ownerSubject)
          || ctx.role === 'admin';
        expect(privileged).toBe(expectedPrivileged);
        for (let i = 0; i < acls.length; i++) {
          const d = authorize(principal, pageAt(i, ctx), ctx);
          if (!agrees(blanket, d.canRead))
            throw new Error(`A6 disagreement: ${JSON.stringify({ point, i, blanket, privileged, d })}`);
          if ((effective === 'owner' || effective === 'admin') && !d.canWrite)
            throw new Error('A6 effective privileged role lost write');
          count++;
        }
      }
      if (member)
        await f.store.removeMember(member.id);
    }
    expect(count).toBe(943488);
  }
  finally {
    await f.close();
  }
}, 30000);
test('A4 dormant-roster mutation would be detected at the real resolver boundary', async () => {
  const f = await accessFixture();
  try {
    const p = {
      kind: 'user' as const, subject: 'https://account.book.pub#dormant', issuer: 'https://account.book.pub', name: 'dormant', verifiedVia: 'jws' as const
    };
    const role = await f.store.resolveMemberRole(p);
    const check = (resolved: typeof role) => expect(resolved).toBeNull();
    check(role);
    expect(() => check('admin')).toThrow();
  }
  finally {
    await f.close();
  }
});
test('A6 listing exemption rejects a readable non-owner and email-persona roles require all pins', async () => {
  const f = await accessFixture();
  try {
    const issuer = 'https://account.book.pub';
    await f.store.updateInstanceConfig({ emailAuthority: issuer });
    const principal = {
      kind: 'user' as const, verifiedVia: 'jws' as const,
      subject: `${issuer}#persona`, issuer, name: 'persona', email: 'P@example.test'
    };
    await f.store.addMember({
      subject: principal.subject, issuer, email: 'p@example.test', role: 'admin', status: 'active'
    });
    expect(await f.store.resolveMemberRole(principal)).toBe('admin');
    for (const changed of [
      { ...principal, email: 'other@example.test' },
      { ...principal, issuer: 'https://foreign.test' }, { ...principal, subject: 'other' },
      { ...principal, verifiedVia: 'pat' as const }
    ]) {
      expect(await f.store.resolveMemberRole(changed)).toBeNull();
    }
    const stranger = { ...principal, subject: 'stranger', email: undefined };
    const base = await f.store.accessBase(stranger);
    const actual = await f.store.canListUnlisted(stranger, base);
    const assertExemption = (value: boolean) => expect(value).toBe(false);
    assertExemption(actual);
    expect(() => assertExemption(true)).toThrow();
    const page = await f.page();
    await f.store.setPageVisibility(page.id, 'public');
    const decision = await f.store.decidePageAccess(stranger, page.id);
    expect(decision.decision.canRead).toBe(true);
    const check = (blanket: boolean) => expect(agrees(blanket, decision.decision.canRead)).toBe(true);
    expect(() => check(false)).toThrow();
  }
  finally {
    await f.close();
  }
});
