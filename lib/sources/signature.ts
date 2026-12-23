import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const MAX_LENGTH = 300;

export const hmac = (secret: string, data: Buffer | string, encoding: 'hex' | 'base64'): string =>
  createHmac('sha256', secret).update(data).digest(encoding);

const sha256 = (text: string) => createHash('sha256').update(text).digest();

/** Constant time for strings of any length: the digests are always 32 bytes. */
export const safeEqual = (a: string, b: string): boolean => timingSafeEqual(sha256(a), sha256(b));

/** Turns a value from outside into text Postgres accepts, or null. */
export function clean(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // With the u flag, \p{Surrogate} matches only halves that have lost their partner.
  const safe = value.replaceAll('\0', '').replace(/\p{Surrogate}/gu, '').trim();
  // The cap must not cut a surrogate pair in two.
  const capped = safe.slice(0, MAX_LENGTH).replace(/[\uD800-\uDBFF]$/, '').trim();
  return capped || null;
}

/** An id too long to keep is hashed, not cut: two events must never merge on a shared prefix. */
export function cleanId(value: unknown): string | null {
  if (typeof value === 'string' && value.length > MAX_LENGTH) return `sha256:${sha256(value).toString('hex')}`;
  return clean(value);
}

/** Reads a nested field from JSON of any shape. */
export function field(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

export const noCustomer = { customerName: null, customerEmail: null, orderRef: null };
