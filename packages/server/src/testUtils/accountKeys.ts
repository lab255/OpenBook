import {DEFAULT_ACCOUNT_URL, type Jwks} from '@book.dev/sdk';
import type {IdentityServiceOptions} from '../instanceConfig';

/** A test's own keys, published where the account service publishes its keys. */
export const accountKeys = (jwks: Jwks): Pick<IdentityServiceOptions, 'fetchImpl'> => ({
  fetchImpl: async (url) => (url === `${DEFAULT_ACCOUNT_URL}/api/identity/jwks` ? Response.json(jwks) : new Response(null, {status: 404})),
});
