/**
 * Ownership changes need a yes in the app. A server that the app started takes a new owner,
 * also the first one, only with this proof. The app makes it after the person said yes in a
 * dialog of the system, for one account and for the owner there is at that moment.
 */
import {createHash, createHmac, timingSafeEqual} from 'node:crypto';
import {HTTPException} from 'hono/http-exception';
import {OWNER_CHANGE_UNCONFIRMED} from '@book.dev/sdk';

/** How old a yes may be, and how far the two clocks may be apart. They are on one computer. */
const FRESH_S = 60;
const PROOF = /^v1\.([0-9]{10})\.[0-9a-f]{64}$/;
const LABEL = 'openbook-owner-change';

const digest = (subject: string): string => createHash('sha256').update(subject).digest('hex');

/** `secret` is the local owner's, which the app gives the server at each start. */
export function ownerChangeProof(secret: string, seconds: number, subject: string, owner: string | null): string {
  const key = createHmac('sha256', secret).update(LABEL).digest();
  const lines = [LABEL, 'v1', String(seconds), digest(subject), owner === null ? 'none' : digest(owner)];
  return `v1.${seconds}.${createHmac('sha256', key).update(lines.join('\n')).digest('hex')}`;
}

/** Whether the app has just got a yes for moving the library from `owner` to `subject`. */
export function confirmsOwnerChange(presented: string | undefined, secret: string, subject: string, owner: string | null, now = Date.now()): boolean {
  const seconds = Number(PROOF.exec(presented ?? '')?.[1]);
  if (!presented || !(Math.abs(now / 1000 - seconds) <= FRESH_S)) return false;
  const made = ownerChangeProof(secret, seconds, subject, owner);
  return presented.length === made.length && timingSafeEqual(Buffer.from(presented), Buffer.from(made));
}

const REFUSALS = {
  'owner-change-unconfirmed': [403, OWNER_CHANGE_UNCONFIRMED],
  'owner-change-alone': [400, 'a new owner must be sent by itself'],
} as const;

export class OwnerChangeRefused extends HTTPException {
  constructor(readonly code: keyof typeof REFUSALS) {
    const [status, message] = REFUSALS[code];
    super(status, {message});
  }
}
