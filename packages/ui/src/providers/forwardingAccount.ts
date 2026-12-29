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
 *  name is for saying whom to sign in as once it is gone from this device. */
interface Sharer {id: string; subject: string | null; name: string | null}

/** Records the account. `subject` is given for one that is recorded already: an entry
 *  without a subject takes that of whoever signs in to it next, so the record never does. */
export function writeSharer(account: ConnectedAccount | null, subject = account?.subject ?? null): void {
  try {
    if (!account) {
      localStorage.removeItem(SHARER_KEY);
      return;
    }
    localStorage.setItem(SHARER_KEY, JSON.stringify({id: account.id, subject, name: account.email ?? account.name}));
  } catch {
    /* it is then decided again next time */
  }
}

function readSharer(): Sharer | null {
  try {
    const value = JSON.parse(localStorage.getItem(SHARER_KEY) ?? 'null') as Partial<Sharer> | null;
    return typeof value?.id === 'string' ? {id: value.id, subject: value.subject ?? null, name: value.name ?? null} : null;
  } catch {
    return null;
  }
}

/** The account was removed from this device, so nothing should name it any more. */
export function forgetSharerName(): void {
  const stored = readSharer();
  if (!stored) return;
  try {
    localStorage.setItem(SHARER_KEY, JSON.stringify({...stored, name: null}));
  } catch {
    /* as above */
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
