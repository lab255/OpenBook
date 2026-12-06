// Structural input contract owned by the model; no product-package dependency.
export interface Principal {
  kind: 'guest' | 'user';
  verifiedVia: 'guest' | 'unverified' | 'synced' | 'jws' | 'local' | 'pat';
  subject: string;
  issuer: string;
  name: string;
  email?: string;
}
export interface AclEntry {
  subject?: string;
  email?: string;
  issuer?: string;
  level: 'read' | 'write';
}
type Visibility = 'public' | 'authenticated' | 'members' | 'restricted';
export interface AccessPage {
  visibility: Visibility;
  acl: AclEntry[];
}
export interface AccessCtx {
  config: {
    guestAccess: 'off' | 'read' | 'write';
    ownerSubject?: string;
    defaultVisibility: Visibility;
    emailAuthority?: string;
  };
  role: 'admin' | 'viewer' | null;
  effectiveVisibility: Visibility;
  emailIsAuthoritative: boolean;
}
export interface Decision {
  canRead: boolean;
  canWrite: boolean;
  reason: string;
}
import type { Model } from '../explore';
export const vias = ['guest', 'unverified', 'synced', 'jws', 'local', 'pat'] as const;
export const rosters = ['none', 'owner', 'admin', 'viewer', 'invited', 'suspended'] as const;
export const scopes = ['public', 'authenticated', 'members', 'restricted'] as const;
export const authority = 'https://authority.test';
export const subject = `${authority}#p`;
// Ordered ACLs, including repetitions and both orders. Subject/email keys are XOR.
export const atoms: AclEntry[] = (['read', 'write'] as const).flatMap((level) => [
  { subject, level }, { subject: 'other', level },
  ...['p@example.test', 'other@example.test'].flatMap((email) => [authority, 'https://other.test', undefined].map((issuer) => ({ email, ...(issuer ? { issuer } : {}), level }))),
]);
export const acls: AclEntry[][] = [[], ...atoms.map((a) => [a]), ...atoms.flatMap((a) => atoms.map((b) => [a, b]))];
export interface ContextPoint {
  principal: Principal;
  ctx: AccessCtx;
  roster: typeof rosters[number];
}
export function contexts(via?: Principal['verifiedVia']): ContextPoint[] {
  const points: ContextPoint[] = [];
  for (const kind of ['guest', 'user'] as const) {
    for (const verifiedVia of via ? [via] : vias) {
      for (const roster of rosters) {
        for (const claimed of [false, true]) {
          for (const guestAccess of ['off', 'read', 'write'] as const) {
            for (const effectiveVisibility of scopes) {
              for (const issuer of [authority, 'https://other.test']) {
                const principal: Principal = {
                  kind, verifiedVia, subject, issuer, name: 'p', ...(verifiedVia === 'pat' ? {} : { email: 'P@example.test' })
                };
                const config: AccessCtx['config'] = {
                  guestAccess, ownerSubject: claimed ? (roster === 'owner' ? subject : 'owner') : undefined, defaultVisibility: effectiveVisibility, emailAuthority: authority
                };
                points.push({
                  principal, roster, ctx: {
                    config,
                    effectiveVisibility,
                    role: verifiedVia === 'jws' && (roster === 'admin' || roster === 'viewer') ? roster : null,
                    emailIsAuthoritative: principal.verifiedVia === 'jws' && principal.issuer === config.emailAuthority
                  }
                });
              }
            }
          }
        }
      }
    }
  }
  return points;
}
export type Decide = (principal: Principal, page: AccessPage, ctx: AccessCtx) => Decision;
/** Independent finite specification, injected into the explorer by model tests.
* Conformance tests inject the production authorize function and compare every point.
*/
export const decide: Decide = (p, page, c) => {
  const authenticated = p.verifiedVia === 'jws' || p.verifiedVia === 'pat';
  const local = p.verifiedVia === 'local';
  if (c.config.ownerSubject === undefined) {
    return {
      canRead: authenticated || local || c.config.guestAccess !== 'off', canWrite: authenticated || local || c.config.guestAccess === 'write', reason: 'legacy-guest-gate'
    };
  }
  const matched = page.acl.filter((entry) => entry.subject
    ? authenticated && entry.subject === p.subject
    : c.emailIsAuthoritative && !!p.email && entry.email?.toLowerCase() === p.email.toLowerCase() && entry.issuer === c.config.emailAuthority);
  const aclWrite = matched.some((entry) => entry.level === 'write');
  const owner = authenticated && p.subject === c.config.ownerSubject;
  const canRead = grants(p, page, c);
  const canWrite = local || owner || c.role === 'admin' || aclWrite;
  const reason = local ? 'local-owner' : owner ? 'owner' : aclWrite ? 'acl-write'
    : c.role === 'admin' ? 'admin' : matched.length > 0 ? 'acl-read'
      : c.role === 'viewer' ? (canRead ? 'viewer-readonly' : 'no-grant')
        : canRead ? 'visibility-scope' : !authenticated && c.config.guestAccess === 'off' ? 'guest-disabled' : 'no-grant';
  return { canRead, canWrite, reason };
};
export function pageAt(aclIndex: number, ctx: AccessCtx): AccessPage { return { visibility: ctx.effectiveVisibility, acl: acls[aclIndex]! }; }
const equal = (a: Decision, b: Decision) => a.canRead === b.canRead && a.canWrite === b.canWrite && a.reason === b.reason;
/** Independent declarative grants, not the implementation's precedence ladder. */
export function grants(p: Principal, page: AccessPage, c: AccessCtx): boolean {
  const authenticated = ['jws', 'pat'].includes(p.verifiedVia);
  const local = p.verifiedVia === 'local';
  if (c.config.ownerSubject === undefined) {
    return c.config.guestAccess !== 'off' || authenticated || local;
  }
  if (local || (authenticated && p.subject === c.config.ownerSubject) || c.role === 'admin') {
    return true;
  }
  const aclGrant = page.acl.some((entry) => {
    if (entry.subject) return authenticated && entry.subject === p.subject;
    return c.emailIsAuthoritative && !!p.email
      && entry.email?.toLowerCase() === p.email.toLowerCase()
      && entry.issuer === c.config.emailAuthority;
  });
  if (aclGrant) return true;
  const publicRead = c.effectiveVisibility === 'public'
    && (c.config.guestAccess !== 'off' || authenticated || local);
  const authenticatedRead = c.effectiveVisibility === 'authenticated' && authenticated;
  const memberRead = c.effectiveVisibility === 'members' && c.role !== null;
  return publicRead || authenticatedRead || memberRead;
}
export function laws(point: ContextPoint, page: AccessPage, run: Decide = decide): Record<string, boolean> {
  const { principal: p, ctx: c } = point;
  const d = run(p, page, c);
  const unauthenticated = !['jws', 'local', 'pat'].includes(p.verifiedVia);
  const withoutForeignSubjects = { ...page, acl: page.acl.filter((a) => !a.subject || a.subject === p.subject) };
  const withoutUntrustedEmails = {
    ...page, acl: page.acl.filter((a) => !a.email || (c.emailIsAuthoritative && a.issuer === c.config.emailAuthority))
  };
  const withoutForeignEmails = {
    ...page, acl: page.acl.filter((a) => !a.email || a.email.toLowerCase() === p.email?.toLowerCase())
  };
  return {
    A1: !d.canWrite || d.canRead,
    A2: grants(p, page, c) || (!d.canRead && !d.canWrite),
    A3: c.config.ownerSubject === undefined || !unauthenticated || !d.canWrite,
    A4: equal(d, run(p, withoutUntrustedEmails, c)),
    A5: equal(d, run(p, withoutForeignSubjects, c)) && equal(d, run(p, withoutForeignEmails, c)),
  };
}
export function accessModel(via: Principal['verifiedVia'], run: Decide): Model<number> {
  const points = contexts(via);
  let lastIndex = -1;
  let checks: Record<string, boolean> = {};
  return {
    name: `access-${via}: kinds=2 roster=6 claim=2 guest=3 scope=4 issuer=2 ACL=0..2/16 atoms`,
    init: () => Array.from({ length: points.length * acls.length }, (_, i) => i),
    key: String,
    next: () => [],
    terminal: () => true,
    invariants: Object.fromEntries(['A1', 'A2', 'A3', 'A4', 'A5'].map((law) => [
      law, (index: number) => {
        if (lastIndex !== index) {
          const point = points[Math.floor(index / acls.length)]!;
          checks = laws(point, pageAt(index % acls.length, point.ctx), run);
          lastIndex = index;
        }
        return checks[law]!;
      }
    ])),
  };
}
// Plain JSON factorised table: rows are context indexes; columns are ACL indexes.
// Each character indexes `decisions`. No hashing or lossy compression.
export function golden(run: Decide) {
  const points = contexts();
  const decisions: Decision[] = [];
  const rows = points.map(({ principal, ctx }) => acls.map((_, i) => {
    const decision = run(principal, pageAt(i, ctx), ctx);
    let code = decisions.findIndex((d) => equal(d, decision));
    if (code < 0) {
      code = decisions.length;
      decisions.push(decision);
    }
    return String.fromCharCode(65 + code);
  }).join(''));
  return { schema: 1, contexts: points, acls, decisions, rows };
}
/** One input/output row per line so reviewed ladder changes produce useful diffs. */
export function serializeGolden(table: ReturnType<typeof golden>): string {
  const array = (values: unknown[]) => '[\n' + values.map((v) => '    ' + JSON.stringify(v)).join(',\n') + '\n  ]';
  return '{\n  "schema": 1,\n  "contexts": ' + array(table.contexts)
    + ',\n  "acls": ' + array(table.acls)
    + ',\n  "decisions": ' + array(table.decisions)
    + ',\n  "rows": ' + array(table.rows) + '\n}\n';
}
