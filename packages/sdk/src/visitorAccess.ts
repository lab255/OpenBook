/**
 * "People who aren't signed in can open": one setting for the whole library.
 *
 * It is kept in the two fields that every version knows, `guestAccess` and
 * `defaultVisibility`, so an older app or server goes on working with it. A web address has
 * a gate of its own in front, kept by the account. A choice may open that gate, after asking,
 * and never closes it.
 */

import type {EffectiveVisibility} from './authorize.js';
import type {SiteVisibility} from './forwarding/forwardingClient.js';
import type {InstanceConfig, InstanceInfo} from './provenance.js';

/** What people who aren't signed in can open. */
export type VisitorAccess =
  | 'nothing'
  /** Only the pages that are open to anyone with the link. */
  | 'shared'
  /** Every page without a stricter setting of its own. */
  | 'every';

export interface VisitorChoice {
  access: VisitorAccess;
  /** They can also comment, or change pages where the library has no owner. */
  write: boolean;
}

export interface VisitorShown {
  access: VisitorAccess
    /** The web address lets nobody through who isn't signed in. Elsewhere the library's own part counts. */
    | 'nothingAtAddress'
    /** They open nothing, but everybody with an account opens every page without a setting of its own. */
    | 'accounts';
  write: boolean;
}

/** The gate of the web address: `null` if there is no address, `unread` if this app keeps one
 *  and doesn't know its gate (yet), `elsewhere` if only another app can tell. */
export type AddressGate = SiteVisibility | null | 'unread' | 'elsewhere';

export type VisitorLibrary = Pick<InstanceInfo, 'guestAccess' | 'defaultVisibility' | 'claimed' | 'ownerSubject' | 'usualBefore'>;
export interface VisitorSetting {
  library: VisitorLibrary;
  address: AddressGate;
}

export type VisitorPolicy = Required<Pick<InstanceConfig, 'guestAccess' | 'defaultVisibility'>>;
export interface VisitorPlan {
  /** What to write to the library, or null to leave it. Always both, so that nothing that
   *  was changed in the meantime is combined with it. */
  policy: VisitorPolicy | null;
  /** Whether people who aren't signed in have to be let through at the web address, too. */
  opensAddress: boolean;
}

const owned = ({claimed, ownerSubject}: VisitorLibrary): boolean => claimed ?? ownerSubject !== null;
const usualOf = ({defaultVisibility}: VisitorLibrary): EffectiveVisibility => defaultVisibility ?? 'members';
/** Whether the gate is known to turn away everybody who isn't signed in. */
export const isAddressClosed = (address: AddressGate): boolean => address === 'restricted' || address === 'members' || address === 'authenticated';

/** What the library allows by itself, whatever its web address does. */
export function visitorsInLibrary(library: VisitorLibrary): VisitorShown & {access: VisitorAccess | 'accounts'} {
  const usual = usualOf(library);
  const open = usual === 'public';
  const write = library.guestAccess === 'write';
  if (library.guestAccess === 'off') return {access: (open || usual === 'authenticated') && owned(library) ? 'accounts' : 'nothing', write: false};
  // Without an owner no page has a setting that counts.
  return {access: open || !owned(library) ? 'every' : 'shared', write};
}

export function visitorAccess({library, address}: VisitorSetting): VisitorShown {
  const shown = visitorsInLibrary(library);
  return owned(library) && library.guestAccess !== 'off' && isAddressClosed(address) ? {...shown, access: 'nothingAtAddress'} : shown;
}

/** What can be chosen there. What is shown may be something else: that holds, and isn't offered. */
export function visitorChoices({library, address}: VisitorSetting): VisitorAccess[] {
  // Nothing may be opened behind a gate that nobody here can see.
  if (address === 'unread') return ['nothing'];
  // The server has to remember this usual access for the way back.
  const every = usualOf(library) !== 'restricted' || library.usualBefore !== undefined;
  return ['nothing', ...(owned(library) ? ['shared'] as const : []), ...(every ? ['every'] as const : [])];
}

/** The usual access of pages when visitors no longer open every page. With `nothing`, everybody
 *  with an account doesn't either: no other choice ends that. */
function usualAfter(library: VisitorLibrary, access: Exclude<VisitorAccess, 'every'>): EffectiveVisibility {
  const usual = usualOf(library);
  if (usual === 'public') return library.usualBefore ?? 'members';
  if (usual === 'authenticated' && access === 'nothing') return 'members';
  return owned(library) || usual === 'restricted' ? usual : 'members';
}

/** What a choice writes, or null if it can't be made there. The same choice again writes nothing. */
export function visitorPlan({access, write}: VisitorChoice, now: VisitorSetting): VisitorPlan | null {
  const {library, address} = now;
  const shown = visitorAccess(now);
  if (shown.access === access && shown.write === write) return {policy: null, opensAddress: false};
  if (!visitorChoices(now).includes(access)) return null;
  if (access === 'nothing') return write ? null : {policy: {guestAccess: 'off', defaultVisibility: usualAfter(library, access)}, opensAddress: false};
  // Comments on shared pages only are something that an older setting can have left.
  if (access === 'shared' && write) return null;
  return {
    policy: {guestAccess: write ? 'write' : 'read', defaultVisibility: access === 'every' && owned(library) ? 'public' : usualAfter(library, 'shared')},
    opensAddress: owned(library) && isAddressClosed(address),
  };
}

/** Who could open every page without a setting of its own as soon as a library has an owner,
 *  because of a setting that doesn't count until then. */
export function opensWhenOwned(library: VisitorLibrary): 'visitors' | 'accounts' | null {
  if (owned(library)) return null;
  const usual = usualOf(library);
  if (usual === 'public' && library.guestAccess !== 'off') return 'visitors';
  return usual === 'public' || usual === 'authenticated' ? 'accounts' : null;
}

const sameLibrary = (a: VisitorSetting, b: VisitorSetting): boolean =>
  a.library.guestAccess === b.library.guestAccess && usualOf(a.library) === usualOf(b.library)
  && owned(a.library) === owned(b.library) && (a.library.usualBefore ?? null) === (b.library.usualBefore ?? null);
const same = (a: VisitorSetting, b: VisitorSetting): boolean => a.address === b.address && sameLibrary(a, b);

export type VisitorOutcome =
  | 'done'
  /** Something else holds by now than what was shown. Nothing more was written; ask again. */
  | 'changed'
  /** It can't be made there. Nothing was written, and asking again doesn't help. */
  | 'notOffered'
  /** The library has the choice, but its web address didn't say that it follows. Read it again. */
  | 'addressClosed'
  /** The library has the choice, but nobody could tell whether its web address follows. */
  | 'addressUnknown';

/** What a web address does once it was asked to let people through who aren't signed in. */
export type AddressOpened = 'open' | 'closed' | 'unknown';

export interface VisitorChange {
  /** Both as they are at this moment, not as they were shown. */
  read(): Promise<VisitorSetting>;
  save(policy: VisitorPolicy): Promise<Pick<InstanceConfig, 'guestAccess' | 'defaultVisibility'>>;
}

const policyOf = (library: VisitorLibrary): VisitorPolicy => ({guestAccess: library.guestAccess, defaultVisibility: usualOf(library)});

/** Saves what a choice that was made while `seen` was shown comes to now. `make` says null if it can't be made. */
async function change(seen: VisitorSetting, {read, save}: VisitorChange, make: (now: VisitorSetting) => VisitorPlan | null, holds = same): Promise<{is: VisitorOutcome; plan?: VisitorPlan}> {
  const now = await read();
  if (!holds(now, seen)) return {is: 'changed'};
  const plan = make(now);
  if (!plan) return {is: 'notOffered'};
  if (plan.policy) {
    const saved = await save(plan.policy);
    if (saved.guestAccess !== plan.policy.guestAccess || saved.defaultVisibility !== plan.policy.defaultVisibility) return {is: 'changed'};
  }
  return {is: 'done', plan};
}

const opened = async (openAddress: () => Promise<AddressOpened>): Promise<VisitorOutcome> =>
  ({open: 'done', closed: 'addressClosed', unknown: 'addressUnknown'} as const)[await openAddress().catch(() => 'unknown' as const)];

/**
 * Makes a choice that somebody agreed to while `seen` was shown. The library comes first and
 * its address after it, so that in between nobody has more than before and after.
 * What `read` and `save` throw is passed on; the address is then as it was. An address that
 * can't be reached is `addressUnknown`, because the library has changed by then.
 */
export async function chooseVisitorAccess(choice: VisitorChoice, seen: VisitorSetting, by: VisitorChange & {
  /** Lets people through who aren't signed in, and says whether the address does so now. */
  openAddress(): Promise<AddressOpened>;
}): Promise<VisitorOutcome> {
  // Closing the library is the same whatever its address does.
  const {is, plan} = await change(seen, by, (now) => visitorPlan(choice, now), choice.access === 'nothing' ? sameLibrary : same);
  return plan?.opensAddress ? opened(by.openAddress) : is;
}

/** Ends that visitors may comment, or change pages where nobody owns the library. What they can
 *  open stays as it is, and so does a closed address. */
export const endVisitorWrites = async (seen: VisitorSetting, by: VisitorChange): Promise<VisitorOutcome> =>
  (await change(seen, by, ({library}) => ({policy: library.guestAccess === 'write' ? {...policyOf(library), guestAccess: 'read'} : null, opensAddress: false}))).is;

/** Lets people through at a closed web address who aren't signed in. The library stays as it is. */
export async function openVisitorAddress(seen: VisitorSetting, by: Pick<VisitorChange, 'read'> & {openAddress(): Promise<AddressOpened>}): Promise<VisitorOutcome> {
  const now = await by.read();
  if (!same(now, seen)) return 'changed';
  if (!isAddressClosed(now.address)) return 'notOffered';
  return opened(by.openAddress);
}

/** Who opens pages without a setting of their own, apart from visitors. While those open every
 *  page, there is nothing to choose. */
export const chooseUsualAccess = async (usual: 'members' | 'restricted', seen: VisitorSetting, by: VisitorChange): Promise<VisitorOutcome> =>
  (await change(seen, by, ({library}) => (!owned(library) || visitorsInLibrary(library).access === 'every' ? null
    : {policy: usualOf(library) === usual ? null : {...policyOf(library), defaultVisibility: usual}, opensAddress: false}))).is;
