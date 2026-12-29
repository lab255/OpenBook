import {API, type InstanceInfo} from '@book.dev/sdk';
import type {ConnectedAccount} from './AccountProvider';

/**
 * Which account the web address belongs to. The address is that account's, so the
 * connection behind it uses that account's key, whichever account is in use. Only a
 * person who turns the address on chooses that account, and only turning it off
 * forgets it.
 */
const SHARER_KEY = 'openbook.forwarding.account';

/** The subject finds the account again when it has signed in anew under another id. The
 *  name is for saying whom to sign in as once it is gone from this device. `print` stands
 *  for the key it was recorded with, only while the subject isn't known. `takes`: turning
 *  the address on hasn't given the library to this account yet. It is then the owner whose
 *  library it was at that time, or true before that one has been seen. */
interface Sharer {id: string; subject: string | null; name: string | null; print?: string; takes?: true | string}

/** The same for the same key, which can't be worked out from it. Null where there is no way. */
export async function printOf(key: string): Promise<string | null> {
  try {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
    return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

/** Records the account of a new choice, or none. `takes`: a person just made it. */
export function writeSharer(account: ConnectedAccount | null, takes?: true): void {
  store(account && {id: account.id, subject: account.subject, name: account.email ?? account.name, takes});
}

/** Adds to what is recorded. An entry without a subject takes that of whoever signs in to
 *  it next, so the record never does by itself. */
export function updateSharer(change: Partial<Sharer>): void {
  const stored = readSharer();
  if (stored) store({...stored, ...change});
}

function store(sharer: Sharer | null): void {
  try {
    if (sharer) localStorage.setItem(SHARER_KEY, JSON.stringify(sharer));
    else localStorage.removeItem(SHARER_KEY);
  } catch {
    /* it is then decided again next time */
  }
}

export function readSharer(): Sharer | null {
  try {
    const value = JSON.parse(localStorage.getItem(SHARER_KEY) ?? 'null') as Partial<Sharer> | null;
    return typeof value?.id === 'string' ? {...value, id: value.id, subject: value.subject ?? null, name: value.name ?? null} : null;
  } catch {
    return null;
  }
}

/** What to call the account the address belongs to when it isn't signed in here. */
export const sharerName = (): string | null => readSharer()?.name ?? null;

/** The subject the address was recorded with, or null when it wasn't known. */
export const sharerSubject = (): string | null => readSharer()?.subject ?? null;

/** The account the address belongs to: `undefined` when that isn't recorded yet, `null`
 *  when that account is not signed in here. */
export function findSharer(accounts: ConnectedAccount[]): ConnectedAccount | null | undefined {
  const stored = readSharer();
  if (!stored) return undefined;
  return accounts.find((account) => account.id === stored.id && (!stored.subject || !account.subject || account.subject === stored.subject))
    ?? accounts.find((account) => stored.subject !== null && account.subject === stored.subject)
    ?? null;
}

/** Who owns the library on this device, or null when nobody does. Throws when it doesn't
 *  say: that must never be taken for a library without an owner. Asked of the library on
 *  this device, because the window can show one from another server. */
export async function ownerHere(localFetch: typeof fetch): Promise<string | null> {
  const res = await localFetch(API.instance);
  if (!res.ok) throw new Error(`the library answered ${res.status}`);
  const info = await res.json() as Partial<InstanceInfo> | null;
  if (info?.ownerSubject) return info.ownerSubject;
  if (info?.ownerSubject !== null || info.claimed) throw new Error('the library did not say who owns it');
  return null;
}
