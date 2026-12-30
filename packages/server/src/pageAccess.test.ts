/** The rules for who a page is open to, on random page trees. */
import {describe, expect, it} from 'vitest';
import type {AclLevel, EffectiveVisibility, PageVisibility} from '@book.dev/sdk';
import {foldAccess, getsMore, keepClosed, newPeople, opens, sameAccess, type AccessGrant, type AccessNode, type PageAccess} from './pageAccess';

const SETTINGS: PageVisibility[] = ['inherit', 'restricted', 'members', 'authenticated', 'public'];
const LIBRARY: EffectiveVisibility[] = ['restricted', 'members', 'authenticated', 'public'];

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

const LEVELS = ['read', 'write'] as const;
const node = (id: string, up: string | null, over: Partial<AccessNode> = {}): AccessNode =>
  ({id, up, row: false, visibility: 'inherit', visibilityUnder: null, ownAccess: false, grants: [], ...over});
const person = (subject: string, level: AclLevel = 'read', under = false): AccessGrant => ({subject, level, under: under ? level : null});
const tree = (...nodes: AccessNode[]) => new Map(nodes.map((one) => [one.id, one]));

const randomTree = ({next, pick, chance}: Dice, flags = true): Map<string, AccessNode> => {
  const nodes = new Map<string, AccessNode>();
  const size = 2 + next(14);
  for (let i = 0; i < size; i += 1) {
    const up = i === 0 || chance(15) ? null : `p${next(i)}`;
    const visibility = chance(50) ? 'inherit' : pick(SETTINGS);
    nodes.set(`p${i}`, node(`p${i}`, up, {
      row: up !== null && chance(25), visibility, visibilityUnder: flags && chance(35) ? pick(LIBRARY) : null, ownAccess: flags && chance(15),
      grants: ['ann', 'bo', 'cy'].filter(() => chance(25)).map((who) => ({subject: who, level: pick(LEVELS), under: flags && chance(50) ? pick(LEVELS) : null})),
    }));
  }
  return nodes;
};
const all = (nodes: Map<string, AccessNode>, library: EffectiveVisibility) => {
  const access = foldAccess(nodes, library);
  return new Map([...nodes.keys()].map((id) => [id, access(id)!] as const));
};
const who = (access: PageAccess) => access.grants.map(({from, grant}) => `${from}:${grant.subject}:${grant.level}`).sort();

const OPENNESS: Record<EffectiveVisibility, number> = {restricted: 0, members: 1, authenticated: 2, public: 3};

/** The first table of section 10, written from the document and not from the code. */
const fromTable = (nodes: Map<string, AccessNode>, library: EffectiveVisibility) => {
  type People = Record<string, number>;
  interface Told {open: EffectiveVisibility; people: People; hands: EffectiveVisibility | null; handsPeople: People}
  const narrower = (a: EffectiveVisibility, b: EffectiveVisibility) => (OPENNESS[b] < OPENNESS[a] ? b : a);
  const rank = (level: AclLevel) => (level === 'write' ? 2 : 1);
  const add = (to: People, name: string, level: number) => {to[name] = Math.max(to[name] ?? 0, level);};
  const tell = (id: string): Told => {
    const page = nodes.get(id)!;
    const up = page.up ? tell(page.up) : null;
    const above = up?.hands ?? null;
    const separate = page.visibility === 'restricted' || page.ownAccess;

    // A row: the setting of its database's own page, no wider than what that one hands on.
    const host = page.row && page.up ? nodes.get(page.up)! : null;
    const place = host && host.visibility !== 'inherit'
      ? narrower(host.visibility, host.visibilityUnder ?? host.visibility)
      : above ?? library;
    const open = page.visibility !== 'inherit' ? page.visibility : page.ownAccess ? narrower(library, place) : place;

    const people: People = {};
    const handsPeople: People = {};
    for (const {subject, level, under} of page.grants) {
      add(people, subject!, rank(level));
      if (under) add(handsPeople, subject!, Math.min(rank(level), rank(under)));
    }
    for (const [name, level] of separate ? [] : Object.entries(up?.handsPeople ?? {})) {
      add(people, name, level);
      if (page.visibilityUnder !== 'restricted') add(handsPeople, name, level);
    }

    const hands = page.visibilityUnder ? narrower(page.visibilityUnder, open)
      : !above ? null
        : separate ? narrower(library, above)
          : page.visibility === 'inherit' ? above : narrower(page.visibility, above);
    return {open, people, hands, handsPeople};
  };
  return tell;
};

describe('who a page is open to', () => {
  it('is what the table in section 10 says', () => {
    for (let seed = 1; seed <= 20_000; seed += 1) {
      const roll = dice(seed * 13);
      const nodes = randomTree(roll);
      const library = roll.pick(LIBRARY);
      const table = fromTable(nodes, library);
      for (const [id, access] of all(nodes, library)) {
        const {open, people} = table(id);
        const levels: Record<string, number> = {};
        for (const {grant} of access.grants) levels[grant.subject!] = Math.max(levels[grant.subject!] ?? 0, grant.level === 'write' ? 2 : 1);
        const names = [...new Set([...Object.keys(people), ...Object.keys(levels)])];
        if (access.visibility !== open || names.some((name) => people[name] !== levels[name])) {
          expect({visibility: access.visibility, levels}, `${seed} ${id} ${library} ${JSON.stringify([...nodes.values()])}`).toEqual({visibility: open, levels: people});
        }
      }
    }
  });

  it('is as it always was while nothing is shared with the pages under it', () => {
    for (let seed = 1; seed <= 2000; seed += 1) {
      const roll = dice(seed);
      const nodes = randomTree(roll, false);
      const library = roll.pick(LIBRARY);
      for (const [id, access] of all(nodes, library)) {
        const page = nodes.get(id)!;
        const host = page.row && page.up ? nodes.get(page.up)!.visibility : 'inherit';
        const setting = page.visibility !== 'inherit' ? page.visibility : host !== 'inherit' ? host : library;
        expect(access.visibility, `${seed} ${id}`).toBe(setting);
        expect(who(access)).toEqual(page.grants.map((grant) => `${id}:${grant.subject}:${grant.level}`).sort());
      }
    }
  });

  it('takes people and a setting down to every page under it', () => {
    const nodes = tree(
      node('top', null, {visibility: 'public', visibilityUnder: 'public', grants: [person('ann', 'write', true), person('bo')]}),
      node('page', 'top'), node('deep', 'page', {grants: [person('cy')]}), node('row', 'deep', {row: true}), node('beside', null),
    );
    const now = all(nodes, 'members');
    for (const id of ['page', 'deep', 'row']) expect(now.get(id)).toMatchObject({visibility: 'public', from: 'top'});
    expect(who(now.get('deep')!)).toEqual(['deep:cy:read', 'top:ann:write']);
    expect(who(now.get('row')!)).toEqual(['top:ann:write']);
    expect(now.get('beside')).toMatchObject({visibility: 'members', from: null, grants: []});
  });

  it('stops at a page for the people added there, and at one that is kept out', () => {
    for (const stop of [{visibility: 'restricted'}, {ownAccess: true}] as const) {
      const now = all(tree(
        node('top', null, {visibility: 'public', visibilityUnder: 'public', grants: [person('ann', 'write', true)]}),
        node('stop', 'top', {...stop, grants: [person('bo', 'read', true)]}), node('under', 'stop'),
      ), 'members');
      expect(now.get('stop')!.visibility).toBe('visibility' in stop ? 'restricted' : 'members');
      expect(who(now.get('stop')!)).toEqual(['stop:bo:read']);
      expect(now.get('under')!.visibility).toBe('members');
      expect(who(now.get('under')!)).toEqual(['stop:bo:read']);
    }
  });

  it('never opens a page wider through one that has a narrower setting', () => {
    const now = all(tree(
      node('top', null, {visibility: 'public', visibilityUnder: 'public'}), node('narrow', 'top', {visibility: 'members'}), node('under', 'narrow'),
    ), 'restricted');
    expect(now.get('under')!.visibility).toBe('members');
  });

  it('keeps a page inside a private section private when it is kept out of the section', () => {
    const now = all(tree(
      node('top', null, {visibility: 'restricted', visibilityUnder: 'restricted', grants: [person('ann', 'read', true)]}), node('apart', 'top', {ownAccess: true}), node('under', 'apart'),
    ), 'public');
    expect(now.get('apart')).toMatchObject({visibility: 'restricted', grants: []});
    expect(now.get('under')).toMatchObject({visibility: 'restricted', grants: []});
  });

  it('hands on what was meant for the pages under it, and never more than the page has', () => {
    const under = (top: Partial<AccessNode>) => {
      const {visibility, grants} = foldAccess(tree(node('top', null, top), node('x', 'top')), 'public')('x')!;
      return [visibility, ...grants.map(({grant}) => grant.level)];
    };
    expect(under({visibility: 'public', visibilityUnder: 'restricted'})).toEqual(['restricted']);
    expect(under({visibility: 'members', visibilityUnder: 'public'})).toEqual(['members']);
    expect(under({visibility: 'inherit', visibilityUnder: 'members'})).toEqual(['members']);
    expect(under({grants: [{subject: 'ann', level: 'write', under: 'read'}]})).toEqual(['public', 'read']);
    expect(under({grants: [{subject: 'ann', level: 'read', under: 'write'}]})).toEqual(['public', 'read']);
  });

  it('stops people from above at a page that keeps those under it for the people added there', () => {
    const grants = [person('ann', 'write', true)];
    const now = all(tree(
      node('top', null, {visibility: 'restricted', visibilityUnder: 'restricted', grants}), node('page', 'top'),
      node('open', 'page', {visibility: 'members', visibilityUnder: 'restricted', grants: [person('bo', 'read', true)]}), node('under', 'open'), node('deep', 'under'),
    ), 'public');
    // The section itself says the same, and its own people still reach all of it.
    expect(who(now.get('page')!)).toEqual(['top:ann:write']);
    expect(who(now.get('open')!)).toEqual(['open:bo:read', 'top:ann:write']);
    for (const id of ['under', 'deep']) expect([now.get(id)!.visibility, who(now.get(id)!)]).toEqual(['restricted', ['open:bo:read']]);
  });

  it('gives a row what its table\'s page has for the pages under it, where that is less', () => {
    const at = (visibilityUnder: EffectiveVisibility | null) =>
      all(tree(node('table', null, {visibility: 'public', visibilityUnder}), node('row', 'table', {row: true})), 'members').get('row')!.visibility;
    expect([at(null), at('public'), at('restricted')]).toEqual(['public', 'public', 'restricted']);
  });

  it('gives pages in a loop nothing from each other', () => {
    const now = all(tree(
      node('a', 'b', {visibility: 'public', visibilityUnder: 'public', grants: [person('ann', 'write', true)]}), node('b', 'a'), node('self', 'self'), node('c', 'b'),
    ), 'members');
    expect(now.get('b')).toMatchObject({visibility: 'members', grants: []});
    expect(now.get('c')).toMatchObject({visibility: 'members', grants: []});
    expect(now.get('self')!.visibility).toBe('members');
  });

  it('holds for a very deep tree', () => {
    const nodes = tree(node('p0', null, {grants: [person('ann', 'read', true)]}), ...Array.from({length: 20_000}, (_, i) => node(`p${i + 1}`, `p${i}`)));
    expect(foldAccess(nodes, 'members')('p20000')!.grants).toHaveLength(1);
  });
});

describe('what counts as opening', () => {
  const access = (over: Partial<AccessNode>, library: EffectiveVisibility = 'members') => foldAccess(tree(node('x', null, over)), library)('x')!;

  it('counts a wider setting, a new person and a higher level', () => {
    expect(opens(access({}), access({visibility: 'public'}))).toBe(true);
    expect(opens(access({visibility: 'public'}), access({}))).toBe(false);
    expect(opens(access({}), access({grants: [person('ann')]}))).toBe(true);
    expect(opens(access({grants: [person('ann')]}), access({grants: [person('ann', 'write')]}))).toBe(true);
    expect(opens(access({grants: [person('ann', 'write')]}), access({grants: [person('ann')]}))).toBe(false);
  });

  it('knows a person by address whatever the capitals, and only with the same authority', () => {
    const mail = (email: string, issuer: string): AccessGrant => ({email, issuer, level: 'read', under: null});
    expect(newPeople(access({grants: [mail('Kim@Example.com', 'a')]}), access({grants: [mail('kim@example.com', 'a')]}))).toEqual([]);
    expect(newPeople(access({grants: [mail('kim@example.com', 'a')]}), access({grants: [mail('kim@example.com', 'b')]}))).toHaveLength(1);
  });

  it('does not count a reader on a page that everybody could read, but does count an editor', () => {
    expect(newPeople(access({visibility: 'public'}), access({visibility: 'public', grants: [person('ann')]}))).toEqual([]);
    expect(newPeople(access({visibility: 'public'}), access({visibility: 'public', grants: [person('ann', 'write')]}))).toHaveLength(1);
  });

  it('tells what comes from one page above', () => {
    const under = (top: Partial<AccessNode>, own: Partial<AccessNode> = {}) => foldAccess(tree(node('top', null, top), node('x', 'top', own)), 'members')('x')!;
    const mine = {grants: [person('ann')]};
    expect(opens(under({}, mine), under({grants: [person('ann', 'read', true)]}, mine))).toBe(false);
    expect(getsMore(under({}, mine), under({grants: [person('ann', 'read', true)]}, mine), 'top')).toBe(true);
    const [wide, narrow] = [under({visibility: 'public', visibilityUnder: 'public'}), under({visibility: 'restricted', visibilityUnder: 'restricted'})];
    expect(getsMore(under({}), narrow, 'top')).toBe(true);
    expect(getsMore(wide, narrow, 'top')).toBe(false);
    expect(getsMore(narrow, wide, 'top')).toBe(true);
    expect(getsMore(narrow, wide, 'top', false)).toBe(false);
  });

  it('finds the same for a list that many pages share as for a copy of it', () => {
    let more = 0;
    for (let seed = 1; seed <= 1500; seed += 1) {
      const roll = dice(seed * 17);
      const nodes = randomTree(roll);
      const library = roll.pick(LIBRARY);
      const ids = [...nodes.keys()];
      const changed = new Map(nodes);
      for (const id of [roll.pick(ids), roll.pick(ids)]) changed.set(id, {...changed.get(id)!, visibility: roll.pick(SETTINGS), ownAccess: roll.chance(20), grants: [person(roll.pick(['ann', 'dee']), roll.pick(LEVELS), roll.chance(60))]});
      const [before, after] = [all(nodes, library), all(changed, library)];
      for (const id of ids) {
        const was = before.get(roll.chance(70) ? id : roll.pick(ids))!;
        const now = after.get(id)!;
        const [oldCopy, newCopy] = [structuredClone(was), structuredClone(now)];
        expect(newPeople(was, now)).toEqual(newPeople(oldCopy, newCopy));
        expect(sameAccess(was, now)).toBe(sameAccess(oldCopy, newCopy));
        for (const source of ids) expect(getsMore(was, now, source)).toBe(getsMore(oldCopy, newCopy, source));
        more += newPeople(was, now).length;
      }
    }
    expect(more).toBeGreaterThan(1000);
  });
});

describe('keeping pages closed after a change', () => {
  it('opens none of them to anybody new, whatever the change', () => {
    let kept = 0;
    for (let seed = 1; seed <= 6000; seed += 1) {
      const roll = dice(seed * 7);
      const nodes = randomTree(roll);
      const library = roll.pick(LIBRARY);
      const before = all(nodes, library);
      const ids = [...nodes.keys()];
      // Move a few pages, loops included, and share some others.
      const changed = new Map([...nodes].map(([id, one]) => [id, {...one}]));
      for (let i = roll.next(3); i >= 0; i -= 1) changed.get(roll.pick(ids))!.up = roll.chance(20) ? null : roll.pick(ids);
      if (roll.chance(40)) Object.assign(changed.get(roll.pick(ids))!, {visibility: 'public', visibilityUnder: 'public'});
      if (roll.chance(40)) changed.get(roll.pick(ids))!.grants = [person('dee', 'write', true)];
      const patches = keepClosed(changed, before, library);
      for (const [id, patch] of patches) Object.assign(changed.get(id)!, patch);
      const after = all(changed, library);
      for (const id of ids) {
        const own = changed.get(id)!.grants.some(({subject}) => subject === 'dee');
        if (!own) expect(opens(before.get(id)!, after.get(id)!), `${seed} ${id}`).toBe(false);
      }
      kept += patches.size;
      expect(changed.size).toBe(nodes.size);
    }
    expect(kept).toBeGreaterThan(1000);
  });

  it('changes nothing when nothing opens', () => {
    for (let seed = 1; seed <= 500; seed += 1) {
      const roll = dice(seed);
      const nodes = randomTree(roll);
      expect(keepClosed(nodes, all(nodes, 'members'), 'members').size).toBe(0);
    }
  });

  it('keeps what a page had for the pages added under it later', () => {
    const page = node('x', 'top', {visibilityUnder: 'restricted'});
    const before = all(tree(node('top', null, {visibility: 'members', visibilityUnder: 'members'}), page, node('in', 'x')), 'public');
    before.delete('top');
    const moved = tree(node('top', null), {...page, up: null}, node('in', 'x'));
    expect([...keepClosed(moved, before, 'public')]).toEqual([['x', {visibility: 'members', visibilityUnder: 'restricted', ownAccess: true}]]);
  });

  it('leaves a page that stays where it is to the people from above, if only its setting would open', () => {
    const section = (visibility: PageVisibility, over: Partial<AccessNode> = {}) => tree(
      node('top', null, {visibility: 'public', visibilityUnder: 'public', grants: [person('ann', 'read', true)]}),
      node('mid', 'top', {visibility, ...over}), node('x', 'mid'), node('in', 'x'),
    );
    const change = (from: Map<string, AccessNode>, to: Map<string, AccessNode>, library: EffectiveVisibility) => {
      const before = all(from, library);
      before.delete('top');
      before.delete('mid');
      const patches = keepClosed(to, before, library, () => true);
      for (const [id, patch] of patches) Object.assign(to.get(id)!, patch);
      return {patches: [...patches], x: all(to, library).get('x')!};
    };
    const open = change(section('members'), section('public'), 'members');
    expect(open.patches).toEqual([['x', {visibility: 'members', visibilityUnder: 'members', ownAccess: false}]]);
    expect(who(open.x)).toEqual(['top:ann:read']);
    // Somebody new would get in as well, so it has to be kept separate.
    expect(change(section('members', {ownAccess: true}), section('public'), 'restricted').patches).toMatchObject([['x', {ownAccess: true}]]);
    // It has the library's setting, so it goes on following the library.
    const plain = (visibility: PageVisibility) => new Map([...section(visibility)].map(([id, one]) => [id, {...one, grants: []}]));
    expect(change(plain('restricted'), plain('public'), 'members').patches).toEqual([['x', {visibility: 'inherit', visibilityUnder: null, ownAccess: true}]]);
  });

  it('changes one page for a whole section', () => {
    const under = Array.from({length: 30}, (_, i) => node(`u${i}`, i ? `u${i - 1}` : 'x'));
    const before = all(tree(node('x', null), ...under), 'members');
    const moved = tree(node('top', null, {grants: [person('ann', 'read', true)]}), node('x', 'top'), ...under);
    expect([...keepClosed(moved, before, 'members')]).toEqual([['x', {visibility: 'inherit', visibilityUnder: null, ownAccess: true}]]);
  });
});
