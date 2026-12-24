import { randomBytes } from 'node:crypto';
import { isIPv6 } from 'node:net';
import { hmac } from './sources/signature';

/** Used when VISITOR_SALT isn't set. Limits then count per copy of the site, but still store no address. */
const madeUp = randomBytes(32).toString('hex');

/**
 * Who is asking, as a hash that can't be turned back into their address. Null when we don't know, as on
 * your own computer. Vercel sets x-forwarded-for itself, so on the live site it can't be made up.
 */
export function visitorOf(headers: Headers): string | null {
  const address = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return address ? hmac(process.env.VISITOR_SALT || madeUp, connectionOf(address), 'hex') : null;
}

/** An IPv4 address, or the first half of an IPv6 one: whoever has one such address has the whole /64. */
function connectionOf(address: string): string {
  if (!isIPv6(address)) return address;
  // A URL writes every IPv6 address one way: lower case, no leading zeros, and 1.2.3.4 at the end as 102:304.
  const [left = '', right] = new URL(`http://[${address.replace(/%.*/, '')}]`).hostname.slice(1, -1).split('::');
  const [start, end] = [left, right ?? ''].map((part) => (part ? part.split(':') : [])) as [string[], string[]];
  const groups = [...start, ...Array<string>(8 - start.length - end.length).fill('0'), ...end];
  if (groups.slice(0, 6).join(':') !== '0:0:0:0:0:ffff') return `${groups.slice(0, 4).join(':')}::/64`;
  return groups.slice(6).flatMap((group) => [parseInt(group, 16) >> 8, parseInt(group, 16) & 255]).join('.');
}
