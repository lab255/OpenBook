import type {ConnectedAccount} from './AccountProvider';

/**
 * Which account the web address belongs to. The address is that account's, so the
 * connection behind it uses that account's key, whichever account is in use.
 */
const SHARER_KEY = 'openbook.forwarding.account';

/** The subject finds the account again when it has signed in anew under another id. */
type Sharer = Pick<ConnectedAccount, 'id' | 'subject'>;

export function writeSharer(account: Sharer): void {
  try {
    localStorage.setItem(SHARER_KEY, JSON.stringify({id: account.id, subject: account.subject}));
  } catch {
    /* it is then decided again next time */
  }
}

function readSharer(): Sharer | null {
  try {
    const value = JSON.parse(localStorage.getItem(SHARER_KEY) ?? 'null') as Partial<Sharer> | null;
    return typeof value?.id === 'string' ? {id: value.id, subject: value.subject ?? null} : null;
  } catch {
    return null;
  }
}

/** The account the address belongs to: `undefined` when that isn't recorded yet, `null`
 *  when that account is not signed in here. */
export function findSharer(accounts: ConnectedAccount[]): ConnectedAccount | null | undefined {
  const stored = readSharer();
  if (!stored) return undefined;
  return accounts.find((account) => account.id === stored.id)
    ?? accounts.find((account) => stored.subject !== null && account.subject === stored.subject)
    ?? null;
}
