import { expect, test } from 'vitest';
import { authorize, type InstanceInfo } from '@book.dev/sdk';
import { acls, contexts, pageAt } from '@book.dev/verify/access';
import { canWriteFromInstance } from './useCanWrite';
import { isAdminRole, isInstanceOwner } from '../components/settings/adminGate';
test('A6 UI gates over the shared domain, with explicit coarse exceptions', () => {
  let count = 0;
  let optimistic = 0;
  let pessimistic = 0;
  for (const { principal: p, ctx: c } of contexts()) {
    const owner = p.verifiedVia === 'local' || (p.verifiedVia === 'jws' && p.subject === c.config.ownerSubject);
    const youRole = owner ? 'owner' : c.role;
    const info = {
      you: p, youRole, ownerSubject: c.config.ownerSubject ?? null, claimed: c.config.ownerSubject !== undefined, guestAccess: c.config.guestAccess
    } as InstanceInfo;
    const ui = canWriteFromInstance(info);
    const admin = isAdminRole(info);
    const policyOwner = isInstanceOwner(info);
    for (let i = 0; i < acls.length; i++) {
      const d = authorize(p, pageAt(i, c), c);
      if (admin && !d.canWrite)
        throw new Error('A6 UI admin must imply server write');
      // Owner settings also expose unclaimed setup and a subject-only identity
      // hint; those are presentation allowances, not authority grants.
      if (policyOwner && !d.canWrite && c.config.ownerSubject !== undefined && p.subject !== c.config.ownerSubject)
        throw new Error('A6 unexpected owner-settings allowance');
      if (ui && !d.canWrite) {
        optimistic++;
        if (!((p.verifiedVia === 'jws' && c.config.ownerSubject === undefined) || p.subject === c.config.ownerSubject))
          throw new Error('A6 unexpected optimistic UI writer');
      }
      if (!ui && d.canWrite) {
        pessimistic++;
        if (!(youRole === 'viewer' || d.reason === 'acl-write' || (p.verifiedVia === 'pat' && c.config.ownerSubject === undefined)))
          throw new Error('A6 unexpected pessimistic UI writer');
      }
      count++;
    }
  }
  expect(count).toBe(943488);
  expect(optimistic).toBeGreaterThan(0);
  expect(pessimistic).toBeGreaterThan(0);
  // Mutations of the concrete UI gates: local owner and anonymous claimed
  // guest are exact points outside the documented coarse exceptions.
  const local = { you: { verifiedVia: 'local' }, youRole: 'owner', ownerSubject: 'owner', claimed: true } as InstanceInfo;
  const guest = {
    you: { verifiedVia: 'guest', subject: 'guest' }, youRole: null, ownerSubject: 'owner', claimed: true, guestAccess: 'read'
  } as InstanceInfo;
  expect(canWriteFromInstance(local)).toBe(true);
  expect(isAdminRole(local)).toBe(true);
  expect(isInstanceOwner(local)).toBe(true);
  expect(canWriteFromInstance(guest)).toBe(false);
  expect(isAdminRole(guest)).toBe(false);
  expect(isInstanceOwner(guest)).toBe(false);
});
test('A6 UI mutation probes catch inverted write, admin and owner gates', () => {
  const local = { you: { verifiedVia: 'local' }, youRole: 'owner', ownerSubject: 'owner', claimed: true } as InstanceInfo;
  const guest = {
    you: { verifiedVia: 'guest', subject: 'guest' }, youRole: null, ownerSubject: 'owner', claimed: true, guestAccess: 'read'
  } as InstanceInfo;
  const check = (gate: (info: InstanceInfo) => boolean) => {
    expect(gate(local)).toBe(true);
    expect(gate(guest)).toBe(false);
  };
  for (const gate of [canWriteFromInstance, isAdminRole, isInstanceOwner]) {
    check(gate);
    expect(() => check((info) => !gate(info))).toThrow();
  }
});
