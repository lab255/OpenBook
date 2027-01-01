import type {OwnSite} from '@book.dev/sdk';
import {isAutomatic, isSameLibrary, isSite, notedIn, SITE_ICON, siteId} from '@/lib/ownSite';
import {isLibrary, isSafeServerUrl, LOCAL_LIBRARY, type Library} from './LibraryProvider';

/**
 * Each account has a library list of its own on this device, stored in its row of the
 * account index. Nothing of it is shared with another account, so a window only ever reads
 * and writes the list of its own account, whatever other windows do.
 *
 * What the account's server doesn't know yet isn't noted anywhere: it is the difference
 * between the list and what the server had when last heard.
 */
export interface LibraryRecord {
  /** The account's list as it is on this device. Missing until it was loaded here once. */
  libraries?: Library[];
  /** What the server's list had when last heard, and when that was. */
  heardLibraries?: Array<{id: string} & Partial<Library>>;
  heardAt?: string | null;
  /** What was sent, until the answer is here. */
  sendingLibraries?: SentList[];
  /** Which ones came on the server's list a short while ago, by id, and when. */
  newLibraries?: Record<string, number>;
  /** The person's own web addresses that came on the list by themselves, as far as this device
   *  has ever heard. They are noted in the list, too, where an earlier version can lose them. */
  ownAddresses?: string[];
}

/** Only the record of `from`, whatever else that holds. */
export const recordIn = ({libraries, heardLibraries, heardAt, sendingLibraries, newLibraries, ownAddresses}: LibraryRecord): LibraryRecord =>
  ({libraries, heardLibraries, heardAt, sendingLibraries, newLibraries, ownAddresses});

const isObject = (found: unknown): found is Record<string, unknown> => !!found && typeof found === 'object';
/** The libraries in `found`, if it is a list. Whatever else was stored there is left out. */
export const librariesIn = (found: unknown): Library[] | undefined => (Array.isArray(found) ? found.filter(isLibrary) : undefined);
/** The record in something that was stored, whatever shape that has. */
export function storedRecord(found: unknown): LibraryRecord {
  const {libraries, heardLibraries, heardAt, sendingLibraries, newLibraries, ownAddresses} = isObject(found) ? found : {};
  return {
    libraries: librariesIn(libraries),
    heardLibraries: Array.isArray(heardLibraries) ? heardLibraries.filter((lib) => isObject(lib) && typeof lib.id === 'string') : undefined,
    heardAt: typeof heardAt === 'string' || heardAt === null ? heardAt : undefined,
    sendingLibraries: Array.isArray(sendingLibraries)
      ? sendingLibraries.filter((sent) => isObject(sent) && typeof sent.at === 'number').map((sent) => ({...sent, libraries: librariesIn(sent.libraries) ?? []}))
      : undefined,
    newLibraries: isObject(newLibraries) ? Object.fromEntries(Object.entries(newLibraries).filter((entry): entry is [string, number] => typeof entry[1] === 'number')) : undefined,
    ownAddresses: Array.isArray(ownAddresses) ? ownAddresses.filter((one) => typeof one === 'string') : undefined,
  };
}

export interface SentList {
  key: string;
  at: number;
  libraries: Library[];
}

/** For this long a list on the server that is exactly one sent from here is taken for that one. */
const ANSWER_EXPECTED_MS = 60_000;
/** For about this long a library is new to the account: an earlier version that was open all
 *  the while may not know it yet. Each device counts from when it heard of it. */
const NEW_FOR_MS = 7 * 24 * 60 * 60_000;

const isLocal = (lib: Partial<Library>): boolean => lib.serverUrl === null;
const facts = (lib: Partial<Library>): string => JSON.stringify([lib.id, lib.name, lib.icon, lib.serverUrl, lib.ownName, lib.ownAddresses]);
const same = (a: Array<Partial<Library>>, b: Array<Partial<Library>>): boolean => a.length === b.length && a.every((lib, i) => facts(lib) === facts(b[i]));

/** The record with the person's own libraries that have a web address, each put on the list
 *  once: what was removed since stays away. So what is noted about them is put back wherever
 *  it was lost: with the entry that had it, or by an earlier version. */
export function withOwnSites(record: LibraryRecord, sites: OwnSite[]): LibraryRecord {
  const {libraries, heardLibraries = [], ownAddresses = []} = record;
  if (!libraries) return record;
  const noted = [...new Set([...ownAddresses, ...notedIn(heardLibraries), ...notedIn(libraries)])];
  const fresh = sites.filter((site) => !noted.includes(site.prefix));
  const all = [...noted, ...fresh.map((site) => site.prefix)];
  const local = libraries.find(isLocal);
  const isComplete = all.every((prefix) => local?.ownAddresses?.includes(prefix));
  if (isComplete && all.length === ownAddresses.length) return record;
  const marked = {...(local ?? LOCAL_LIBRARY), ownAddresses: all};
  const missing = fresh.filter((site) => isSafeServerUrl(`https://${site.host}`) && !libraries.some((lib) => isSite(lib, site)));
  return {...record, ownAddresses: all, libraries: isComplete ? libraries : [
    ...(local ? libraries.map((lib) => (lib === local ? marked : lib)) : [marked, ...libraries]),
    ...missing.map((site): Library => ({id: siteId(site), icon: SITE_ICON, name: site.host, serverUrl: `https://${site.host}`})),
  ]};
}

/** The list that is sent. */
export const forServer = ({libraries = []}: LibraryRecord): Library[] => libraries.filter((lib) => !lib.onlyHere);

/** What was done here that the server's list doesn't have yet. */
export function unsentIn(record: LibraryRecord): {added: Library[]; removed: string[]; edited: Library[]} {
  const {libraries, heardLibraries: heard = [], sendingLibraries: sending = []} = record;
  if (!libraries) return {added: [], removed: [], edited: []};
  const mine = forServer(record);
  const before = (lib: Library) => heard.find((other) => other.id === lib.id);
  // One that was sent without an answer may be there, too.
  const known = new Set([...heard, ...sending.flatMap((sent) => sent.libraries)].map((lib) => lib.id));
  return {
    added: mine.filter((lib) => !isLocal(lib) && !before(lib)),
    removed: [...known].filter((id) => !libraries.some((lib) => lib.id === id)),
    edited: mine.filter((lib) => {
      const old = before(lib);
      return old?.name !== undefined && facts(old) !== facts(lib);
    }),
  };
}

/** Whether the server's list, as last heard, has yet to get something. */
export function hasUnsent(record: LibraryRecord): boolean {
  const {added, removed, edited} = unsentIn(record);
  return added.length + edited.length > 0 || removed.some((id) => record.heardLibraries?.some((lib) => lib.id === id));
}

/** Whether the server has to be asked: it may also have one that was sent and then removed here. */
export const mayDiffer = (record: LibraryRecord): boolean => hasUnsent(record) || unsentIn(record).removed.length > 0;

/** Which libraries are new, now that the server has `listed`. On a first list, none is. One
 *  from the future, by a clock that was ahead, no longer counts. */
function newOnes({heardLibraries, newLibraries = {}}: LibraryRecord, listed: Library[], now: number): Record<string, number> | undefined {
  if (!heardLibraries) return undefined;
  const still = Object.entries(newLibraries).filter(([, since]) => since <= now && now - since < NEW_FOR_MS);
  const added = listed.filter((lib) => !isLocal(lib) && newLibraries[lib.id] === undefined && !heardLibraries.some((other) => other.id === lib.id));
  const all = [...still, ...added.map((lib): [string, number] => [lib.id, now])];
  return all.length > 0 ? Object.fromEntries(all) : undefined;
}

/** The record once the server's list is heard: that list, with what was done here on top.
 *  `incoming` is null when the server has no list at all, which removes nothing here. An
 *  earlier version sends its list as it last saw it: if it saved this one (`byEarlier`), a
 *  new library that is missing wasn't removed, and is sent again. */
export function hear(record: LibraryRecord, incoming: Library[] | null, at: string | null, now = Date.now(), byEarlier = false): LibraryRecord {
  const {libraries, heardLibraries = [], sendingLibraries = []} = record;
  const waiting = sendingLibraries.filter((sent) => now - sent.at < ANSWER_EXPECTED_MS);
  const newLibraries = newOnes(record, incoming ?? [], now);
  const heard = {heardLibraries: incoming ?? [], heardAt: at, sendingLibraries: waiting.length > 0 ? waiting : undefined, newLibraries, ownAddresses: record.ownAddresses};
  if (!incoming) return {...heard, libraries};
  if (!libraries) return {...heard, libraries: incoming};
  // Two saves crossed, and the older one came last. What it lacks nobody removed.
  if (waiting.some((sent) => same(sent.libraries, incoming)) && !same(heardLibraries, incoming)) return {...heard, libraries};
  const {added, removed, edited} = unsentIn(record);
  const listed = incoming.filter((lib) => !removed.includes(lib.id)).map((lib) => [...edited, ...added].find((mine) => mine.id === lib.id) ?? lib);
  // One that came by itself makes way for one that somebody made.
  const isOn = (list: Library[], lib: Library): boolean =>
    list.some((other) => other.id === lib.id || (isSameLibrary(other, lib) && (isAutomatic(lib) || !isAutomatic(other))));
  const next = [...listed];
  const missing = byEarlier ? libraries.filter((lib) => newLibraries?.[lib.id] !== undefined) : [];
  for (const lib of [...added, ...missing, ...libraries.filter((mine) => mine.onlyHere)]) {
    if (isOn(next, lib)) continue;
    // One that was put back keeps its place before those that follow it here.
    const followers = libraries.slice(libraries.indexOf(lib) + 1).map(({id}) => id);
    const before = next.findIndex((other) => followers.includes(other.id));
    next.splice(before < 0 ? next.length : before, 0, lib);
  }
  if (!next.some(isLocal)) next.unshift(...libraries.filter(isLocal).slice(0, 1));
  return {...heard, libraries: next.filter((lib) => !isAutomatic(lib) || !next.some((other) => other !== lib && isSameLibrary(other, lib)))};
}

/** An answer from before what is known already. Two windows can hear them in another order. */
export const isOlder = (at: string | null, record: LibraryRecord): boolean =>
  !!record.heardAt && (at === null || Date.parse(at) < Date.parse(record.heardAt));

/** The record once the server has answered that it has `sent`. */
export function answered(record: LibraryRecord, sent: SentList, at: string, now = Date.now()): LibraryRecord {
  const waiting = (record.sendingLibraries ?? []).filter((other) => other.key !== sent.key);
  const sendingLibraries = waiting.length > 0 ? waiting : undefined;
  return isOlder(at, record) ? {...record, sendingLibraries} : {...record, sendingLibraries, heardLibraries: sent.libraries, heardAt: at, newLibraries: newOnes(record, sent.libraries, now)};
}

/** Two records that turn out to be one person's: `record` with what `other` hasn't sent yet. */
export const joined = (record: LibraryRecord, other: LibraryRecord): LibraryRecord =>
  record.libraries ? {...record, ownAddresses: [...new Set([...record.ownAddresses ?? [], ...other.ownAddresses ?? []])], libraries: hear({...other, sendingLibraries: undefined}, record.libraries, null).libraries} : recordIn(other);

// ── The list while nobody is signed in ───────────────────────────────────────

/** `own` belongs to the device and goes to the account that signs in next. The lists of
 *  accounts that were signed out stay visible, but each goes back to its own account only. */
export interface DeviceLibraries {
  own: Library[];
  /** By the person behind the account, or {@link NOBODY_KNOWS}. */
  former: Record<string, FormerList>;
}

/** Of these nobody can tell whose they are. They stay here until an account turns out to have
 *  them, or somebody changes one, which makes it the device's own. */
const NOBODY_KNOWS = '';
export const ofUnknown = (device: DeviceLibraries, libraries: Library[]): DeviceLibraries =>
  (libraries.length === 0 ? device : {...device, former: {...device.former, [NOBODY_KNOWS]: {shown: [...(device.former[NOBODY_KNOWS]?.shown ?? []), ...libraries]}}});
/** The device's lists once an account has `libraries`. The same object if nothing changes. */
export function foundIn(device: DeviceLibraries, libraries: Library[]): DeviceLibraries {
  const {[NOBODY_KNOWS]: unknown, ...others} = device.former;
  if (!unknown) return device;
  const shown = unknown.shown.filter((lib) => !isLocal(lib) && !libraries.some((other) => other.serverUrl === lib.serverUrl));
  if (shown.length === 0) return {...device, former: others};
  return shown.length < unknown.shown.length ? {...device, former: {...others, [NOBODY_KNOWS]: {shown}}} : device;
}

export const NOTHING_HERE: DeviceLibraries = {own: [], former: {}};

/** The record is as the account left it. Whoever changes something here while signed out
 *  changes only what this device shows. */
export interface FormerList extends LibraryRecord {
  shown: Library[];
}

export const DEVICE_LIBRARIES_KEY = 'openbook.libraries.device';

let unstored: DeviceLibraries | null = null; // what couldn't be stored (private mode / quota)

/** Null until this version ran here once. */
export function readDevice(): DeviceLibraries | null {
  if (unstored) return unstored;
  try {
    const found = JSON.parse(localStorage.getItem(DEVICE_LIBRARIES_KEY) ?? 'null') as unknown;
    if (!isObject(found)) return null;
    const former = Object.entries(isObject(found.former) ? found.former : {}).map(([who, list]): [string, FormerList] =>
      [who, {...storedRecord(list), shown: librariesIn(isObject(list) ? list.shown : null) ?? []}]);
    return {own: librariesIn(found.own) ?? [], former: Object.fromEntries(former)};
  } catch {
    return null;
  }
}

/** Stores them, and says whether that worked. */
export function writeDevice(device: DeviceLibraries): boolean {
  try {
    localStorage.setItem(DEVICE_LIBRARIES_KEY, JSON.stringify(device));
    unstored = null;
  } catch {
    unstored = device;
  }
  return unstored === null;
}

/** What people see while nobody is signed in: each address once. */
export function onDevice({own, former}: DeviceLibraries): Library[] {
  const lists = Object.values(former).map(({shown}) => shown);
  const local = [...lists].reverse().concat([own]).flat().find(isLocal) ?? LOCAL_LIBRARY;
  const seen: Library[] = [local];
  for (const lib of [...lists.flat(), ...own]) if (!isLocal(lib) && !seen.some((other) => other.serverUrl === lib.serverUrl)) seen.push(lib);
  return seen;
}

/** Makes the list people see while nobody is signed in `now`. What is new is the device's. */
export function editOnDevice(device: DeviceLibraries, now: Library[]): DeviceLibraries {
  const seen = onDevice(device);
  /** `list` with what was done to the entries of the same address. */
  const edited = (list: Library[]): Library[] => list.flatMap((lib) => {
    const old = seen.find((other) => other.serverUrl === lib.serverUrl);
    if (!old) return [lib];
    const mine = now.find((other) => other.id === old.id);
    return !mine ? [] : facts(mine) === facts(old) ? [lib] : [{...mine, id: lib.id, ownAddresses: lib.ownAddresses}];
  });
  const former = Object.fromEntries(Object.entries(device.former).map(([who, list]) => [who, {...list, shown: edited(list.shown)}]));
  const own = edited(device.own.some(isLocal) ? device.own : [LOCAL_LIBRARY, ...device.own]);
  const unknown = former[NOBODY_KNOWS]?.shown ?? [];
  const chosen = unknown.filter((lib) => !isLocal(lib) && !device.former[NOBODY_KNOWS].shown.some((other) => facts(other) === facts(lib)));
  return foundIn({own: [...own, ...chosen, ...now.filter((lib) => !seen.some((other) => other.id === lib.id))], former}, chosen);
}

/** The list a new account starts with here, and what stays on the device. `fromDevice` says
 *  that nobody was signed in, so the device's own libraries go to this account. */
export function startAccount(device: DeviceLibraries, who: string, fromDevice: boolean): {record: LibraryRecord; device: DeviceLibraries} {
  const {[who]: left, ...others} = device.former;
  const former = recordIn(left ?? {});
  if (!fromDevice) return {record: former, device: {...device, former: others}};
  const known = former.libraries ?? device.own.filter(isLocal);
  const added = device.own.filter((lib) => !isLocal(lib) && !known.some((other) => other.serverUrl === lib.serverUrl));
  return {record: {...former, libraries: [...known, ...added]}, device: {own: device.own.filter(isLocal), former: others}};
}

// ── The first start of this version ──────────────────────────────────────────

/** What versions before this one noted in an account's row. */
export interface EarlierNotes {
  sentLibraryIds?: string[];
  unsentLibraries?: Library[];
}

/** What an account's row holds of its list. Earlier versions send what they find noted as
 *  unsent, and {@link sinceEarlier} sees by the notes that one did: write both together. */
export function inRow(record: LibraryRecord): LibraryRecord & EarlierNotes {
  const {added} = unsentIn(record);
  return {...recordIn(record), unsentLibraries: added.length > 0 ? added : undefined, sentLibraryIds: undefined};
}

/** The record of the account whose list `list` was. Unless noted, nobody can tell whether a
 *  library was added here or removed elsewhere: it stays, but only here until somebody
 *  changes it. The `open` one is sent, as earlier versions could lose it. */
export function fromEarlier(list: Library[], {sentLibraryIds, unsentLibraries = []}: EarlierNotes, open: string | null): LibraryRecord {
  const listed = list.filter((lib) => !unsentLibraries.some((mine) => mine.serverUrl === lib.serverUrl));
  if (sentLibraryIds) return {libraries: [...listed, ...unsentLibraries], heardLibraries: sentLibraryIds.map((id) => list.find((lib) => lib.id === id) ?? {id})};
  return {libraries: [...listed.map((lib): Library => (isLocal(lib) || lib.serverUrl === open ? lib : {...lib, onlyHere: true})), ...unsentLibraries]};
}

/** The record if an earlier version ran since this one did: that one takes away the notes of
 *  what it has sent, and adds what it hasn't. `list` is its list if this account is in use. */
export function sinceEarlier(record: LibraryRecord, {sentLibraryIds, unsentLibraries = []}: EarlierNotes, list: Library[]): LibraryRecord {
  const {libraries, heardLibraries = []} = record;
  if (!libraries) return unsentLibraries.length > 0 ? {...record, libraries: unsentLibraries} : record;
  const sent = unsentIn(record).added.filter((lib) => !unsentLibraries.some((other) => other.id === lib.id));
  const noted = [...unsentLibraries, ...(sentLibraryIds ? list.filter((lib) => !isLocal(lib) && !sentLibraryIds.includes(lib.id)) : [])];
  const added = noted.filter((lib) => !libraries.some((other) => other.id === lib.id || other.serverUrl === lib.serverUrl));
  return sent.length + added.length > 0 ? {...record, libraries: [...libraries, ...added], heardLibraries: [...heardLibraries, ...sent]} : record;
}

/** Runs `job` when no other window does so for the same `name`. A window that has waited long
 *  enough goes ahead, and so does a page without locks: {@link isOlder} and {@link hear} then
 *  put right what crossed. */
export async function oneAtATime<T>(name: string, job: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) return job();
  let running: Promise<T> | undefined;
  const giveUp = new AbortController();
  const timer = setTimeout(() => giveUp.abort(), 5_000);
  try {
    return await locks.request(name, {signal: giveUp.signal}, () => {
      clearTimeout(timer);
      running = job();
      return running;
    }) as T;
  } catch (error) {
    if (running) throw error;
    return job();
  } finally {
    clearTimeout(timer);
  }
}
