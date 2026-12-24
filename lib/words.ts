import type { SourceKind } from './types';

// Names people use for things that arrive as codes.

export const SOURCE_NAMES: Record<SourceKind, string> = { stripe: 'Stripe', shopify: 'Shopify', github: 'GitHub', custom: 'Custom' };

// A Map, because a sender may call its type "constructor", which every plain object already has.
const TYPES = new Map(Object.entries({
  'payment_intent.succeeded': 'Payment',
  'checkout.session.completed': 'Checkout',
  'orders/create': 'New order',
  'orders/updated': 'Order update',
  'orders/paid': 'Order paid',
  push: 'Code push',
  deployment: 'Deployment',
}));

/** "Payment" for payment_intent.succeeded. Types we don't know keep their own name. */
export const typeName = (type: string) => TYPES.get(type) ?? type;

export function bytes(size: number): string {
  if (size < 1024) return `${size} bytes`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

export const milliseconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/** After the number of another order by the same customer. */
export const OTHER_ORDER = { needs_you: 'turned down', trying: 'still waiting', accepted: 'accepted late' } as const;
