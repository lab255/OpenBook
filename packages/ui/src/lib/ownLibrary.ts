import {getLocale} from '@/i18n';
import type {PlatformCapabilities} from '@/providers/PlatformCapabilitiesProvider';

/** Why nobody could be asked, or why a yes changed nothing. */
const FAULTS = ['not-again', 'busy', 'no-sign-in', 'changed', 'unreachable'] as const;
export type OwnFault = typeof FAULTS[number];
/** Why the library didn't get its new owner. `account-changed`: it did, but another account, or
 *  none, was in use by then, so the web address stayed off. */
export type OwnRefusal = 'no' | OwnFault | 'account-changed';

/** What to say then. */
export const OWN_TEXT = {
  'no': 'forwarding.own.no',
  'not-again': 'forwarding.own.notAgain',
  'busy': 'forwarding.own.busy',
  'no-sign-in': 'forwarding.own.noSignIn',
  'changed': 'forwarding.own.changed',
  'unreachable': 'forwarding.own.unreachable',
  'account-changed': 'forwarding.own.accountChanged',
} as const satisfies Record<OwnRefusal, string>;

/** Has the app ask whether the library of this computer should belong to this person. Null when
 *  it does, also if it did before. Only after a person pressed something for it. */
export async function askToOwn(ownLibrary: NonNullable<PlatformCapabilities['ownLibrary']>, identity: string): Promise<OwnRefusal | null> {
  try {
    return await ownLibrary(identity, getLocale()) === 'no' ? 'no' : null;
  } catch (fault) {
    return FAULTS.find((one) => one === fault) ?? 'unreachable';
  }
}
