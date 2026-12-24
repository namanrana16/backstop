import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildSample, CUSTOMERS, randomSample, type SampleKind } from '../lib/practice/payloads';
import { adapters, clean } from '../lib/sources';

const now = new Date('2026-12-23T10:00:00Z');
const seconds = now.getTime() / 1000;
const secret = 'whsec_dGVzdC1vbmx5LW5vdC1hLXJlYWwtc2VjcmV0';
const raw = Buffer.from('{"id":"evt_1","name":"Zoë"}');

const mac = (data: string | Buffer, encoding: 'hex' | 'base64') =>
  createHmac('sha256', Buffer.from(secret, 'utf8')).update(data).digest(encoding);
const stripeMac = (timestamp: number) => mac(Buffer.concat([Buffer.from(`${timestamp}.`), raw]), 'hex');

const senders = [
  { kind: 'stripe', header: 'stripe-signature', good: `t=${seconds},v1=${stripeMac(seconds)}` },
  { kind: 'shopify', header: 'x-shopify-hmac-sha256', good: mac(raw, 'base64') },
  { kind: 'github', header: 'x-hub-signature-256', good: `sha256=${mac(raw, 'hex')}` },
] as const;

describe.each(senders)('$kind signatures', ({ kind, header, good }) => {
  const verify = (value: string | null, body = raw, key: string | null = secret) =>
    adapters[kind].verify({ raw: body, headers: new Headers(value === null ? {} : { [header]: value }) }, key, now);

  it('accepts a signature made independently', () => expect(verify(good)).toBe(true));
  it('refuses a changed body', () => expect(verify(good, Buffer.from(`${raw} `))).toBe(false));
  it('refuses a wrong or absent secret', () => {
    expect(verify(good, raw, 'whsec_other')).toBe(false);
    expect(verify(good, raw, null)).toBe(false);
  });
  it('refuses a missing header', () => expect(verify(null)).toBe(false));
  it('refuses malformed headers without throwing', () => {
    for (const value of ['', 'x', 'sha256=', 't=,v1=', `t=abc,v1=${stripeMac(seconds)}`, `t=${seconds}`, ',,,===']) {
      expect(verify(value)).toBe(false);
    }
  });
  it('verifies what sign() makes', () => {
    const headers = new Headers(adapters[kind].sign(raw, secret, now, { id: 'a', type: 'b' }));
    expect(adapters[kind].verify({ raw, headers }, secret, now)).toBe(true);
  });
});

describe('Stripe', () => {
  const verify = (header: string) =>
    adapters.stripe.verify({ raw, headers: new Headers({ 'stripe-signature': header }) }, secret, now);

  it.each([-301, 301])('refuses a timestamp %i s from now', (offset) => {
    expect(verify(`t=${seconds + offset},v1=${stripeMac(seconds + offset)}`)).toBe(false);
  });
  it.each([-300, 300])('accepts a timestamp %i s from now', (offset) => {
    expect(verify(`t=${seconds + offset},v1=${stripeMac(seconds + offset)}`)).toBe(true);
  });
  it('accepts either of two v1 values and ignores v0', () => {
    const good = stripeMac(seconds);
    const bad = '0'.repeat(64);
    expect(verify(`t=${seconds},v1=${bad},v1=${good}`)).toBe(true);
    expect(verify(`t=${seconds},v1=${good},v1=${bad}`)).toBe(true);
    expect(verify(`t=${seconds},v0=${good}`)).toBe(false);
  });
});

it("matches GitHub's published example", () => {
  const headers = new Headers({
    'x-hub-signature-256': 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17',
  });
  const incoming = { raw: Buffer.from('Hello, World!'), headers };
  expect(adapters.github.verify(incoming, "It's a Secret to Everybody", now)).toBe(true);
});

it('lets Custom through without a signature', () => {
  expect(adapters.custom.verify({ raw, headers: new Headers() }, null, now)).toBe(true);
});

function describeSample(kind: SampleKind, options?: Parameters<typeof buildSample>[1]) {
  const sample = buildSample(kind, options);
  const headers = new Headers(
    adapters[sample.source].sign(Buffer.from(sample.body), secret, now, sample),
  );
  return { sample, description: adapters[sample.source].describe(JSON.parse(sample.body), headers) };
}

describe('describe on samples', () => {
  const customer = CUSTOMERS[0]!;
  const bought = { customerName: customer.name, customerEmail: customer.email, orderRef: '#1042' };
  const nobody = { customerName: null, customerEmail: null, orderRef: null };

  it.each([
    ['payment', 'payment_intent.succeeded', bought],
    ['checkout', 'checkout.session.completed', bought],
    ['order', 'orders/updated', bought],
    ['push', 'push', nobody],
    ['big_push', 'push', nobody],
  ] as const)('reads %s', (kind, type, who) => {
    const { sample, description } = describeSample(kind, { customer, orderNumber: 1042 });
    expect(sample.type).toBe(type);
    expect(description).toEqual({ id: sample.id, type, ...who });
  });

  it('reads every invented customer back from an order', () => {
    for (const person of CUSTOMERS) {
      expect(describeSample('order', { customer: person }).description.customerName).toBe(person.name);
    }
  });
});

describe('describe on hostile input', () => {
  const inputs = [
    undefined, null, [], 'x', 7, true, {},
    { id: 5, type: [], data: null },
    { type: 'payment_intent.succeeded', data: { object: null } },
    { type: 'checkout.session.completed', data: { object: { customer_details: null } } },
    { customer: null, email: 4, name: {} },
    { customer: { first_name: null, last_name: [] } },
  ];

  it.each(Object.values(adapters))('$kind never throws and finds nobody', (adapter) => {
    for (const body of inputs) {
      const headers = new Headers({ 'x-shopify-topic': 'orders/updated' });
      expect(adapter.describe(body, headers)).toMatchObject({ customerName: null, customerEmail: null, orderRef: null });
    }
  });

  it('strips NUL and lone surrogates from names', () => {
    const object = { shipping: { name: 'Mi\0ra \uD800Rao' }, receipt_email: '\0' };
    const read = adapters.stripe.describe({ type: 'payment_intent.succeeded', data: { object } }, new Headers());
    expect(read.customerName).toBe('Mira Rao');
    expect(read.customerEmail).toBeNull();
    const order = { customer: { first_name: 'A\0', last_name: '\uDC00' } };
    const headers = new Headers({ 'x-shopify-topic': 'orders/create' });
    expect(adapters.shopify.describe(order, headers).customerName).toBe('A');
  });

  it('cleans strings', () => {
    expect(clean('  ')).toBeNull();
    expect(clean(3)).toBeNull();
    expect(clean('ok 😀')).toBe('ok 😀');
    expect(clean('a'.repeat(400))).toHaveLength(300);
    expect(clean(`${'a'.repeat(299)}😀`)).toBe('a'.repeat(299));
  });

  it('keeps long ids apart', () => {
    const idOf = (key: string) => adapters.custom.describe({}, new Headers({ 'idempotency-key': key })).id;
    const prefix = 'k'.repeat(400);
    expect(idOf(`${prefix}1`)).not.toBe(idOf(`${prefix}2`));
    expect(idOf(`${prefix}1`)).toBe(idOf(`${prefix}1`));
  });
});

describe('payloads', () => {
  const size = (kind: SampleKind) => Buffer.byteLength(buildSample(kind).body);

  it('makes a big push of about 40 KB', () => {
    for (let i = 0; i < 20; i++) {
      expect(size('big_push')).toBeGreaterThanOrEqual(38 * 1024);
      expect(size('big_push')).toBeLessThanOrEqual(45 * 1024);
    }
    expect(JSON.parse(buildSample('big_push').body).commits).toHaveLength(40);
  });

  // Searching for an order would find two people. With a hundred at once, four digits collide nearly every time.
  it('two samples hardly ever share an order number', () => {
    const orders = Array.from({ length: 100 }, () => JSON.parse(buildSample('order').body).order_number as number);
    expect(new Set(orders).size).toBeGreaterThanOrEqual(98);
  });

  it('keeps the others small', () => {
    for (const kind of ['payment', 'checkout', 'order', 'push'] as const) expect(size(kind)).toBeLessThan(8 * 1024);
  });
  it('mixes kinds without a big push', () => {
    for (let i = 0; i < 300; i++) expect(Buffer.byteLength(randomSample().body)).toBeLessThan(8 * 1024);
  });
  it('has distinct customers under example.com', () => {
    expect(new Set(CUSTOMERS.map((c) => c.email)).size).toBe(CUSTOMERS.length);
    for (const { email } of CUSTOMERS) expect(email).toMatch(/^[a-z.]+@example\.com$/);
  });
});
