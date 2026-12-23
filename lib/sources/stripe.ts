import { clean, cleanId, field, hmac, noCustomer, safeEqual } from './signature';
import type { SourceAdapter } from './types';

const TOLERANCE_SECONDS = 300;

const signature = (secret: string, timestamp: string, raw: Buffer) =>
  hmac(secret, Buffer.concat([Buffer.from(`${timestamp}.`), raw]), 'hex');

function parseHeader(header: string) {
  let timestamp: string | null = null;
  const signatures: string[] = [];
  for (const entry of header.split(',')) {
    const [key, value = ''] = entry.trim().split('=');
    if (key === 't') timestamp = value;
    if (key === 'v1') signatures.push(value);
  }
  return { timestamp, signatures };
}

function customerOf(type: string, object: unknown) {
  if (type === 'payment_intent.succeeded') {
    return {
      customerName: clean(field(object, 'shipping', 'name')),
      customerEmail: clean(field(object, 'receipt_email')),
      orderRef: clean(field(object, 'metadata', 'order_id')),
    };
  }
  if (type === 'checkout.session.completed') {
    return {
      customerName: clean(field(object, 'customer_details', 'name')),
      customerEmail: clean(field(object, 'customer_details', 'email')),
      orderRef: clean(field(object, 'client_reference_id')),
    };
  }
  return noCustomer;
}

export const stripe: SourceAdapter = {
  kind: 'stripe',

  verify({ raw, headers }, secret, now) {
    const header = headers.get('stripe-signature');
    if (!secret || !header) return false;
    const { timestamp, signatures } = parseHeader(header);
    if (!timestamp || !/^\d+$/.test(timestamp)) return false;
    if (Math.abs(now.getTime() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false;
    const expected = signature(secret, timestamp, raw);
    return signatures.some((candidate) => safeEqual(candidate, expected));
  },

  describe(body) {
    const type = clean(field(body, 'type')) ?? 'unknown';
    return { id: cleanId(field(body, 'id')), type, ...customerOf(type, field(body, 'data', 'object')) };
  },

  sign(raw, secret, now): Record<string, string> {
    if (!secret) return {};
    const timestamp = String(Math.floor(now.getTime() / 1000));
    return { 'stripe-signature': `t=${timestamp},v1=${signature(secret, timestamp, raw)}` };
  },
};
