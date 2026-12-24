import { randomBytes } from 'node:crypto';
import { hmac } from './sources/signature';

/** Used when VISITOR_SALT isn't set. Limits then count per copy of the site, but still store no address. */
const madeUp = randomBytes(32).toString('hex');

/**
 * Who is asking, as a hash that can't be turned back into their address. Null when we don't know, as on
 * your own computer. Vercel sets x-forwarded-for itself, so on the live site it can't be made up.
 */
export function visitorOf(headers: Headers): string | null {
  const address = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return address ? hmac(process.env.VISITOR_SALT || madeUp, address, 'hex') : null;
}
