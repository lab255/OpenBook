/**
 * Who a page is open to, once the pages above it are counted in.
 *
 * A page has its own setting and its own people. Each of them can also cover the pages
 * under it, and only then do they reach any other page. The one exception is as old as
 * databases: a row without a setting of its own goes with the page of its database, until
 * that page has a setting for the pages under it.
 *
 * What a page hands on is stored with it, and is never more than the page itself has. So
 * a setting or level that is later raised for the page alone, by an app that doesn't know
 * of the pages under it or by an older version, leaves those as they were.
 *
 * What reaches a page stops there when its own setting is "only people added here", or
 * when the page is kept out of what is above it ({@link AccessNode.ownAccess}). People from
 * above also stop at a page that hands on "only people added here".
 *
 * Section 10 of docs/sharing-access-contract-spike-OB-182.md has all of this as a table.
 *
 * This is the only place that knows these rules. It has no database and no principal:
 * the store reads the pages, and `authorize()` judges the outcome.
 */

import type {AclEntry, AclLevel, EffectiveVisibility, PageVisibility} from '@book.dev/sdk';

export interface AccessGrant extends AclEntry {
  /** What the person can do on the pages under this one. */
  under: AclLevel | null;
  /** When the person was added. */
  made?: string;
}

export interface AccessNode {
  id: string;
  /** The page this one belongs to: the page of its database for a row, else its parent. */
  up: string | null;
  /** Whether this is a row, so that `up` is the page of its database. */
  row: boolean;
  visibility: PageVisibility;
  /** The setting for the pages under this one. */
  visibilityUnder: EffectiveVisibility | null;
  /** Kept out of whatever the pages above are open to. */
  ownAccess: boolean;
  grants: AccessGrant[];
}

export interface ReceivedGrant {
  /** The page that the person was added to. */
  from: string;
  grant: AccessGrant;
}

/** What a page hands on to those under it. */
interface Passes {
  visibility: EffectiveVisibility | null;
  /** The page whose setting that is. */
  from: string | null;
  grants: ReceivedGrant[];
}

export interface PageAccess {
  visibility: EffectiveVisibility;
  /** The page whose setting decides, or `null` for the library's own. */
  from: string | null;
  /** The page's own people, then those from above. */
  grants: ReceivedGrant[];
  passes: Passes;
}

const NOTHING: Passes = {visibility: null, from: null, grants: []};

const OPENNESS: Record<EffectiveVisibility, number> = {restricted: 0, members: 1, authenticated: 2, public: 3};

type Scope = {visibility: EffectiveVisibility; from: string | null};
const narrower = (a: Scope, b: Scope): Scope => (OPENNESS[b.visibility] < OPENNESS[a.visibility] ? b : a);
export const narrowerSetting = (a: EffectiveVisibility, b: EffectiveVisibility): EffectiveVisibility => (OPENNESS[b] < OPENNESS[a] ? b : a);
export const lowerLevel = (a: AclLevel, b: AclLevel): AclLevel => (a === 'read' ? a : b);

/** Whether nothing from above reaches the page. */
export const standsAlone = (node: Pick<AccessNode, 'visibility' | 'ownAccess'>): boolean =>
  node.visibility === 'restricted' || node.ownAccess;

function accessOf(node: AccessNode, up: AccessNode | undefined, above: Passes, library: EffectiveVisibility): PageAccess {
  const alone = standsAlone(node);
  const rest: Scope = {visibility: library, from: null};
  const reaching: Scope | null = above.visibility && {visibility: above.visibility, from: above.from};
  const host: Scope | null = node.row && up && up.visibility !== 'inherit'
    ? {visibility: up.visibilityUnder ? narrowerSetting(up.visibility, up.visibilityUnder) : up.visibility, from: up.id} : null;
  const own: Scope | null = node.visibility === 'inherit' ? null : {visibility: node.visibility, from: node.id};

  const inherited = host ?? reaching ?? rest;
  const scope = own ?? (node.ownAccess ? narrower(rest, inherited) : inherited);

  let passed: Scope | null;
  if (node.visibilityUnder) passed = {visibility: narrowerSetting(node.visibilityUnder, scope.visibility), from: node.id};
  else if (!reaching) passed = null;
  else if (alone) passed = narrower(rest, reaching);
  else passed = own ? narrower(own, reaching) : reaching;

  const mine = node.grants.map((grant) => ({from: node.id, grant}));
  const received = alone ? [] : above.grants;
  return {
    ...scope,
    grants: [...mine, ...received],
    passes: {
      visibility: passed?.visibility ?? null,
      from: passed?.from ?? null,
      grants: [...mine.flatMap(({from, grant}) => {
        if (!grant.under) return [];
        const level = lowerLevel(grant.under, grant.level);
        return [{from, grant: level === grant.level ? grant : {...grant, level}}];
      }), ...(node.visibilityUnder === 'restricted' ? [] : received)],
    },
  };
}

/**
 * The access of any page in `nodes`, which has to hold every page above it too. Pages in
 * a loop (a damaged library can have one) get nothing from each other. `adjust` may
 * change a page once those above it are settled, and is asked before any page under it.
 */
export function foldAccess(
  nodes: ReadonlyMap<string, AccessNode>,
  library: EffectiveVisibility,
  adjust?: (node: AccessNode, access: PageAccess, again: () => PageAccess) => PageAccess,
): (id: string) => PageAccess | null {
  const known = new Map<string, PageAccess>();
  return (id) => {
    const path: AccessNode[] = [];
    const at = new Map<string, number>();
    let next: AccessNode | undefined = nodes.get(id);
    let loop = Infinity;
    while (next && !known.has(next.id)) {
      const seen = at.get(next.id);
      if (seen !== undefined) {
        loop = seen;
        break;
      }
      at.set(next.id, path.length);
      path.push(next);
      next = next.up ? nodes.get(next.up) : undefined;
    }
    for (let i = path.length - 1; i >= 0; i -= 1) {
      const node = path[i];
      const up = node.up ? nodes.get(node.up) : undefined;
      const above = i >= loop || !up ? NOTHING : known.get(up.id)!.passes;
      const settle = () => accessOf(node, up, above, library);
      known.set(node.id, adjust ? adjust(node, settle(), settle) : settle());
    }
    return known.get(id) ?? null;
  };
}

const key = ({subject, email, issuer}: AclEntry): string => (subject ? `s ${subject}` : `e ${email?.toLowerCase()} ${issuer}`);

/** Each person's highest level. */
const levels = (access: PageAccess): Map<string, AclEntry['level']> => {
  const out = new Map<string, AclEntry['level']>();
  for (const {grant} of access.grants) if (out.get(key(grant)) !== 'write') out.set(key(grant), grant.level);
  return out;
};

export const opensScope = (before: PageAccess, after: PageAccess): boolean =>
  OPENNESS[after.visibility] > OPENNESS[before.visibility];

/** A person, the level they would have, and the page they were added to. */
export interface NewPerson extends AccessGrant {
  on: string;
}

/** The people who can do more on the page than before. Reading a public page is no more. */
export function newPeople(before: PageAccess, after: PageAccess): NewPerson[] {
  const was = levels(before);
  const now = levels(after);
  const out = new Map<string, NewPerson>();
  for (const {from, grant} of after.grants) {
    const level = now.get(key(grant))!;
    const had = was.get(key(grant)) ?? (before.visibility === 'public' ? 'read' : undefined);
    if (had !== 'write' && had !== level && !out.has(key(grant))) out.set(key(grant), {...grant, level, on: from});
  }
  return [...out.values()];
}

/** Whether somebody can do more on the page than before. */
export const opens = (before: PageAccess, after: PageAccess): boolean =>
  opensScope(before, after) || newPeople(before, after).length > 0;

/** Whether everybody can do the same as before on a page. */
export function sameAccess(before: PageAccess, after: PageAccess): boolean {
  const [was, now] = [levels(before), levels(after)];
  return before.visibility === after.visibility && was.size === now.size && [...was].every(([who, level]) => now.get(who) === level);
}

/**
 * Whether a page now gets something from `source`, a page above it, that it did not get
 * from there before: a person, or its setting. With `setting` false, only people count.
 */
export function getsMore(before: PageAccess, after: PageAccess, source: string, setting = true): boolean {
  const had = new Map<string, AclEntry['level']>();
  for (const {from, grant} of before.grants) if (from === source) had.set(key(grant), grant.level);
  if (after.grants.some(({from, grant}) => from === source && had.get(key(grant)) !== 'write' && had.get(key(grant)) !== grant.level)) return true;
  return setting && after.from === source && (before.from !== source || opensScope(before, after));
}

/** Whether a page shares anything with those under it. */
export const handsOn = (access: PageAccess | null): boolean => !!access && (!!access.passes.visibility || access.passes.grants.length > 0);

/** The setting that a copy of a page starts with. It is as closed as the original, and a
 *  copy of an open page is no more open than any new page at that place. */
export function settingOfCopy(original: Pick<AccessNode, 'visibility' | 'ownAccess'>, nodes: ReadonlyMap<string, AccessNode>, at: Pick<AccessNode, 'id' | 'up' | 'row'>, library: EffectiveVisibility): Pick<AccessNode, 'visibility' | 'ownAccess'> {
  // A row also has something to stay out of where its database's page hands on nothing.
  const ownAccess = original.ownAccess && !!at.up && (at.row || handsOn(foldAccess(nodes, library)(at.up)));
  const {visibility} = original;
  if (visibility === 'inherit') return {visibility, ownAccess};
  const place = accessAt(nodes, {...at, ownAccess}, library).visibility;
  return {visibility: OPENNESS[visibility] > OPENNESS[place] ? 'inherit' : visibility, ownAccess};
}

/** What a new page would be open to at a place. */
export const accessAt = (nodes: ReadonlyMap<string, AccessNode>, at: Pick<AccessNode, 'id' | 'up' | 'row'> & {ownAccess?: boolean}, library: EffectiveVisibility): PageAccess =>
  foldAccess(new Map([...nodes, [at.id, {visibility: 'inherit', visibilityUnder: null, ownAccess: false, grants: [], ...at}]]), library)(at.id)!;

/** What a page has on its own, with nothing from above but the page of its database. */
export const alone = (node: AccessNode, up: AccessNode | undefined, library: EffectiveVisibility): PageAccess =>
  accessOf(node, up, NOTHING, library);

export type AccessPatch = Pick<AccessNode, 'visibility' | 'visibilityUnder' | 'ownAccess'>;

/**
 * Settings that keep the pages of `before` from opening to anybody new in the tree that
 * `nodes` now is. Pages higher up come first, so one setting often covers all those under
 * it. Only narrows: a page that is kept separate loses the people it had from above.
 *
 * A page that `stays` where it is keeps them, if only its general setting would open: then
 * it gets the setting it had from a page above as its own. A closed page can't, because its
 * own setting would keep out people from above just the same.
 */
export function keepClosed(
  nodes: ReadonlyMap<string, AccessNode>,
  before: ReadonlyMap<string, PageAccess>,
  library: EffectiveVisibility,
  stays: (id: string) => boolean = () => false,
): Map<string, AccessPatch> {
  const copy = new Map([...nodes].map(([id, node]) => [id, {...node}]));
  const patches = new Map<string, AccessPatch>();
  const access = foldAccess(copy, library, (node, now, again) => {
    const was = before.get(node.id);
    if (!was || !opens(was, now)) return now;
    const settle = (patch: Partial<AccessPatch>): PageAccess => {
      Object.assign(node, patch);
      patches.set(node.id, {visibility: node.visibility, visibilityUnder: node.visibilityUnder, ownAccess: node.ownAccess});
      return again();
    };
    const setting = {visibility: was.visibility, visibilityUnder: was.passes.visibility};
    // A page that has the library's setting goes on following it, so that a stricter one
    // always closes it.
    if (stays(node.id) && was.from !== null && was.visibility !== 'restricted' && was.passes.visibility && !newPeople(was, now).length) return settle(setting);
    const kept = settle({ownAccess: true});
    return opensScope(was, kept) ? settle(setting) : kept;
  });
  for (const id of before.keys()) access(id);
  return patches;
}
