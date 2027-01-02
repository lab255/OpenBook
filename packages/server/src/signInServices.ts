/**
 * The sign-in services a library trusts. The account service's entry comes with the app:
 * it says where that service publishes its keys, and only the app says so. Whatever a
 * library has stored for it is read as that entry. For a service whose sign-ins this
 * server signs itself (able), the key is the one the server keeps. The other services
 * are the owner's.
 */
import {HTTPException} from 'hono/http-exception';
import {canonicalLedgerJson as sorted, DEFAULT_ACCOUNT_URL, DEFAULT_INSTANCE_CONFIG, type InstanceConfig, type Jwk, type TrustedIssuerConfig} from '@book.dev/sdk';

const ACCOUNT_SERVICE = DEFAULT_INSTANCE_CONFIG.trustedIssuers.find(({issuer}) => issuer === DEFAULT_ACCOUNT_URL)!;
const ACCOUNT_HOST = new URL(DEFAULT_ACCOUNT_URL).hostname;

const hostOf = (address: string): string | null => {
  try {
    return new URL(address).hostname.replace(/\.$/, '');
  } catch {
    return null;
  }
};

/** Whether an issuer is the account service, however its address is written. Nobody else
 * signs people in at that host, so case, scheme, port, path and the like don't matter. */
export function isAccountService(issuer: unknown): boolean {
  if (typeof issuer !== 'string') return false;
  return issuer === DEFAULT_ACCOUNT_URL || hostOf(issuer) === ACCOUNT_HOST || hostOf(`https://${issuer}`) === ACCOUNT_HOST;
}

const isEntry = (entry: unknown): entry is TrustedIssuerConfig =>
  typeof (entry as TrustedIssuerConfig | null)?.issuer === 'string';

/** A library's policy from what it has stored, with the defaults filled in. */
export function policyFrom(stored: Partial<InstanceConfig>): InstanceConfig {
  const policy = {...DEFAULT_INSTANCE_CONFIG, ...stored};
  const entries = Array.isArray(policy.trustedIssuers) ? policy.trustedIssuers.filter(isEntry) : [ACCOUNT_SERVICE];
  const others = entries.filter(({issuer}) => !isAccountService(issuer));
  // A library can do without the account service. It is then simply not used.
  policy.trustedIssuers = others.length < entries.length ? [ACCOUNT_SERVICE, ...others] : others;
  if (isAccountService(policy.emailAuthority)) policy.emailAuthority = DEFAULT_ACCOUNT_URL;
  return policy;
}

/** Refuse a list of sign-in services that gives the account service other values than it
 * comes with. Naming it as it comes, in full or in part, is fine, and so is leaving it out. */
export function requireAccountServiceAsIs(next: unknown): asserts next is TrustedIssuerConfig[] {
  if (!Array.isArray(next) || !next.every(isEntry)) {
    throw new HTTPException(400, {message: 'trustedIssuers must be a list of sign-in services, each with its issuer'});
  }
  const named = next.filter(({issuer}) => isAccountService(issuer));
  const asIs = named.every((entry) => Object.entries(entry).every(([key, value]) => value === ACCOUNT_SERVICE[key as keyof TrustedIssuerConfig]));
  if (!asIs) {
    throw new HTTPException(400, {
      message: `trustedIssuers: the entry for ${DEFAULT_ACCOUNT_URL} comes with the app, so it can't have other values`,
    });
  }
}

/** An entry with the key this server keeps for it, in place of whatever the library has stored. */
export const withOwnKey = ({issuer}: TrustedIssuerConfig, key: Jwk): TrustedIssuerConfig => ({issuer, jwks: {keys: [key]}});

/** Refuse other values for a service whose key this server keeps. Naming it by its issuer,
 * with that key, or as it is already stored is fine, and so is leaving it out. */
export function requireOwnKeyAsIs(entry: TrustedIssuerConfig, key: Jwk, current: TrustedIssuerConfig[]): void {
  const {issuer, jwks, ...rest} = entry;
  const asIs = Object.keys(rest).length === 0 && (jwks === undefined || (jwks?.keys?.length === 1 && jwks.keys[0].x === key.x));
  if (asIs || current.some((one) => sorted(one) === sorted(entry))) return;
  throw new HTTPException(400, {
    message: `trustedIssuers: this server keeps the key for ${issuer} itself, so its entry can't have other values`,
  });
}

/** Refuse a list with other values for the service the owner signs in through, or without it:
 * whoever holds its keys is the owner. Both lists have the keys that the app and this server
 * keep. */
export function requireOwnersServiceAsIs(next: TrustedIssuerConfig[], current: TrustedIssuerConfig[], owner: string): void {
  // A subject is the issuer, "#" and the person there.
  const theirs = (list: TrustedIssuerConfig[]) => sorted(list.filter(({issuer}) => owner.startsWith(`${issuer}#`)));
  if (theirs(next) === theirs(current)) return;
  throw new HTTPException(400, {
    message: 'trustedIssuers: the owner signs in through a service that this would change or remove. Move the library to another account in the OpenBook app first',
  });
}
