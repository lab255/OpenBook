import type {Context} from 'hono';
import {FORWARDED_HEADER} from '@book.dev/sdk';
import type {AppEnv} from './appEnv';

/**
 * Whether a request comes from another computer: through the library's web address, or from one
 * that connects directly (deviceRequest.ts). Every rule that is stricter for one is as strict
 * for the other. The web address's own switches ask only about the address (webAddress.ts).
 */
export const fromElsewhere = (c: Context): boolean =>
  c.req.header(FORWARDED_HEADER) !== undefined || !!(c as Context<AppEnv>).get('device');
