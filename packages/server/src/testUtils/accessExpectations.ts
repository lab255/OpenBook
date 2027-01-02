import type { PrincipalClass } from './accessFixture';
import { deviceClasses, type DeviceClass } from './deviceFixture';
export interface Route {
  method: string;
  path: string;
  gate: string;
  /** Whether another computer that connects directly may ask for it. */
  device?: 'yes' | 'no';
  enumeration: boolean;
  patScopes: string[];
  unexercised?: string;
}
export type Outcome = {
  kind: 'admitted';
} | {
  kind: 'gate-denied';
  status: number;
  error: string;
  code?: string;
};
const admitted: Outcome = { kind: 'admitted' };
const denied = (status: number, error: string): Outcome => ({ kind: 'gate-denied', status, error });
const readers = ['reader', 'writer', 'admin', 'owner', 'local', 'read-pat', 'write-pat'];
const writers = ['writer', 'admin', 'owner', 'local', 'read-pat', 'write-pat'];
const admins = ['admin', 'owner', 'local'];
const creators = [...admins, 'read-pat', 'write-pat'];
const page = (who: PrincipalClass, {write}: {write: boolean}): Outcome => !readers.includes(who)
  ? denied(404, 'page not found')
  : write && !writers.includes(who)
    ? denied(403, 'you do not have write access to this page') : admitted;
// Independent declaration: this table is not generated from observed responses.
export const gates: Record<string, (who: PrincipalClass, route: Route) => Outcome> = {
  'page-read': (who) => page(who, {write: false}),
  // A suggestion or comment that somebody can't see is answered like one that isn't there.
  'page-write': (who, route) => {
    const review = /^\/api\/(suggestion|comment)s\//.exec(route.path);
    return review && !readers.includes(who) ? denied(404, `${review[1]} not found`) : page(who, {write: true});
  },
  'database-read': (who) => page(who, {write: false}),
  'database-write': (who) => page(who, {write: true}),
  ledger: (who, route) => page(who, {write: route.method !== 'GET'}),
  // Only people who may write at its page. To everybody else it isn't there.
  // Accepting the new page that waits there also takes the right to add one.
  proposal: (who, route) => !writers.includes(who) ? denied(404, 'proposal not found')
    : route.path.endsWith('/accept') && !creators.includes(who) ? denied(403, 'Someone who can add pages to this library has to accept it.') : admitted,
  'asset-read': (who) => readers.includes(who) ? admitted : denied(404, 'asset not found'),
  authenticated: (who) => who === 'guest' ? denied(401, 'sign in to view this on this instance') : admitted,
  create: (who) => creators.includes(who) ? admitted : denied(403, 'you do not have write access on this instance'),
  admin: (who) => admins.includes(who) ? admitted
    : denied(403, 'only the instance owner or an admin can export or import the whole library'),
  roster: (who) => admins.includes(who) ? admitted
    : denied(403, 'only the instance owner or an admin can manage the roster'),
  owner: (who) => ['owner', 'local'].includes(who) ? admitted
    : denied(403, 'only the instance owner can change host-sensitive configuration'),
  'owner-here': (who) => who === 'local' ? admitted : who === 'owner'
    ? denied(403, 'connected computers are managed on the computer that keeps the library')
    : denied(403, 'only the instance owner can change host-sensitive configuration'),
  door: () => ({...denied(401, 'this request didn\'t come in the way it says'), code: 'device-mark'} as Outcome),
  'PAT-only': (who) => who.endsWith('-pat') ? admitted : denied(401, 'unauthorized'),
  capability: () => denied(404, 'form not found'),
  AI: (who) => [...admins, 'viewer'].includes(who) ? admitted : denied(403, 'Only the owner and members of this library can use AI here.'),
  'AI status': (who, route) => who === 'guest' ? denied(401, 'sign in to view this on this instance') : gates.AI!(who, route),
  enumeration: () => admitted,
  public: () => admitted,
  'public-oidc': () => admitted,
};
export function expectedOutcome(route: Route, who: PrincipalClass | DeviceClass): Outcome {
  // A device may do what its person may do, in the routes that are for devices.
  if (who in deviceClasses) {
    return route.device === 'yes' ? expectedOutcome(route, deviceClasses[who as DeviceClass])
      : { ...denied(403, 'this is only done on the computer that keeps the library'), code: 'device-not-here' } as Outcome;
  }
  return expectedForPerson(route, who as PrincipalClass);
}
function expectedForPerson(route: Route, who: PrincipalClass): Outcome {
  // Ahead of who is asking.
  if (route.gate === 'door') return gates.door!(who, route);
  if (who.endsWith('-pat') && !route.patScopes.includes(who === 'read-pat' ? 'read' : 'write')) {
    return denied(403, 'this agent token is not permitted to access this resource');
  }
  if (who === 'guest' && !['GET', 'HEAD', 'OPTIONS'].includes(route.method)
    && !['capability', 'public-oidc'].includes(route.gate)) {
    return denied(403, 'guest access is read-only on this instance');
  }
  return gates[route.gate]!(who, route);
}
