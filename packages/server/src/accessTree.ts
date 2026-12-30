/** Reads and writes for the rules in `pageAccess.ts`. */

import {PAGE_VISIBILITIES, type AclEntry, type AclLevel, type EffectiveVisibility, type PageSharing, type PageVisibility, type SharingLeftOut, type SharingStop, type SharingUnder, type SharingUnderAfter} from '@book.dev/sdk';
import type {Db} from './dbCore';
import {dependentChildren} from './pageDependencies';
import {
  accessAt, alone, closes, foldAccess, getsMore, keepClosed, keptClosed, narrowerSetting, newPeople, opens, opensScope, opensToVisitors, perKey, perList, sameAccess, unshared, type Anyway, type AccessGrant, type AccessNode, type AccessPatch, type NewPerson, type PageAccess,
} from './pageAccess';

/** Changes to what pages hand on, and to where pages are, happen one after another. Whatever
 *  also locks pages takes this first: two that took them in different orders would wait for
 *  each other. */
export const ACCESS_TREE_LOCK = 0x0b_ac_ce_55;

export interface StoredAccessNode extends AccessNode {
  name: string | null;
  listed: boolean;
  trashed: boolean;
  position: number;
}
export type AccessNodes = Map<string, StoredAccessNode>;

const NODE_COLS = `p.id, p.name, p.visibility, p.visibility_under, p.own_access, p.listed, p.position, p.deleted_at IS NOT NULL AS trashed,
  p.database_id IS NOT NULL AS is_row,
  CASE WHEN p.database_id IS NULL THEN p.parent_id ELSE (SELECT d.page_id FROM databases d WHERE d.id = p.database_id) END AS up`;

interface NodeRow {
  id: string;
  name: string | null;
  visibility: string;
  visibility_under: string | null;
  own_access: boolean;
  listed: boolean;
  position: number;
  trashed: boolean;
  is_row: boolean;
  up: string | null;
}

interface GrantRow {
  page_id: string;
  subject: string | null;
  email: string | null;
  issuer: string | null;
  level: string;
  under: string | null;
  made: string;
}

/** The pages and all those above them, or the whole library. With `who`, only the grants
 *  that could be theirs. Trashed pages are included. Where the pages are all those within
 *  `tops`, it is enough to look for what is above these. */
export async function readAccessNodes(
  db: Db, ids: string[] | null, who?: {subject?: string | null; email?: string | null}, tops?: string[],
): Promise<AccessNodes> {
  const rows = ids
    ? await db.query<NodeRow>(
      `/* dependency-indexes */ WITH RECURSIVE above(id) AS (
         SELECT id FROM pages WHERE id = ANY($1::uuid[])
         UNION SELECT edge.id FROM above a
         JOIN LATERAL (SELECT CASE WHEN p.database_id IS NULL THEN p.parent_id
           ELSE (SELECT d.page_id FROM databases d WHERE d.id = p.database_id) END AS id
           FROM pages p WHERE p.id = a.id OFFSET 0) edge ON true WHERE edge.id IS NOT NULL
       ) SELECT n.* FROM ${tops ? '(SELECT id FROM above UNION SELECT unnest($2::uuid[]))' : 'above'} a
       JOIN LATERAL (SELECT ${NODE_COLS} FROM pages p WHERE p.id = a.id OFFSET 0) n ON true`, tops ? [tops, ids] : [ids])
    : await db.query<NodeRow>(`SELECT ${NODE_COLS} FROM pages p`);
  const people = new Map<string, AccessGrant[]>(rows.map(({id}) => [id, []]));
  const nodes: AccessNodes = new Map(rows.map((row) => [row.id, {
    id: row.id, name: row.name, up: row.up, row: row.is_row, visibility: row.visibility as PageVisibility,
    visibilityUnder: row.visibility_under as EffectiveVisibility | null, ownAccess: row.own_access, listed: row.listed, trashed: row.trashed, position: row.position, grants: people.get(row.id)!,
  }]));
  // A row can also be within a page that isn't the one it goes with.
  if (tops && rows.some(({up}) => up && !nodes.has(up))) return readAccessNodes(db, ids, who);
  const where: string[] = [];
  const params: unknown[] = [];
  if (ids) where.push(`page_id = ANY($${params.push([...nodes.keys()])}::uuid[])`);
  if (who) where.push(`(subject = $${params.push(who.subject ?? null)} OR lower(email) = lower($${params.push(who.email ?? null)}))`);
  const grants = nodes.size ? await db.query<GrantRow>(
    `SELECT page_id, subject, email, issuer, level, under, created_at::text AS made FROM page_acl ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at`, params) : [];
  for (const row of grants) {
    const entry: AclEntry = {
      ...(row.subject ? {subject: row.subject} : {}), ...(row.email ? {email: row.email} : {}), ...(row.issuer ? {issuer: row.issuer} : {}),
      level: row.level as AclLevel,
    };
    people.get(row.page_id)?.push({...entry, under: row.under as AclLevel | null, made: row.made});
  }
  return nodes;
}

/** The pages and everything under them, trashed pages included. */
export async function idsWithin(db: Db, ids: string[]): Promise<string[]> {
  return (await db.query<{id: string}>(
    `WITH RECURSIVE within(id) AS (
       SELECT id FROM pages WHERE id = ANY($1::uuid[])
       UNION SELECT p.id FROM within s ${dependentChildren('s')}
     ) SELECT id FROM within`, [ids],
  )).map((row) => row.id);
}

export async function lockAccessTree(tx: Db): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock($1)', [ACCESS_TREE_LOCK]);
}

export const accessOfAll = (nodes: ReadonlyMap<string, AccessNode>, ids: Iterable<string>, library: EffectiveVisibility): Map<string, PageAccess> => {
  const access = foldAccess(nodes, library);
  const out = new Map<string, PageAccess>();
  for (const id of ids) {
    const found = access(id);
    if (found) out.set(id, found);
  }
  return out;
};

/** Store the patches, and make `nodes` say the same. */
export async function applyPatches(tx: Db, nodes: AccessNodes, patches: ReadonlyMap<string, AccessPatch>): Promise<void> {
  if (!patches.size) return;
  const all = [...patches.values()];
  // As text: the driver for PostgreSQL sends a list of booleans as if it were one of them.
  await tx.query(
    `UPDATE pages p SET visibility = n.visibility, visibility_under = n.under, own_access = n.apart
     FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[]::boolean[]) AS n(id, visibility, under, apart) WHERE p.id = n.id`,
    [[...patches.keys()], all.map(({visibility}) => visibility), all.map(({visibilityUnder}) => visibilityUnder), all.map(({ownAccess}) => String(ownAccess))],
  );
  for (const [id, patch] of patches) Object.assign(nodes.get(id)!, patch);
}

export interface AccessWithin {
  nodes: AccessNodes;
  /** The pages asked for and everything under them. */
  access: Map<string, PageAccess>;
}

export async function accessWithin(db: Db, ids: string[], library: EffectiveVisibility): Promise<AccessWithin> {
  const inside = await idsWithin(db, ids);
  const nodes = await readAccessNodes(db, inside, undefined, ids);
  return {nodes, access: accessOfAll(nodes, inside, library)};
}

/** Whether a live row has nothing of its own, and its database's page nothing for the pages
 *  under it. Such a row goes with that page, so whatever opens the page opens the row. */
const goesWithDatabase = (nodes: AccessNodes, id: string, source: string): boolean => {
  const node = nodes.get(id)!;
  return node.row && !node.trashed && node.up === source && node.visibility === 'inherit' && !node.ownAccess && !nodes.get(source)!.visibilityUnder;
};

/** The access that the pages under `source` had, except for rows that go with it. */
const underBefore = (before: AccessWithin, nodes: AccessNodes, source: string): Map<string, PageAccess> => {
  const under = new Map(before.access);
  under.delete(source);
  for (const id of before.access.keys()) if (goesWithDatabase(before.nodes, id, source) && goesWithDatabase(nodes, id, source)) under.delete(id);
  return under;
};

/** What keeps those pages as closed as they were, when a change names only `source`. */
const keepUnderClosed = (nodes: AccessNodes, under: ReadonlyMap<string, PageAccess>, library: EffectiveVisibility): Map<string, AccessPatch> =>
  keepClosed(nodes, under, library, (id) => !nodes.get(id)!.trashed);

/**
 * Make a change to how `source` is shared, and return the live pages under it that the
 * change opens, or includes. The caller has to check them, and hold the tree's lock.
 *
 * Unless the change `includes` the pages under it, none of them opens to anybody new. Nor
 * does one in the trash, whatever the change says.
 */
export async function changeSharing(
  tx: Db, source: string, library: EffectiveVisibility, includes: boolean, change: () => Promise<unknown>,
): Promise<AccessWithin> {
  const before = await accessWithin(tx, [source], library);
  await change();
  const nodes = await readAccessNodes(tx, [...before.access.keys()], undefined, [source]);
  const under = underBefore(before, nodes, source);
  if (includes) await keepTrashClosed(tx, nodes, under, library);
  else await applyPatches(tx, nodes, keepUnderClosed(nodes, under, library));
  const after = accessOfAll(nodes, before.access.keys(), library);
  const affected = new Map<string, PageAccess>();
  for (const [id, was] of before.access) {
    const now = after.get(id)!;
    if (id === source || nodes.get(id)!.trashed) continue;
    const row = !under.has(id);
    if ((includes && getsMore(was, now, source, !row)) || newPeople(was, now).length || (!row && opensScope(was, now))) affected.set(id, was);
  }
  return {nodes: before.nodes, access: affected};
}

/** What the pages under a page keep when its own setting changes: no more than it handed on
 *  until then, which can be less than what is stored for them. Nothing is left to keep when
 *  the page takes its place's setting, and that is as closed. "Only people added here" is
 *  always kept: it holds back people as well. */
export function keptUnder(nodes: AccessNodes, id: string, setting: PageVisibility, ownAccess: boolean, library: EffectiveVisibility): EffectiveVisibility | null {
  const {up, row, visibilityUnder} = nodes.get(id)!;
  const had = visibilityUnder && foldAccess(nodes, library)(id)!.passes.visibility;
  if (!had) return null;
  if (setting !== 'inherit') return narrowerSetting(had, setting);
  if (had === 'restricted') return had;
  const place = accessAt(nodes, {id, up, row, ownAccess}, library).visibility;
  return narrowerSetting(place, had) === place ? null : had;
}

/** What {@link underBefore} found for the same pages. */
const underTried = perList<AccessWithin, Map<string, Map<string, PageAccess>>>(() => new Map());

/** How the pages of `before` would be after a change to one of them that says nothing of those
 *  under it. */
const tried = (before: AccessWithin, id: string, library: EffectiveVisibility, page: StoredAccessNode) => {
  const nodes: AccessNodes = new Map(before.nodes).set(id, page);
  // Which rows go with the page depends on nothing else about it.
  const [known, which] = [underTried(before), `${id} ${!page.visibilityUnder}`];
  const under = known.get(which) ?? underBefore(before, nodes, id);
  known.set(which, under);
  return keptClosed(nodes, under, library, (one) => !nodes.get(one)!.trashed);
};
type Tried = ReturnType<typeof tried>;

/** The page with another general setting by itself. Each is worked out once. */
export function settingsTried(before: AccessWithin, id: string, library: EffectiveVisibility): (visibility: PageVisibility) => Tried {
  const page = before.nodes.get(id)!;
  return perKey((visibility) => tried(before, id, library, {...page, visibility, visibilityUnder: keptUnder(before.nodes, id, visibility, page.ownAccess, library)}));
}

const liveUnder = (before: AccessWithin, id: string): string[] => [...before.access.keys()].filter((one) => one !== id && !before.nodes.get(one)!.trashed);

/**
 * What sharing only the page itself (`only`), or giving it another general setting that
 * says nothing of the live pages under it, would do to keep those as closed as they are.
 * Only pages that `reads` allows are counted. It is asked again with what each of them would
 * have then, for those that the person would lose, whether or not they need anything kept.
 * Changes without any of all this are left out.
 */
export function keptAlone(before: AccessWithin, id: string, library: EffectiveVisibility, reads: (id: string, then?: {node: StoredAccessNode; access: PageAccess}) => boolean, setting = settingsTried(before, id, library)): NonNullable<PageSharing['keeps']> {
  const page = before.nodes.get(id)!;
  const live = liveUnder(before, id);
  const seen = new Set(live.filter((one) => reads(one)));
  const out: NonNullable<PageSharing['keeps']> = {};
  const note = (what: keyof typeof out, then: Tried): void => {
    const patches = [...then.patches].filter(([one]) => seen.has(one));
    const separate = patches.filter(([one, {ownAccess}]) => ownAccess && !before.nodes.get(one)!.ownAccess).map(([one]) => one);
    const keep = patches.length - separate.length;
    let lose = 0;
    for (const one of seen) if (!reads(one, {node: then.nodes.get(one)!, access: then.access(one)!})) lose += 1;
    if (!patches.length && !lose) return;
    out[what] = {
      separate: separate.length, same: separate.every((one) => sameAccess(before.access.get(one)!, then.access(one)!)), setting: keep, atLeast: seen.size < live.length,
      ...(lose ? {lose} : {}),
    };
  };
  if (page.visibilityUnder || page.grants.some(({under}) => under)) note('only', tried(before, id, library, {...page, visibilityUnder: null, grants: page.grants.map((grant) => ({...grant, under: null}))}));
  for (const visibility of PAGE_VISIBILITIES) {
    if (visibility !== page.visibility) note(visibility, setting(visibility));
  }
  return out;
}

/**
 * On how many of the pages under a page somebody loses access when it gets another general
 * setting by itself. What keeps those pages closed is stored with them, so the old setting
 * mostly doesn't bring it back. Rows that go with the page aren't counted: they do what it does.
 */
export function othersLose(before: AccessWithin, id: string, library: EffectiveVisibility, reads: (id: string) => boolean, anyway: Anyway, setting = settingsTried(before, id, library)): NonNullable<PageSharing['othersLose']> {
  const page = before.nodes.get(id)!;
  const seen = liveUnder(before, id).filter((one) => reads(one));
  const out: NonNullable<PageSharing['othersLose']> = {};
  for (const visibility of PAGE_VISIBILITIES) {
    if (visibility === page.visibility) continue;
    const then = setting(visibility);
    const lost = seen.filter((one) => !goesWithDatabase(before.nodes, one, id) && closes(before.access.get(one)!, then.access(one)!, anyway));
    if (!lost.length) continue;
    const back = settingsTried({nodes: new Map(then.nodes), access: new Map([...before.access.keys()].map((one) => [one, then.access(one)!]))}, id, library)(page.visibility);
    out[visibility] = {pages: lost.length, gone: lost.filter((one) => closes(before.access.get(one)!, back.access(one)!, anyway)).length};
  }
  return out;
}

/** What {@link unshared} would end, or null when that is nothing. `above` are the people that
 *  reach the page from other pages, as far as they may be named. */
export function stopEnds(
  before: AccessWithin, id: string, library: EffectiveVisibility, reads: (id: string, then?: {node: StoredAccessNode; access: PageAccess}) => boolean, above: SharingStop['above'], anyway: Anyway,
  /** How many forms with a link each page has. */
  forms: ReadonlyMap<string, number>,
): SharingStop | null {
  const then = tried(before, id, library, unshared(before.nodes, id, library));
  const [was, now] = [before.access.get(id)!, then.access(id)!];
  const live = liveUnder(before, id);
  const lost = new Set(live.filter((one) => closes(before.access.get(one)!, then.access(one)!, anyway)));
  if (!lost.size && !before.nodes.get(id)!.grants.length && !closes(was, now, anyway)) return null;
  const seen = live.filter((one) => reads(one));
  const ended = seen.filter((one) => lost.has(one));
  const rows = ended.filter((one) => before.nodes.get(one)!.row).length;
  return {
    visibility: now.visibility,
    usual: now.visibility === library,
    ends: opensScope(now, was) ? was.visibility : null,
    above: was.grants.some(({from}) => from !== id) ? above : {names: [], more: 0},
    under: {pages: ended.length - rows, rows},
    forms: [id, ...ended].reduce((n, one) => n + (forms.get(one) ?? 0), 0),
    stay: seen.filter((one) => {
      const {visibility, from, grants} = then.access(one)!;
      return grants.length > 0 || (from !== null && opensToVisitors(visibility));
    }).length,
    ...(reads(id, {node: then.nodes.get(id)!, access: now}) ? {} : {you: true as const}),
  };
}

/** How many pages a preview names; the counts are of all of them. */
const NAMED = 200;

/**
 * What sharing a page with those under it takes in: a person added there (`people`), or
 * its general setting. Only pages that `can` reads are counted and named.
 */
export function sharingUnder(
  nodes: AccessNodes, id: string, library: EffectiveVisibility, what: 'people' | 'visibility', can: (id: string) => {canRead: boolean; canWrite: boolean}, under = childrenOf(nodes),
): SharingUnder {
  const mark: AccessGrant = {level: 'read', under: 'read'};
  const trial = new Map<string, AccessNode>(nodes);
  trial.set(id, {...nodes.get(id)!, ...(what === 'people' ? {grants: [mark]} : {visibility: 'public', visibilityUnder: 'public'})});
  const access = foldAccess(trial, library);
  const reached = (page: string): boolean => {
    const now = access(page)!;
    return what === 'people' ? now.grants.some(({grant}) => grant === mark) : now.from === id && now.visibility === 'public';
  };
  const out: SharingUnder = {pages: 0, rows: 0, names: [], leftOut: [], allowed: true};
  const seen = new Set([id]);
  const stack = [...(under.get(id) ?? [])].reverse();
  while (stack.length) {
    const page = stack.pop()!;
    if (seen.has(page.id)) continue;
    seen.add(page.id);
    const {canRead, canWrite} = can(page.id);
    if (reached(page.id)) {
      if (!canWrite) out.allowed = false;
      if (canRead) {
        if (page.row) out.rows += 1;
        else {
          out.pages += 1;
          if (out.names.length < NAMED) out.names.push({id: page.id, name: page.name, row: false});
        }
      }
      stack.push(...[...(under.get(page.id) ?? [])].reverse());
    } else if (canRead && out.leftOut.length < NAMED) {
      // People added above also stop at a page that is open to more than those under it.
      const why: SharingLeftOut['why'] = page.visibility === 'restricted' || (what === 'people' && !page.ownAccess) ? 'restricted' : page.ownAccess ? 'apart' : 'own';
      out.leftOut.push({id: page.id, name: page.name, row: page.row, why, under: countUnder(under, page.id, (inner) => can(inner).canRead)});
    }
  }
  return out;
}

/** The live pages directly under each page, in the order of the page tree. */
export function childrenOf(nodes: AccessNodes): Map<string, StoredAccessNode[]> {
  const under = new Map<string, StoredAccessNode[]>();
  for (const node of nodes.values()) {
    if (!node.up || node.trashed) continue;
    const list = under.get(node.up);
    if (list) list.push(node);
    else under.set(node.up, [node]);
  }
  for (const list of under.values()) list.sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1));
  return under;
}

/** How many of the pages under a page `counts` allows. Rows aren't counted, but the pages in them are. */
function countUnder(under: ReadonlyMap<string, StoredAccessNode[]>, id: string, counts: (id: string) => boolean): number {
  const seen = new Set([id]);
  const stack = [id];
  let n = 0;
  while (stack.length) {
    for (const child of under.get(stack.pop()!) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      stack.push(child.id);
      if (!child.row && counts(child.id)) n += 1;
    }
  }
  return n;
}

/** What the pages under a page have for a general setting once it hands on none of its own. */
export function underAfter(nodes: AccessNodes, id: string, library: EffectiveVisibility, canRead: (id: string) => boolean): SharingUnderAfter | null {
  const page = nodes.get(id)!;
  if (!page.visibilityUnder) return null;
  const now = foldAccess(nodes, library)(id)!.passes.visibility!;
  const after = foldAccess(new Map<string, AccessNode>(nodes).set(id, {...page, visibilityUnder: null}), library);
  const {visibility, from} = after(id)!.passes;
  const next = visibility ?? library;
  const than = next === now ? 'equal' : narrowerSetting(next, now) === now ? 'wider' : 'narrower';
  if (!from) return {from: 'library', page: null, visibility: next, than};
  // The page's own setting only narrows what comes from above, so name the page it comes from.
  const source = after(page.up!)!.passes.from;
  return {from: 'above', page: source && canRead(source) ? {id: source, name: nodes.get(source)!.name} : null, visibility: next, than};
}

export interface MovePlan extends AccessWithin {
  /** The live pages that somebody new could open at the new place. */
  opened: Array<{id: string; scope: EffectiveVisibility | null; people: readonly NewPerson[]}>;
  closes: boolean;
  /** What the page would be open to there. */
  there: PageAccess | null;
}

/** What would change if a page moved under `parentId` and took what comes with the place. */
export async function planMove(db: Db, id: string, parentId: string | null, library: EffectiveVisibility): Promise<MovePlan> {
  const inside = await idsWithin(db, [id]);
  const nodes = await readAccessNodes(db, parentId ? [...inside, parentId] : inside);
  const access = accessOfAll(nodes, inside, library);
  const page = nodes.get(id);
  const moved = new Map(nodes);
  if (page) moved.set(id, {...page, up: page.row ? page.up : parentId, ownAccess: false});
  const after = accessOfAll(moved, inside, library);
  const opened: MovePlan['opened'] = [];
  let closes = false;
  for (const [inner, was] of access) {
    const now = after.get(inner)!;
    if (nodes.get(inner)!.trashed) continue;
    if (opens(was, now)) opened.push({id: inner, scope: opensScope(was, now) ? now.visibility : null, people: newPeople(was, now)});
    if (opens(now, was)) closes = true;
  }
  return {nodes, access, opened, closes, there: after.get(id) ?? null};
}

/** What a move that opens pages has to be confirmed with. It changes with who gets in, and
 *  where, but holds nothing to look a person up by. */
export const moveSignature = (plan: MovePlan): string => JSON.stringify(plan.opened
  .map(({id, scope, people}) => [id, scope, people.map(({level, made}) => `${made} ${level}`).sort()])
  .sort(([a], [b]) => (a! < b! ? -1 : 1)));

/**
 * A page in the trash is on no list that anybody is shown. If a change would open it once
 * it is restored, keep it out, so that opening it stays somebody's own decision.
 */
export async function keepTrashClosed(tx: Db, nodes: AccessNodes, before: ReadonlyMap<string, PageAccess>, library: EffectiveVisibility): Promise<void> {
  const trashed = new Map([...before].filter(([id]) => nodes.get(id)?.trashed));
  if (trashed.size) await applyPatches(tx, nodes, keepClosed(nodes, trashed, library));
}

/**
 * After an import: no page opens to anybody new because of where it now is. `covered` are
 * the pages whose own access came with the import. Among themselves they are as they
 * were; only a page that now hangs under another library's page is new there.
 */
export async function keepImportClosed(
  tx: Db, before: {nodes: AccessNodes; access: ReadonlyMap<string, PageAccess>}, covered: ReadonlySet<string>, library: EffectiveVisibility,
): Promise<void> {
  const nodes = await readAccessNodes(tx, null);
  const was = new Map<string, PageAccess>();
  for (const [id, node] of nodes) {
    const up = node.up ? nodes.get(node.up) : undefined;
    const prior = before.nodes.get(id);
    if (!covered.has(id)) was.set(id, before.access.get(id) ?? alone(node, up, library));
    else if (up && !covered.has(up.id) && prior?.up !== up.id) was.set(id, alone(node, up, library));
  }
  await applyPatches(tx, nodes, keepClosed(nodes, was, library));
}
