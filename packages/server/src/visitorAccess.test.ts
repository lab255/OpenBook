import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {
  authorize, chooseUsualAccess, chooseVisitorAccess, endVisitorWrites, isAddressClosed, openVisitorAddress, opensWhenOwned, visitorAccess, visitorChoices, visitorPlan,
  type AclLevel, type AddressGate, type EffectiveVisibility, type InstanceInfo, type PageVisibility, type Principal,
  type SiteVisibility, type VisitorAccess, type VisitorChoice, type VisitorLibrary, type VisitorPolicy, type VisitorSetting,
} from '@book.dev/sdk';
import {accessFixture, ISS, snapshot, type AccessFixture} from './testUtils/accessFixture';

const GUESTS = ['off', 'read', 'write'] as const;
const USUAL: EffectiveVisibility[] = ['restricted', 'members', 'authenticated', 'public'];
const GATES: AddressGate[] = [null, 'restricted', 'members', 'authenticated', 'published', 'public', 'unread', 'elsewhere'];
const PAGES: PageVisibility[] = ['inherit', 'restricted', 'members', 'authenticated', 'public'];
const ACCESS: VisitorAccess[] = ['nothing', 'shared', 'every'];
const CHOICES: VisitorChoice[] = ACCESS.flatMap((access) => [{access, write: false}, {access, write: true}]);

const user = (name: string, verifiedVia: Principal['verifiedVia'] = 'jws'): Principal => ({kind: 'user', subject: `${ISS}#${name}`, issuer: ISS, verifiedVia} as Principal);
const PEOPLE: Record<string, {who: Principal; role?: 'admin' | 'viewer'; member?: true; acl?: AclLevel}> = {
  visitor: {who: {kind: 'guest', subject: 'guest', verifiedVia: 'guest'} as Principal},
  stranger: {who: user('stranger')},
  added: {who: user('added'), acl: 'read'},
  viewer: {who: user('viewer'), role: 'viewer', member: true},
  admin: {who: user('admin'), role: 'admin', member: true},
  owner: {who: user('owner'), member: true},
  'agent of the owner': {who: user('owner', 'pat')},
  'agent of somebody else': {who: user('stranger', 'pat')},
};
/** What the web address lets through before the library is asked. It counts agents as not signed in. */
const passes = (name: string, gate: SiteVisibility): boolean => !isAddressClosed(gate)
  || (name !== 'visitor' && !name.startsWith('agent') && (gate !== 'members' || PEOPLE[name].member === true));

/** 0 nothing, 1 read, 2 read and comment, 3 change; for everybody, on every kind of page and way in. */
function levels({library, address}: VisitorSetting): Map<string, number> {
  const all = new Map<string, number>();
  const {guestAccess, defaultVisibility} = library;
  const config = {guestAccess, defaultVisibility: defaultVisibility!, emailAuthority: ISS, ...(library.claimed && {ownerSubject: `${ISS}#owner`})};
  for (const [name, {who, role, acl}] of Object.entries(PEOPLE)) for (const page of PAGES) {
    const {canRead, canWrite} = authorize(who, {acl: acl ? [{level: acl, subject: who.subject}] : [], visibility: page}, {
      config, role: library.claimed ? role ?? null : null, effectiveVisibility: page === 'inherit' ? defaultVisibility! : page, emailIsAuthoritative: who.verifiedVia === 'jws',
    });
    const level = !canRead ? 0 : canWrite ? 3 : who.kind === 'guest' && guestAccess !== 'write' ? 1 : 2;
    all.set(`${name}, ${page}, there`, level);
    if (address && address !== 'unread' && address !== 'elsewhere') all.set(`${name}, ${page}, at the web address`, passes(name, address) ? level : 0);
  }
  return all;
}
const wider = (after: VisitorSetting, before: VisitorSetting): string[] => {
  const had = levels(before);
  return [...levels(after)].filter(([key, level]) => level > (had.get(key) ?? 0)).map(([key]) => key);
};

let f: AccessFixture;
beforeEach(async () => {f = await accessFixture();});
afterEach(() => f.close());

const info = async (as: keyof AccessFixture['headers'] = 'owner'): Promise<InstanceInfo> => await (await f.app().request('/api/instance', {headers: f.headers[as]})).json() as InstanceInfo;
const put = async (patch: object) => {
  const answer = await f.app().request('/api/instance', {method: 'PUT', headers: {...f.headers.owner, 'Content-Type': 'application/json'}, body: JSON.stringify(patch)});
  expect(answer.status).toBe(200);
  return await answer.json() as VisitorPolicy;
};
const has = (library: VisitorLibrary): VisitorLibrary => ({guestAccess: library.guestAccess, defaultVisibility: library.defaultVisibility, claimed: true, ownerSubject: `${ISS}#owner`, usualBefore: library.usualBefore ?? null});

describe('every choice, from every setting that there can be', () => {
  /** What the library has after a change, as the server stores it. */
  const kept = new Map<string, VisitorLibrary>();
  const stored = async (from: VisitorLibrary, policy: VisitorPolicy | null): Promise<VisitorLibrary> => {
    if (!policy) return from;
    if (!from.claimed) return {...from, ...policy};
    const key = JSON.stringify([from, policy]);
    if (!kept.has(key)) {
      // Setting it twice makes the server forget what it remembered for another case.
      await f.store.updateInstanceConfig({defaultVisibility: 'members'});
      if (from.usualBefore) await f.store.updateInstanceConfig({defaultVisibility: from.usualBefore});
      await f.store.updateInstanceConfig({guestAccess: from.guestAccess, defaultVisibility: from.defaultVisibility!});
      kept.set(key, has({ownerSubject: null, ...await f.store.updateInstanceConfig(policy)}));
    }
    return kept.get(key)!;
  };
  /** Every step of a choice: the library, then its address. */
  const steps = async (choice: VisitorChoice, from: VisitorSetting): Promise<VisitorSetting[] | null> => {
    const plan = visitorPlan(choice, from);
    if (!plan) return null;
    const library = await stored(from.library, plan.policy);
    return [{library, address: from.address}, ...(plan.opensAddress ? [{library, address: 'published'} as const] : [])];
  };
  const starts = (): VisitorSetting[] => [true, false].flatMap((claimed) => GUESTS.flatMap((guestAccess) => USUAL.flatMap((defaultVisibility) =>
    (claimed && defaultVisibility === 'public' ? [null, 'restricted'] as const : [null]).flatMap((usualBefore) => GATES.map((address): VisitorSetting => ({
      library: {guestAccess, defaultVisibility, claimed, ownerSubject: claimed ? `${ISS}#owner` : null, usualBefore}, address,
    }))))));
  const named = (from: VisitorSetting, ...choices: VisitorChoice[]): string => JSON.stringify([from, choices]);

  it('writes nothing for what is shown already', () => {
    let shown = 0;
    for (const from of starts()) {
      const {access, write} = visitorAccess(from);
      if (access === 'nothingAtAddress' || access === 'accounts') {
        shown += 1;
        expect(visitorPlan({access: 'nothing', write: false}, from)?.policy, named(from)).toMatchObject({guestAccess: 'off'});
      } else expect(visitorPlan({access, write}, from), named(from)).toEqual({policy: null, opensAddress: false});
    }
    expect(shown).toBeGreaterThan(20);
  });

  it('opens nothing beyond its words, and ends as what was chosen', async () => {
    let made = 0;
    for (const from of starts()) for (const choice of CHOICES) {
      const says = named(from, choice);
      const after = await steps(choice, from);
      if (!after) continue;
      made += 1;
      const end = after.at(-1)!;
      expect(visitorAccess(end), says).toEqual(choice);
      // Between the two writes, nobody has more than before or after.
      const [before, last] = [levels(from), levels(end)];
      for (const [key, level] of levels(after[0])) expect(level, `${says} ${key}`).toBeLessThanOrEqual(Math.max(before.get(key) ?? 0, last.get(key) ?? 0));
      // Whoever has more at the same gate is a visitor, on the pages that the words name.
      const more = wider({...end, address: from.address}, from);
      if (choice.access === 'nothing') expect(more, says).toEqual([]);
      else if (choice.access === 'shared') expect(more.filter((key) => !key.startsWith('visitor, public,')), says).toEqual([]);
      else if (from.library.claimed) expect(more.filter((key) => !/^visitor, (public|inherit),|^[^,]+, inherit,/.test(key)), says).toEqual([]);
      // Its gate opens only where the choice needs it, and never closes.
      expect(end.address, says).toBe(after.length > 1 ? 'published' : from.address);
      if (after.length > 1) expect(isAddressClosed(from.address), says).toBe(true);
    }
    expect(made).toBeGreaterThan(300);
  }, 120_000);

  it('leaves nobody with more than at the start when Nothing is chosen next, but for an address that was opened', async () => {
    for (const from of starts()) for (const choice of CHOICES) {
      const first = (await steps(choice, from))?.at(-1);
      const then = first && (await steps({access: 'nothing', write: false}, first))?.at(-1);
      if (then) expect(wider({...then, address: from.address}, from), named(from, choice)).toEqual([]);
    }
  }, 120_000);

  it('leaves nobody with more than at the start on the way back to what was shown', async () => {
    let back = 0;
    for (const from of starts()) for (const choice of CHOICES) {
      const {access, write} = visitorAccess(from);
      if (access === 'nothingAtAddress' || access === 'accounts') continue;
      const first = (await steps(choice, from))?.at(-1);
      const then = first && (await steps({access, write}, first))?.at(-1);
      if (!then) continue;
      back += 1;
      expect(wider({...then, address: from.address}, from), named(from, choice)).toEqual([]);
    }
    expect(back).toBeGreaterThan(200);
  }, 120_000);

  it('leaves nobody with more once the library has an owner than without the choice', async () => {
    for (const from of starts()) for (const choice of CHOICES) {
      if (from.library.claimed) continue;
      const after = (await steps(choice, from))?.at(-1);
      if (!after) continue;
      const claimed = ({library, address}: VisitorSetting): VisitorSetting => ({address, library: {...library, claimed: true, guestAccess: library.guestAccess === 'write' ? 'read' : library.guestAccess}});
      const visitorsToo = after.library.guestAccess !== 'off' && from.library.guestAccess === 'off';
      expect(wider(claimed(after), claimed(from)).filter((key) => !(visitorsToo && key.startsWith('visitor, public,'))), named(from, choice)).toEqual([]);
      expect(opensWhenOwned(after.library), named(from, choice)).toBe(visitorPlan(choice, from)?.policy ? null : opensWhenOwned(from.library));
    }
  });
});

describe('what is shown and offered', () => {
  const at = (library: Partial<VisitorLibrary>, address: AddressGate = null): VisitorSetting => ({address, library: {guestAccess: 'read', defaultVisibility: 'members', claimed: true, ownerSubject: null, usualBefore: null, ...library}});

  it.each(['public', 'authenticated'] as const)('says that everybody with an account opens the pages (%s), and lets that be ended', (defaultVisibility) => {
    const from = at({guestAccess: 'off', defaultVisibility}, 'published');
    expect(visitorAccess(from)).toEqual({access: 'accounts', write: false});
    expect(visitorPlan({access: 'nothing', write: false}, from)).toEqual({policy: {guestAccess: 'off', defaultVisibility: 'members'}, opensAddress: false});
    expect(visitorPlan({access: 'nothing', write: false}, at({defaultVisibility}))?.policy).toEqual({guestAccess: 'off', defaultVisibility: 'members'});
    // Shared pages say nothing about people with an account, so it stays.
    expect(visitorPlan({access: 'shared', write: false}, from)?.policy).toEqual({guestAccess: 'read', defaultVisibility: defaultVisibility === 'public' ? 'members' : 'authenticated'});
  });

  it('opens nothing where the gate of the address isn\'t known', () => {
    expect(visitorChoices(at({}, 'unread'))).toEqual(['nothing']);
    expect(visitorPlan({access: 'every', write: false}, at({}, 'unread'))).toBeNull();
    expect(visitorPlan({access: 'every', write: false}, at({}, 'elsewhere'))).toEqual({policy: {guestAccess: 'read', defaultVisibility: 'public'}, opensAddress: false});
  });

  it('keeps comments on shared pages, but doesn\'t offer them', () => {
    expect(visitorAccess(at({guestAccess: 'write'}))).toEqual({access: 'shared', write: true});
    expect(visitorPlan({access: 'shared', write: true}, at({}))).toBeNull();
    expect(visitorPlan({access: 'shared', write: false}, at({guestAccess: 'write'}))?.policy).toEqual({guestAccess: 'read', defaultVisibility: 'members'});
  });

  it('offers no choice that an older server has no way back from', () => {
    expect(visitorChoices(at({defaultVisibility: 'restricted', usualBefore: undefined}))).toEqual(['nothing', 'shared']);
    expect(visitorChoices(at({usualBefore: undefined}))).toEqual(['nothing', 'shared', 'every']);
  });

  it('knows what an owner would open', () => {
    const none = (guestAccess: 'off' | 'read', defaultVisibility: EffectiveVisibility) => opensWhenOwned(at({claimed: false, guestAccess, defaultVisibility}).library);
    expect([none('read', 'public'), none('off', 'public'), none('off', 'authenticated'), none('read', 'members'), opensWhenOwned(at({defaultVisibility: 'public'}).library)])
      .toEqual(['visitors', 'accounts', 'accounts', null, null]);
  });
});

describe('making a choice', () => {
  let address: AddressGate = 'restricted';
  let follows = true;
  let writes: string[] = [];
  const by = {
    read: async (): Promise<VisitorSetting> => ({library: await info(), address}),
    save: async (policy: VisitorPolicy) => {writes.push('library'); return put(policy);},
    openAddress: async () => {
      writes.push('address');
      if (follows) address = 'published';
      return follows ? 'open' as const : 'closed' as const;
    },
  };
  let mine: string;
  const visitor = async () => (await f.app().request(`/api/pages/${mine}`)).status;
  beforeEach(async () => {
    [address, follows, writes] = ['restricted', true, []];
    mine = (await f.store.upsertPage({name: 'Mine', data: snapshot})).id;
    await f.store.updateInstanceConfig({guestAccess: 'off', defaultVisibility: 'members'});
  });

  it('opens the library, then its address, and closes the library again', async () => {
    expect(await chooseVisitorAccess({access: 'every', write: false}, await by.read(), by)).toBe('done');
    expect([writes, address, await visitor()]).toEqual([['library', 'address'], 'published', 200]);
    expect(await chooseVisitorAccess({access: 'every', write: false}, await by.read(), by)).toBe('done');
    expect(await chooseVisitorAccess({access: 'nothing', write: false}, await by.read(), by)).toBe('done');
    expect([writes, address, await visitor()]).toEqual([['library', 'address', 'library'], 'published', 401]);
  });

  it('writes nothing if something else holds by now', async () => {
    const seen = await by.read();
    await put({defaultVisibility: 'public'});
    expect(await chooseVisitorAccess({access: 'shared', write: false}, seen, by)).toBe('changed');
    const then = await by.read();
    address = 'members';
    expect(await chooseVisitorAccess({access: 'shared', write: false}, then, by)).toBe('changed');
    expect(writes).toEqual([]);
    expect(await info()).toMatchObject({guestAccess: 'off', defaultVisibility: 'public'});
  });

  it('closes the library also when its address can be read again by then', async () => {
    await put({guestAccess: 'read'});
    address = 'unread';
    const seen = await by.read();
    address = 'published';
    writes = [];
    expect(await chooseVisitorAccess({access: 'nothing', write: false}, seen, by)).toBe('done');
    expect([writes, (await info()).guestAccess]).toEqual([['library'], 'off']);
    // What the library itself allows still has to be what was shown.
    await put({guestAccess: 'write'});
    expect(await chooseVisitorAccess({access: 'nothing', write: false}, seen, by)).toBe('changed');
  });

  it('writes nothing for a choice that isn\'t offered there', async () => {
    address = 'unread';
    expect(await chooseVisitorAccess({access: 'every', write: false}, await by.read(), by)).toBe('notOffered');
    expect(writes).toEqual([]);
  });

  it('leaves the address closed if the library isn\'t as asked', async () => {
    const save = async () => ({...await put({guestAccess: 'read'}), defaultVisibility: 'public' as const});
    expect(await chooseVisitorAccess({access: 'shared', write: false}, await by.read(), {...by, save})).toBe('changed');
    await expect(chooseVisitorAccess({access: 'every', write: false}, await by.read(), {...by, save: () => Promise.reject(new Error('away'))})).rejects.toThrow('away');
    expect([writes, address]).toEqual([[], 'restricted']);
  });

  it('says that the address is still closed', async () => {
    follows = false;
    expect(await chooseVisitorAccess({access: 'every', write: false}, await by.read(), by)).toBe('addressClosed');
    expect(visitorAccess(await by.read())).toEqual({access: 'nothingAtAddress', write: false});
    expect(await chooseVisitorAccess({access: 'every', write: false}, await by.read(), {...by, openAddress: () => Promise.reject(new Error('away'))})).toBe('addressUnknown');
    expect(await chooseVisitorAccess({access: 'every', write: false}, await by.read(), {...by, openAddress: async () => 'unknown'})).toBe('addressUnknown');
    follows = true;
    expect(await chooseVisitorAccess({access: 'every', write: false}, await by.read(), by)).toBe('done');
    expect(address).toBe('published');
  });
});

describe('the server', () => {
  it('remembers a usual access that was stricter, for the way back', async () => {
    await put({guestAccess: 'read', defaultVisibility: 'restricted'});
    expect(await info()).toMatchObject({usualBefore: null});
    await put({defaultVisibility: 'public'});
    await put({guestAccess: 'write', defaultVisibility: 'public'});
    const now = await info();
    expect(now).toMatchObject({usualBefore: 'restricted'});
    await put(visitorPlan({access: 'shared', write: false}, {library: now, address: null})!.policy!);
    expect(await info()).toMatchObject({guestAccess: 'read', defaultVisibility: 'restricted', usualBefore: null});
  });

  it('forgets it when an app sets another usual access, and takes it from nobody', async () => {
    await put({defaultVisibility: 'public', usualBefore: 'restricted'});
    expect(await info()).toMatchObject({usualBefore: null});
    await put({defaultVisibility: 'restricted'});
    await put({defaultVisibility: 'public'});
    await put({defaultVisibility: 'members'});
    await put({defaultVisibility: 'public'});
    expect(await info()).toMatchObject({usualBefore: null});
  });

  it('doesn\'t tell visitors', async () => {
    await put({defaultVisibility: 'restricted'});
    await put({defaultVisibility: 'public'});
    expect(await info('guest')).not.toHaveProperty('usualBefore');
  });
});

describe('the smaller changes beside it', () => {
  const ALL: VisitorSetting[] = GUESTS.flatMap((guestAccess) => USUAL.flatMap((defaultVisibility) => [true, false].flatMap((claimed) => GATES.map((address) => (
    {library: {guestAccess, defaultVisibility, claimed, ownerSubject: claimed ? 'o' : null, usualBefore: null}, address})))));
  /** Makes a change to one setting, and says what then holds. */
  const after = async (now: VisitorSetting, make: (by: {read: () => Promise<VisitorSetting>; save: (policy: VisitorPolicy) => Promise<VisitorPolicy>}) => Promise<string>) => {
    let library = now.library;
    const is = await make({read: async () => now, save: async (policy) => {library = {...library, ...policy}; return policy;}});
    return {is, then: {library, address: now.address}};
  };

  it('ends that visitors write, and gives nobody more, whatever holds', async () => {
    for (const now of ALL) {
      const {is, then} = await after(now, (by) => endVisitorWrites(now, by));
      expect(is).toBe('done');
      expect(then.library).toEqual({...now.library, guestAccess: now.library.guestAccess === 'write' ? 'read' : now.library.guestAccess});
      expect(wider(then, now)).toEqual([]);
    }
  });

  it('changes the usual access only where visitors don’t open every page, and lets in nobody but members', async () => {
    for (const now of ALL) for (const usual of ['members', 'restricted'] as const) {
      const {is, then} = await after(now, (by) => chooseUsualAccess(usual, now, by));
      const every = !now.library.claimed || (now.library.defaultVisibility === 'public' && now.library.guestAccess !== 'off');
      expect(is).toBe(every ? 'notOffered' : 'done');
      expect(then.library).toEqual(every ? now.library : {...now.library, defaultVisibility: usual});
      const gained = wider(then, now).filter((one) => !(usual === 'members' && now.library.defaultVisibility === 'restricted' && one.startsWith('viewer, inherit')));
      expect(gained).toEqual([]);
    }
  });

  it('opens an address only while it is closed, and never the library', async () => {
    for (const now of ALL) {
      let opened = 0;
      const is = await openVisitorAddress(now, {read: async () => now, openAddress: async () => {opened++; return 'open';}});
      expect([is, opened]).toEqual(isAddressClosed(now.address) ? ['done', 1] : ['notOffered', 0]);
    }
  });

  it('does nothing once something else holds than what was shown', async () => {
    const seen: VisitorSetting = {library: {guestAccess: 'write', defaultVisibility: 'members', claimed: true, ownerSubject: 'o', usualBefore: null}, address: 'restricted'};
    const now: VisitorSetting = {...seen, library: {...seen.library, defaultVisibility: 'public'}};
    const never = () => {throw new Error('must not happen');};
    const by = {read: async () => now, save: never, openAddress: never};
    expect(await endVisitorWrites(seen, by)).toBe('changed');
    expect(await chooseUsualAccess('restricted', seen, by)).toBe('changed');
    expect(await openVisitorAddress(seen, by)).toBe('changed');
    expect(await openVisitorAddress(seen, {read: async () => seen, openAddress: async () => 'closed'})).toBe('addressClosed');
    expect(await openVisitorAddress(seen, {read: async () => seen, openAddress: () => Promise.reject(new Error('away'))})).toBe('addressUnknown');
  });
});
