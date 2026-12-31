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
  grants: readonly AccessGrant[];
}

export interface ReceivedGrant {
  /** The page that the person was added to. */
  from: string;
  grant: AccessGrant;
}

/** Pages without people of their own have the very list of the page above, and what is found
 *  out about a list is remembered for it. So a list is never changed once it is made. */
export type People = readonly ReceivedGrant[];

/** What a page hands on to those under it. */
interface Passes {
  visibility: EffectiveVisibility | null;
  /** The page whose setting that is. */
  from: string | null;
  grants: People;
}

export interface PageAccess {
  visibility: EffectiveVisibility;
  /** The page whose setting decides, or `null` for the library's own. */
  from: string | null;
  /** The page's own people, then those from above. */
  grants: People;
  passes: Passes;
}

const NOBODY: People = [];
const NO_PEOPLE = {people: NOBODY, under: NOBODY};
const NOTHING: Passes = {visibility: null, from: null, grants: NOBODY};

/** Remember the answer for a list: a few lists stand for thousands of pages. */
export const perList = <L extends object, T>(find: (list: L) => T): ((list: L) => T) => {
  const known = new WeakMap<L, {found: T}>();
  return (list) => {
    let answer = known.get(list);
    if (!answer) known.set(list, answer = {found: find(list)});
    return answer.found;
  };
};
/** The same by name, for as long as it is asked. */
export const perKey = <K, T extends object>(find: (key: K) => T): ((key: K) => T) => {
  const known = new Map<K, T>();
  return (key) => {
    let answer = known.get(key);
    if (!answer) known.set(key, answer = find(key));
    return answer;
  };
};
const perPair = <T>(find: (before: People, after: People) => T): ((before: People, after: People) => T) => {
  const known = perList((before: People) => perList((after: People) => find(before, after)));
  return (before, after) => known(before)(after);
};

/** A page's own people, and what they have on the pages under it. */
const ownPeople = ({id, grants}: AccessNode): {people: People; under: People} => {
  if (!grants.length) return NO_PEOPLE;
  const known = ownOf(grants);
  let mine = known.get(id);
  if (!mine) {
    mine = {
      people: grants.map((grant) => ({from: id, grant})),
      under: grants.flatMap((grant) => {
        if (!grant.under) return [];
        const level = lowerLevel(grant.under, grant.level);
        return [{from: id, grant: level === grant.level ? grant : {...grant, level}}];
      }),
    };
    known.set(id, mine);
  }
  return mine;
};
const ownOf = perList<AccessNode['grants'], Map<string, {people: People; under: People}>>(() => new Map());
const join = perPair((mine, above): People => [...mine, ...above]);
const joined = (mine: People, above: People): People => (mine.length ? join(mine, above) : above);

const OPENNESS: Record<EffectiveVisibility, number> = {restricted: 0, members: 1, authenticated: 2, public: 3};

/** Whether a page can be opened by people who aren't members: by anyone, or by anyone signed in. */
export const opensToVisitors = (visibility: EffectiveVisibility): boolean => visibility === 'public' || visibility === 'authenticated';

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

  const mine = ownPeople(node);
  const received = alone ? NOBODY : above.grants;
  return {
    ...scope,
    grants: joined(mine.people, received),
    passes: {
      visibility: passed?.visibility ?? null,
      from: passed?.from ?? null,
      grants: joined(mine.under, node.visibilityUnder === 'restricted' ? NOBODY : received),
    },
  };
}

/**
 * The access of any page in `nodes`, which has to hold every page above it too. Pages in
 * a loop (a damaged library can have one) get nothing from each other. `adjust` may
 * change a page once those above it are settled, and is asked before any page under it. It
 * has to put the changed page in `nodes` too.
 */
export function foldAccess(
  nodes: ReadonlyMap<string, AccessNode>,
  library: EffectiveVisibility,
  adjust?: (node: AccessNode, access: PageAccess, again: (changed: AccessNode) => PageAccess) => PageAccess,
): (id: string) => PageAccess | null {
  const known = new Map<string, PageAccess>();
  const at = new Map<string, number>();
  const settled = (node: AccessNode, above: Passes): PageAccess => {
    const settle = (one: AccessNode) => accessOf(one, one.up ? nodes.get(one.up) : undefined, above, library);
    const access = adjust ? adjust(node, settle(node), settle) : settle(node);
    known.set(node.id, access);
    return access;
  };
  return (id) => {
    const found = known.get(id);
    if (found) return found;
    // Mostly the page above is settled already.
    const page = nodes.get(id);
    const above = page?.up ? known.get(page.up) : undefined;
    if (above) return settled(page!, above.passes);
    const path: AccessNode[] = [];
    at.clear();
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
      settled(node, above);
    }
    return known.get(id) ?? null;
  };
}

const key = ({subject, email, issuer}: AclEntry): string => (subject ? `s ${subject}` : `e ${email?.toLowerCase()} ${issuer}`);

/** Each person's highest level. */
const levels = perList((people: People): ReadonlyMap<string, AclLevel> => {
  const out = new Map<string, AclLevel>();
  for (const {grant} of people) if (out.get(key(grant)) !== 'write') out.set(key(grant), grant.level);
  return out;
});

export const opensScope = (before: PageAccess, after: PageAccess): boolean =>
  OPENNESS[after.visibility] > OPENNESS[before.visibility];

/** A person, the level they would have, and the page they were added to. */
export interface NewPerson extends AccessGrant {
  on: string;
}

/** The people who can do more on the page than before. Reading a public page is no more. */
export const newPeople = (before: PageAccess, after: PageAccess): readonly NewPerson[] =>
  (before.grants === after.grants ? [] : (before.visibility === 'public' ? newInPublic : newIn)(before.grants, after.grants));

const newTo = (others: AclLevel | undefined) => perPair((before, after): readonly NewPerson[] => {
  const was = levels(before);
  const now = levels(after);
  const out = new Map<string, NewPerson>();
  for (const {from, grant} of after) {
    const level = now.get(key(grant))!;
    const had = was.get(key(grant)) ?? others;
    if (had !== 'write' && had !== level && !out.has(key(grant))) out.set(key(grant), {...grant, level, on: from});
  }
  return [...out.values()];
});
const newIn = newTo(undefined);
const newInPublic = newTo('read');

/** Whether somebody can do more on the page than before. */
export const opens = (before: PageAccess, after: PageAccess): boolean =>
  opensScope(before, after) || newPeople(before, after).length > 0;

/** What a person can still do on a page without being added to it. */
export type Anyway = (who: AclEntry, setting: EffectiveVisibility) => AclLevel | null;

/** Whether somebody can do less on the page than before. */
export const closes = (before: PageAccess, after: PageAccess, anyway: Anyway): boolean => {
  if (opensScope(after, before)) return true;
  if (before.grants === after.grants) return false;
  const [was, now] = [levels(before.grants), levels(after.grants)];
  return before.grants.some(({grant}) => {
    const had = was.get(key(grant))!;
    const has = [now.get(key(grant)), anyway(grant, after.visibility)];
    return !has.includes('write') && (had === 'write' || !has.includes('read'));
  });
};

/** Whether everybody can do the same as before on a page. */
export const sameAccess = (before: PageAccess, after: PageAccess): boolean =>
  before.visibility === after.visibility && (before.grants === after.grants || samePeople(before.grants, after.grants));

const samePeople = perPair((before, after) => {
  const [was, now] = [levels(before), levels(after)];
  return was.size === now.size && [...was].every(([who, level]) => now.get(who) === level);
});

/**
 * Whether a page now gets something from `source`, a page above it, that it did not get
 * from there before: a person, or its setting. With `setting` false, only people count.
 */
export function getsMore(before: PageAccess, after: PageAccess, source: string, setting = true): boolean {
  if (before.grants !== after.grants && moreFrom(before.grants, after.grants).has(source)) return true;
  return setting && after.from === source && (before.from !== source || opensScope(before, after));
}

/** The pages that somebody was added to who can do more by that than before. */
const moreFrom = perPair((before, after): ReadonlySet<string> => {
  const had = new Map<string, AclLevel>();
  for (const {from, grant} of before) had.set(`${from} ${key(grant)}`, grant.level);
  return new Set(after.filter(({from, grant}) => {
    const level = had.get(`${from} ${key(grant)}`);
    return level !== 'write' && level !== grant.level;
  }).map(({from}) => from));
});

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

/** What is left of a setting that opens a page to more people than usual. */
const usualOf = (setting: EffectiveVisibility, library: EffectiveVisibility): EffectiveVisibility =>
  OPENNESS[library] <= OPENNESS[setting] ? library : opensToVisitors(setting) ? 'members' : setting;

/**
 * The page once it is no longer shared: without its people, and with nothing from the pages
 * above it. It has the library's usual setting, unless its own is closer than that. So is
 * what it hands on. Nobody gets more by it.
 */
export function unshared<N extends AccessNode>(nodes: ReadonlyMap<string, N>, id: string, library: EffectiveVisibility): N {
  const page = nodes.get(id)!;
  const access = foldAccess(nodes, library)(id)!;
  const above = page.up ? nodes.get(page.up) : undefined;
  const given = access.from !== null && access.from !== id;
  const reached = access.grants.some(({from}) => from !== id);
  const after = {...page, grants: []};
  if (page.visibility !== 'restricted' && (page.visibility !== 'inherit' || reached || (given && (opensToVisitors(access.visibility) || OPENNESS[access.visibility] > OPENNESS[library])))) {
    const left = usualOf(access.visibility, library);
    after.visibility = left === library ? 'inherit' : left;
    if (above && (handsOn(foldAccess(nodes, library)(above.id)) || (page.row && above.visibility !== 'inherit'))) after.ownAccess = true;
  }
  if (page.visibilityUnder) {
    const left = usualOf(access.passes.visibility!, library);
    after.visibilityUnder = left === library && left !== 'restricted' ? null : left;
  }
  return after;
}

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
  return keptClosed(new Map(nodes), before, library, stays).patches;
}

/** {@link keepClosed}, with what the pages are open to then. `copy` gets the settings too. */
export function keptClosed<N extends AccessNode>(
  copy: Map<string, N>,
  before: ReadonlyMap<string, PageAccess>,
  library: EffectiveVisibility,
  stays: (id: string) => boolean,
): {patches: Map<string, AccessPatch>; nodes: ReadonlyMap<string, N>; access: (id: string) => PageAccess | null} {
  const patches = new Map<string, AccessPatch>();
  const access = foldAccess(copy, library, (node, now, again) => {
    const was = before.get(node.id);
    if (!was || !opens(was, now)) return now;
    const settle = (patch: Partial<AccessPatch>): PageAccess => {
      const changed = {...copy.get(node.id)!, ...patch};
      copy.set(node.id, changed);
      patches.set(node.id, {visibility: changed.visibility, visibilityUnder: changed.visibilityUnder, ownAccess: changed.ownAccess});
      return again(changed);
    };
    const setting = {visibility: was.visibility, visibilityUnder: was.passes.visibility};
    // A page that has the library's setting goes on following it, so that a stricter one
    // always closes it.
    if (stays(node.id) && was.from !== null && was.visibility !== 'restricted' && was.passes.visibility && !newPeople(was, now).length) return settle(setting);
    const kept = settle({ownAccess: true});
    return opensScope(was, kept) ? settle(setting) : kept;
  });
  for (const id of before.keys()) access(id);
  return {patches, nodes: copy, access};
}
