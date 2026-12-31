/**
 * Section 10 of docs/sharing-access-contract-spike-OB-182.md, on random trees and random
 * changes: nobody can open or change a page after a change that did not name that page.
 * What a change names is worked out here from that table, not from the code.
 *
 * The changes are made by the owner and by the people added to the pages. Somebody else
 * than the owner opens nothing they can't change, and is refused only because of that.
 * Imports, confirmed moves, agents and email invitations are in pagesUnder.test.ts.
 */
import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {
  authorize, emptyPageSnapshot, guestPrincipal,
  type AclLevel, type EffectiveVisibility, type PageVisibility, type PageVisibilityUpdate, type Principal,
} from '@book.dev/sdk';
import {idsWithin, readAccessNodes, type AccessNodes} from './accessTree';
import {PgliteDb} from './db';
import {accessAt, foldAccess} from './pageAccess';
import {PageStore} from './store';

const TREES = 400;
const CHANGES = 4;
const issuer = 'https://account.book.pub';
const user = (name: string): Principal => ({kind: 'user', subject: `${issuer}#${name}`, issuer, name, verifiedVia: 'jws'});
const owner = user('owner');
const ADDED = ['ann', 'bo', 'cy'];
/** `mia` is a member of the library, and nobody ever adds `stranger`. */
const EVERYONE: Principal[] = [...ADDED, 'mia', 'stranger'].map(user).concat(guestPrincipal());
const SETTINGS: PageVisibility[] = ['inherit', 'restricted', 'members', 'authenticated', 'public'];
const LIBRARY: EffectiveVisibility[] = ['restricted', 'members', 'authenticated', 'public'];
const LEVELS: AclLevel[] = ['read', 'write'];

/** A small repeatable random source. */
const dice = (seed: number) => {
  let state = seed;
  const next = (n: number): number => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7f_ff_ff_ff;
    return (state >> 8) % n;
  };
  return {next, pick: <T>(of: readonly T[]): T => of[next(of.length)], chance: (percent: number): boolean => next(100) < percent};
};
type Dice = ReturnType<typeof dice>;

let db: PgliteDb;
let store: PageStore;
beforeAll(async () => {
  db = await PgliteDb.create('memory://');
  store = new PageStore(db);
  await store.migrate();
  await store.updateInstanceConfig({trustedIssuers: [{issuer, jwks: {keys: []}}], ownerSubject: owner.subject!, emailAuthority: issuer});
  await store.addMember({subject: user('mia').subject!, issuer, role: 'viewer', status: 'active'});
}, 60_000);
afterAll(() => store.close());

interface Planned {
  up: number | null;
  row: boolean;
  visibility: PageVisibility;
  under: EffectiveVisibility | null;
  apart: boolean;
  trashed: boolean;
  grants: Array<{who: string; level: AclLevel; under: AclLevel | null}>;
}

/** Most trees have a shared section, a closed page in it, and pages under that one. Some have
 *  a table with a separate row. */
const plan = (roll: Dice): Planned[] => {
  const {next, pick, chance} = roll;
  const grants = (percent: number) => ADDED.filter(() => chance(percent))
    .map((who) => ({who, level: pick(LEVELS), under: chance(50) ? pick(LEVELS) : null}));
  const any = (up: number | null, row = up !== null && chance(25)): Planned => ({
    up, row, visibility: chance(55) ? 'inherit' : pick(SETTINGS), under: chance(25) ? pick(LIBRARY) : null,
    apart: chance(row ? 25 : 12), trashed: chance(row ? 30 : 8), grants: grants(20),
  });
  const pages: Planned[] = [];
  if (chance(75)) {
    const setting = pick(LIBRARY);
    pages.push({
      ...any(null), visibility: setting, under: chance(75) ? setting : null, trashed: false,
      grants: [{who: 'ann', level: pick(LEVELS), under: pick(LEVELS)}, ...grants(20).filter(({who}) => who !== 'ann')],
    });
    if (chance(30)) pages.push({...any(0), visibility: 'inherit', under: null, apart: false});
    const kept = chance(25);
    pages.push({
      ...any(pages.length - 1), visibility: kept ? 'inherit' : 'restricted', under: chance(50) ? 'restricted' : null, apart: kept, trashed: false,
    });
    for (let n = 1 + next(3); n > 0; n -= 1) pages.push({...any(pages.length - 1), visibility: chance(80) ? 'inherit' : pick(SETTINGS), apart: false});
  }
  if (chance(25)) {
    // An open table that hands on nothing, with a row that is kept separate from it.
    pages.push({...any(null), visibility: pick(['members', 'authenticated', 'public'] as const), under: null, trashed: false});
    pages.push({...any(pages.length - 1, true), visibility: 'inherit', apart: true, trashed: false});
  }
  for (let n = 1 + next(6); n > 0; n -= 1) pages.push(any(pages.length && chance(85) ? next(pages.length) : null));
  return pages;
};

/** Written as they are, so that a tree can also be one that an older version left. */
const plant = async (pages: Planned[]): Promise<string[]> => {
  await db.query('DELETE FROM page_acl');
  await db.query('DELETE FROM pages');
  const ids = pages.map(() => randomUUID());
  const tables = new Map<number, string>();
  for (const [i, page] of pages.entries()) {
    if (page.row && !tables.has(page.up!)) {
      const id = randomUUID();
      await db.query('INSERT INTO databases (id, page_id, name, schema) VALUES ($1, $2, \'Table\', \'{"properties":[],"views":[]}\')', [id, ids[page.up!]]);
      tables.set(page.up!, id);
    }
    await db.query(
      `INSERT INTO pages (id, name, data, parent_id, database_id, visibility, visibility_under, own_access, position, deleted_at)
       VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, CASE WHEN $10 THEN now() END)`,
      [ids[i], `p${i}`, JSON.stringify(emptyPageSnapshot()), page.row || page.up === null ? null : ids[page.up], page.row ? tables.get(page.up!) : null,
        page.visibility, page.under, page.apart, i, page.trashed],
    );
    for (const {who, level, under} of page.grants) {
      await db.query('INSERT INTO page_acl (page_id, subject, level, under) VALUES ($1, $2, $3, $4)', [ids[i], user(who).subject, level, under]);
    }
  }
  return ids;
};

/** What everyone can do on every page: 0 nothing, 1 open, 2 change. */
const whoCan = async (nodes: AccessNodes): Promise<Map<string, number[]>> => {
  const can = new Map([...nodes.keys()].map((id) => [id, [] as number[]]));
  for (const principal of EVERYONE) {
    const base = await store.accessBase(principal);
    const access = foldAccess(nodes, base.full.defaultVisibility ?? 'members');
    for (const [id, node] of nodes) {
      const now = access(id)!;
      const {canRead, canWrite} = authorize(
        principal, {visibility: node.visibility, acl: now.grants.map(({grant}) => grant)},
        {config: base.config, role: base.role, effectiveVisibility: now.visibility, emailIsAuthoritative: base.emailIsAuthoritative},
      );
      can.get(id)!.push(canWrite ? 2 : canRead ? 1 : 0);
    }
  }
  return can;
};

interface Change {
  says: string;
  /** The page it is about, and whether it names the pages under it too. */
  page: string | null;
  under: boolean;
  /** Who makes it, where that isn't the owner. */
  by?: string;
  /** It says nothing at all of the pages under it. */
  silent?: boolean;
  /** What the answer before it said about pages it would keep separate. */
  keeps?: 'only' | PageVisibility;
  /** Adds a page or row here, and answers with it. */
  addsTo?: string;
  copies?: string;
  run: () => Promise<unknown>;
}

const change = async (roll: Dice, ids: string[], nodes: AccessNodes, could: Map<string, number[]>, moved: string | null): Promise<Change> => {
  const {pick, chance, next} = roll;
  const live = ids.filter((id) => nodes.has(id) && !nodes.get(id)!.trashed);
  const trashed = ids.filter((id) => nodes.get(id)?.trashed);
  const restore = (id: string): Change =>
    ({says: `${nodes.get(id)!.name} comes back`, page: null, under: false, run: () => store.restorePage(id, owner)});
  if (!live.length) return restore(pick(trashed));
  // Often a closed page with something above it and something under it.
  const closed = live.filter((id) => {
    const node = nodes.get(id)!;
    return node.up && (node.visibility === 'restricted' || node.ownAccess) && [...nodes.values()].some(({up}) => up === id);
  });
  const page = closed.length && chance(60) ? pick(closed) : pick(live);
  const node = nodes.get(page)!;
  const name = node.name;
  // Somebody who can change the page, if there is anybody but the owner.
  const editors = ADDED.filter((_who, one) => could.get(page)![one] === 2);
  const by = editors.length && chance(80) ? pick(editors) : undefined;
  const as = by ? user(by) : owner;
  const kind = next(127);
  if (kind >= 112) {
    // Often of a page or row that is kept separate. It goes where Duplicate puts it: beside the page.
    const separate = live.filter((id) => nodes.get(id)!.ownAccess);
    const of = separate.length && chance(70) ? pick(separate) : page;
    const {up, row, name: original} = nodes.get(of)!;
    const host = row ? (await store.getDatabaseByPage(up!))!.id : null;
    return {
      says: `a copy of ${original}`, page: null, under: false, copies: of, ...(up ? {addsTo: up} : {}),
      run: async () => (host ? await store.createRow(host, {name: `p${ids.length}`, copyOf: of})
        : await store.upsertPage({name: `p${ids.length}`, data: emptyPageSnapshot(), parentId: up, copyOf: of})).id,
    };
  }
  if (kind >= 100) {
    // Often in the page that was moved just now.
    const at = moved && chance(60) && live.includes(moved) ? moved : page;
    const row = chance(25);
    return {
      says: `a new ${row ? 'row' : 'page'} in ${nodes.get(at)!.name}`, page: null, under: false, addsTo: at,
      run: async () => {
        if (!row) return (await store.upsertPage({name: `p${ids.length}`, data: emptyPageSnapshot(), parentId: at})).id;
        const table = await store.getDatabaseByPage(at) ?? await store.createDatabase({pageId: at, name: 'Table', schema: {properties: [], views: []}});
        return (await store.createRow(table.id, {name: `p${ids.length}`})).id;
      },
    };
  }
  if (kind < 50) {
    const update: PageVisibilityUpdate = {visibility: pick(SETTINGS)};
    if (chance(35)) update.under = chance(40);
    else if (chance(15)) update.underForAll = chance(50);
    if (chance(20)) update.ownAccess = chance(30);
    return {
      says: `${name} ${JSON.stringify(update)}`, page, under: update.underForAll ?? update.under ?? false, by,
      silent: update.underForAll === undefined && update.under === undefined,
      ...(Object.keys(update).length === 1 && update.visibility !== node.visibility ? {keeps: update.visibility} : {}),
      run: () => store.setPageVisibility(page, update, {by: as}),
    };
  }
  if (kind < 62) {
    const update = pick<PageVisibilityUpdate>([{ownAccess: false}, {ownAccess: true}, {underForAll: true}, {underForAll: false}, {under: false}]);
    // To put a page back with the pages above it says so for those under it too.
    return {
      says: `${name} ${JSON.stringify(update)}`, page, under: update.underForAll === true || update.ownAccess === false, by,
      ...(update.underForAll === false ? {keeps: 'only'} : {}),
      run: () => store.setPageVisibility(page, update, {by: as}),
    };
  }
  if (kind < 74) {
    const under = pick([undefined, true, false]);
    const [who, level] = [pick(ADDED), pick(LEVELS)];
    return {
      says: `${name} + ${who} ${level} ${under}`, page, under: under === true, by, silent: under === undefined,
      run: () => store.setPageAcl(page, {subject: user(who).subject!, level, ...(under === undefined ? {} : {under})}, as),
    };
  }
  if (kind < 79) {
    const who = pick(ADDED);
    return {says: `${name} - ${who}`, page: null, under: false, run: () => store.removePageAcl(page, {subject: user(who).subject!})};
  }
  if (kind < 92) {
    const to = chance(20) ? null : pick(live);
    return {says: `${name} moves to ${to && nodes.get(to)!.name}`, page: null, under: false, run: () => store.movePage(page, to, [], owner)};
  }
  if (kind < 96) return {says: `${name} goes to the trash`, page: null, under: false, run: () => store.deletePage(page, owner)};
  return restore(trashed.length ? pick(trashed) : page);
};

/** A live row with nothing of its own goes with its database's page, unless that page has
 *  said something for the pages under it. */
const goesWith = (nodes: AccessNodes, id: string, page: string): boolean => {
  const node = nodes.get(id)!;
  return node.row && !node.trashed && node.up === page && node.visibility === 'inherit' && !node.ownAccess && !nodes.get(page)!.visibilityUnder;
};

describe('any change to who can open a page', () => {
  it('lets nobody new into a page that it did not name', async () => {
    const wrong: string[] = [];
    let opened = 0;
    let closedInShared = 0;
    let refused = 0;
    let forbidden = 0;
    let separated = 0;
    let lost = 0;
    let lostOthers = 0;
    let marked = 0;
    let added = 0;
    let copied = 0;
    for (let seed = 1; seed <= TREES; seed += 1) {
      const roll = dice(seed * 11);
      const pages = plan(roll);
      const library = roll.pick(LIBRARY);
      await store.updateInstanceConfig({defaultVisibility: library});
      const ids = await plant(pages);
      const said: string[] = [];
      let moved: string | null = null;
      for (let i = 0; i < CHANGES; i += 1) {
        const before = await readAccessNodes(db, null);
        const could = await whoCan(before);
        const {says, page, under, by, silent, keeps, addsTo, copies, run} = await change(roll, ids, before, could, moved);
        said.push(by ? `${by}: ${says}` : says);
        const tell = (what: string) => wrong.push(`tree ${seed}, library ${library}: ${JSON.stringify(pages)}\n  ${said.join('; ')}\n  ${what}`);
        moved = says.includes(' moves to ') ? ids.find((id) => before.get(id)?.name === says.split(' ')[0]) ?? null : moved;
        const expected = keeps && !before.get(page!)!.trashed
          ? (await store.pageSharing(page!, owner)).keeps?.[keeps] ?? {separate: 0, same: true, setting: 0, atLeast: false} : null;
        // What the person who makes it is told that they would lose.
        const theirs = keeps && by && !before.get(page!)!.trashed ? (await store.pageSharing(page!, user(by))).keeps?.[keeps]?.lose ?? 0 : null;
        if (page && before.get(page)!.up && (before.get(page)!.visibility === 'restricted' || before.get(page)!.ownAccess)) closedInShared += 1;
        const inside = new Set(page && under ? await idsWithin(db, [page]) : []);
        const actor = by ? ADDED.indexOf(by) : null;
        const made = await run().catch((error: Error) => {
          // A page inside one that is in the trash can't be changed.
          if (/in trash/.test(error.message)) refused += 1;
          else if (actor !== null && /change every page/.test(error.message)) {
            forbidden += 1;
            const allTheirs = [...before.keys()].every((id) => id === page || before.get(id)!.trashed || could.get(id)![actor] === 2
              || !(inside.has(id) || goesWith(before, id, page!)));
            if (allTheirs) tell(`${by} was refused, but nothing opens that they can't change`);
          } else throw error;
          return null;
        });
        const after = await readAccessNodes(db, null);
        const can = await whoCan(after);
        if (expected !== null && made !== null) {
          const newly = [...after.values()].filter((node) => node.ownAccess && !node.trashed && !before.get(node.id)!.ownAccess);
          if (newly.length !== expected.separate) tell(`kept ${newly.length} pages separate, but said ${expected.separate}`);
          const fixed = [...after.values()].filter((one) => one.id !== page && !one.trashed && !newly.includes(one) && one.visibility !== before.get(one.id)!.visibility);
          if (fixed.length !== expected.setting) tell(`gave ${fixed.length} pages the setting they had, but said ${expected.setting}`);
          if (expected.same && newly.some(({id}) => `${can.get(id)}` !== `${could.get(id)}`)) tell('said that nothing changes on pages it keeps separate');
          separated += newly.length;
          if (theirs !== null) {
            const within = new Set(await idsWithin(db, [page!]));
            const gone = [...within].filter((id) => id !== page && !before.get(id)!.trashed && could.get(id)![actor!] > 0 && can.get(id)![actor!] === 0);
            if (theirs !== gone.length) tell(`${by} lost ${gone.length} pages, but was told ${theirs}`);
            if (gone.length) lost += 1;
            if (gone.some((id) => ![...newly, ...fixed].some((one) => one.id === id))) lostOthers += 1;
          }
        }
        // Without a word on the pages under it, a page that is added there later has no more
        // of what this page handed on than one added before the change.
        if (silent && made !== null && !before.get(page!)!.trashed) {
          const handedOn = (nodes: AccessNodes, row: boolean) => {
            const access = accessAt(nodes, {id: 'later', up: page, row}, library);
            const level = (who: string) => access.grants.filter(({from, grant}) => from === page && grant.subject === user(who).subject).map(({grant}) => LEVELS.indexOf(grant.level) + 1)[0] ?? 0;
            return {open: LIBRARY.indexOf(access.visibility), levels: ADDED.map(level)};
          };
          for (const row of [false, true]) {
            const [was, now] = [handedOn(before, row), handedOn(after, row)];
            if (before.get(page!)!.visibilityUnder) {
              marked += 1;
              if (now.open > was.open) tell(`a ${row ? 'row' : 'page'} added there later would be ${LIBRARY[now.open]}, not ${LIBRARY[was.open]}`);
            }
            if (now.levels.some((level, who) => level > was.levels[who])) tell(`a ${row ? 'row' : 'page'} added there later gives ${now.levels}, not ${was.levels}`);
          }
        }
        if (copies && typeof made === 'string') {
          copied += 1;
          can.get(made)!.forEach((level, one) => {
            if (level > could.get(copies)![one]) tell(`the copy opens to ${EVERYONE[one].name ?? 'a guest'}`);
          });
        }
        if (made && copies && !addsTo) {
          ids.push(made as string);
          could.set(made as string, can.get(made as string)!);
        }
        if (addsTo && typeof made === 'string') {
          // Nobody can do more there than on the page it was added to, or on any other new page.
          ids.push(made);
          added += 1;
          const {id: elsewhere} = await store.upsertPage({name: 'Elsewhere', data: emptyPageSnapshot()});
          const anywhere = (await whoCan(await readAccessNodes(db, [elsewhere]))).get(elsewhere)!;
          await db.query('DELETE FROM pages WHERE id = $1', [elsewhere]);
          can.get(made)!.forEach((level, one) => {
            if (level > Math.max(could.get(addsTo)![one], anywhere[one])) tell(`the new page opens to ${EVERYONE[one].name ?? 'a guest'}`);
          });
          could.set(made, can.get(made)!);
        }
        for (const [id, now] of can) {
          const more = now.flatMap((level, one) => (level > could.get(id)![one] ? [`${EVERYONE[one].kind === 'guest' ? 'guest' : EVERYONE[one].name} ${could.get(id)![one]}→${level}`] : []));
          if (!more.length) continue;
          const named = id === page || (page && goesWith(before, id, page) && goesWith(after, id, page)) || (inside.has(id) && !after.get(id)!.trashed);
          if (named) opened += 1;
          else tell(`${after.get(id)!.name}: ${more.join(', ')}`);
          if (actor !== null && could.get(id)![actor] !== 2 && !goesWith(before, id, page!)) tell(`${by} opened ${after.get(id)!.name}, which they can't change`);
        }
        if (wrong.length) break;
      }
      if (wrong.length >= 5) break;
    }
    expect(wrong.join('\n')).toBe('');
    // The trees and changes do try what this is about.
    expect(opened).toBeGreaterThan(TREES / 4);
    expect(closedInShared).toBeGreaterThan(TREES);
    expect(refused).toBeLessThan(TREES / 2);
    expect(Math.min(forbidden, separated, added, copied, marked)).toBeGreaterThan(TREES / 40);
    expect(Math.min(lost, lostOthers)).toBeGreaterThan(0);
  }, 300_000);

  it('does what was said before it, for stopping to share a page and for another general setting', async () => {
    const wrong: string[] = [];
    const tried = {stops: 0, nothing: 0, usual: 0, closer: 0, from: 0, under: 0, stay: 0, lose: 0, gone: 0, back: 0};
    for (let seed = 1; seed <= TREES && wrong.length < 5; seed += 1) {
      const roll = dice(seed * 17);
      const pages = plan(roll);
      const library = roll.pick(LIBRARY);
      await store.updateInstanceConfig({defaultVisibility: library});
      const ids = await plant(pages);
      const before = await readAccessNodes(db, null);
      const standing = (id: string | null): boolean => !id || (!before.get(id)!.trashed && standing(before.get(id)!.up));
      const live = ids.filter(standing);
      if (!live.length) continue;
      const page = roll.pick(live);
      const could = await whoCan(before);
      const within = new Set((await idsWithin(db, [page])).filter((id) => !before.get(id)!.trashed));
      const after = async (says: string) => {
        const nodes = await readAccessNodes(db, null);
        const can = await whoCan(nodes);
        const tell = (what: string) => wrong.push(`tree ${seed}, library ${library}, ${before.get(page)!.name} ${says}: ${JSON.stringify(pages)}\n  ${what}`);
        const less = [...within].filter((id) => could.get(id)!.some((level, one) => level > can.get(id)![one]));
        return {nodes, can, tell, less, under: less.filter((id) => id !== page)};
      };

      const {stop, othersLose = {}} = await store.pageSharing(page, owner);
      const setting = roll.pick(SETTINGS.filter((one) => one !== before.get(page)!.visibility));
      await store.setPageVisibility(page, setting, {by: owner});
      const set = await after(setting);
      const lost = set.under.filter((id) => !goesWith(before, id, page));
      if (lost.length !== (othersLose[setting]?.pages ?? 0)) set.tell(`somebody lost ${lost.length} pages, but it said ${JSON.stringify(othersLose[setting])}`);
      await store.setPageVisibility(page, before.get(page)!.visibility, {by: owner});
      const back = await after(`${setting} and back`);
      if (lost.length) {
        const gone = lost.filter((id) => could.get(id)!.some((level, one) => level > back.can.get(id)![one])).length;
        if (gone !== othersLose[setting]?.gone) back.tell(`${gone} of ${lost.length} pages stayed closed, but it said ${JSON.stringify(othersLose[setting])}`);
        tried.gone += gone;
        tried.back += lost.length - gone;
        tried.lose += 1;
      }

      await db.query('DELETE FROM databases');
      const again = await plant(pages);
      const same = (id: string) => again[ids.indexOf(id)];
      const were = new Map(ids.map((id) => [same(id), could.get(id)!]));
      await store.stopSharing(same(page), owner);
      const nodes = await readAccessNodes(db, null);
      const can = await whoCan(nodes);
      const tell = (what: string) => wrong.push(`tree ${seed}, library ${library}, stop ${before.get(page)!.name}: ${JSON.stringify(pages)}\n  ${what}`);
      for (const [id, now] of can) now.forEach((level, one) => {
        if (level > were.get(id)![one]) tell(`${nodes.get(id)!.name} opens to ${EVERYONE[one].name}`);
      });
      const less = [...within].filter((id) => can.get(same(id))!.some((level, one) => level < could.get(id)![one]));
      if (!stop) {
        tried.nothing += 1;
        if (less.length) tell(`it said that there is nothing to end, but somebody lost ${less.length} pages`);
        continue;
      }
      tried.stops += 1;
      const now = foldAccess(nodes, library)(same(page))!;
      if (!less.length && !before.get(page)!.grants.length) tell('it ended nothing');
      if (now.grants.length) tell('people are left on the page');
      // Nobody but members is left, unless every page of the library is open to more.
      if (LIBRARY.indexOf(now.visibility) > Math.max(1, LIBRARY.indexOf(library))) tell(`it is still open: ${now.visibility}`);
      if (now.visibility !== stop.visibility || stop.usual !== (now.visibility === library)) tell(`it is ${now.visibility}, but it said ${JSON.stringify(stop)}`);
      const under = less.filter((id) => id !== page);
      const rows = under.filter((id) => before.get(id)!.row).length;
      if (stop.under.pages !== under.length - rows || stop.under.rows !== rows) tell(`${under.length - rows} pages and ${rows} rows under it ended, but it said ${JSON.stringify(stop.under)}`);
      tried[stop.usual ? 'usual' : 'closer'] += 1;
      if (stop.above.names.length) tried.from += 1;
      if (under.length) tried.under += 1;
      if (stop.stay) tried.stay += 1;
    }
    expect(wrong.join('\n')).toBe('');
    expect(tried.stops).toBeGreaterThan(TREES / 3);
    const {back, ...most} = tried;
    expect(back).toBeGreaterThan(0);
    expect(Math.min(...Object.values(most)), JSON.stringify(tried)).toBeGreaterThan(TREES / 100);
  }, 300_000);
});
