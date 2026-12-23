import { clean, cleanId, field, hmac, noCustomer, safeEqual } from './signature';
import type { SourceAdapter } from './types';

function orderCustomer(body: unknown) {
  const names = ['first_name', 'last_name'].map((key) => clean(field(body, 'customer', key)));
  return {
    customerName: clean(names.filter(Boolean).join(' ')),
    customerEmail: clean(field(body, 'email')) ?? clean(field(body, 'customer', 'email')),
    orderRef: clean(field(body, 'name')),
  };
}

export const shopify: SourceAdapter = {
  kind: 'shopify',

  verify({ raw, headers }, secret) {
    const header = headers.get('x-shopify-hmac-sha256');
    if (!secret || !header) return false;
    return safeEqual(header, hmac(secret, raw, 'base64'));
  },

  describe(body, headers) {
    const type = clean(headers.get('x-shopify-topic')) ?? 'unknown';
    const customer = type.startsWith('orders/') ? orderCustomer(body) : noCustomer;
    return { id: cleanId(headers.get('x-shopify-webhook-id')), type, ...customer };
  },

  sign(raw, secret, _now, { id, type }) {
    return {
      'x-shopify-topic': type,
      'x-shopify-webhook-id': id,
      ...(secret ? { 'x-shopify-hmac-sha256': hmac(secret, raw, 'base64') } : {}),
    };
  },
};
