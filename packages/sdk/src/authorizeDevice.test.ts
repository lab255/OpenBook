import {describe, expect, it} from 'vitest';
import {authorize, type AccessCtx} from './authorize';
import type {DeviceUse} from './devices';
import type {Principal, VerifiedVia} from './identity';
import type {AclLevel} from './types';

const OWNER = 'https://account.example#owner';
const BEN = 'https://account.example#ben';
const who = (subject: string, verifiedVia: VerifiedVia = 'device'): Principal => ({kind: 'user', subject, issuer: '', name: '', verifiedVia, assertion: {kid: 'd1'}});
const ask = (device: DeviceUse | null | undefined, subject: string, {visibility = 'restricted', acl = [], role = null, guestAccess = 'read', ownerSubject = OWNER as string | null, via = 'device'}: {
  visibility?: AccessCtx['effectiveVisibility']; acl?: Array<{subject: string; level: AclLevel}>; role?: AccessCtx['role']; guestAccess?: 'off' | 'read' | 'write'; ownerSubject?: string | null; via?: VerifiedVia;
} = {}) => {
  const {canRead, canWrite} = authorize(who(subject, via), {visibility, acl}, {
    config: {guestAccess, ownerSubject: ownerSubject ?? undefined, defaultVisibility: 'members'}, role, effectiveVisibility: visibility, emailIsAuthoritative: false, device,
  } as AccessCtx);
  return canWrite ? 'write' : canRead ? 'read' : 'nothing';
};

describe('a device', () => {
  it('may do nothing that the library doesn\'t say now', () => {
    for (const device of [null, undefined]) expect(ask(device, OWNER, {visibility: 'public', role: 'admin', acl: [{subject: OWNER, level: 'write'}]})).toBe('nothing');
    for (const device of ['me', 'person', 'new'] as const) expect(ask(device, BEN, {visibility: 'public', guestAccess: 'write', ownerSubject: null})).toBe('nothing');
  });

  it('of the owner opens everything, and of somebody who isn\'t any more, nothing', () => {
    expect(ask('me', OWNER)).toBe('write');
    expect(ask('me', BEN, {visibility: 'public', role: 'admin'})).toBe('nothing');
  });

  it('of a person has their rights, and never the owner\'s', () => {
    expect(ask('person', BEN)).toBe('nothing');
    expect(ask('person', BEN, {acl: [{subject: BEN, level: 'read'}]})).toBe('read');
    expect(ask('person', BEN, {acl: [{subject: BEN, level: 'write'}]})).toBe('write');
    expect(ask('person', BEN, {role: 'admin'})).toBe('write');
    expect(ask('person', BEN, {visibility: 'authenticated'})).toBe('read');
    expect(ask('person', BEN, {visibility: 'members'})).toBe('nothing');
    expect(ask('person', BEN, {visibility: 'members', role: 'viewer'})).toBe('read');
    expect(ask('person', BEN, {visibility: 'public', guestAccess: 'off'})).toBe('read');
    expect(ask('person', OWNER)).toBe('nothing');
  });

  it('of somebody new sees public pages and what is shared with it', () => {
    expect(ask('new', 'device:d1', {visibility: 'public', guestAccess: 'write'})).toBe('read');
    expect(ask('new', 'device:d1', {visibility: 'public', guestAccess: 'off'})).toBe('nothing');
    for (const visibility of ['authenticated', 'members', 'restricted'] as const) expect(ask('new', 'device:d1', {visibility})).toBe('nothing');
    expect(ask('new', 'device:d1', {acl: [{subject: 'device:d1', level: 'write'}]})).toBe('write');
    expect(ask('new', 'device:d1', {acl: [{subject: 'device:d2', level: 'write'}]})).toBe('nothing');
  });
});

it('a kind of caller that no rule is written for is refused, not taken for a visitor', () => {
  for (const via of ['something-new', 'constructor']) expect(ask(undefined, OWNER, {visibility: 'public', guestAccess: 'write', role: 'admin', via: via as VerifiedVia})).toBe('nothing');
});
