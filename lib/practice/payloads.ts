// Made-up events shaped like the real ones. Nothing here is a real person, company or key.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { SourceKind } from '../types';

export type SampleKind = 'payment' | 'checkout' | 'order' | 'push' | 'big_push';

export interface Customer {
  name: string;
  email: string;
}

export interface Sample {
  source: SourceKind;
  id: string;
  type: string;
  body: string;
}

interface Options {
  customer?: Customer;
  orderNumber?: number;
}

const NAMES = [
  'Kavya Shah', 'Arjun Mehta', 'Mira Rao', 'Ishaan Verma', 'Ananya Iyer', 'Rohan Kulkarni',
  'Priyanka Venkataraghavan', 'Siddharth Chattopadhyay', 'Meenakshi Sundaresan', 'Farhan Qureshi',
  'Harpreet Kaur Sandhu', 'Devika Nambiar', 'Zoë Lindqvist', 'José Álvarez Ibáñez',
  'Chloé Lefèvre-Beaumont', 'Björn Åkesson', 'Małgorzata Wiśniewska', 'Nguyễn Thị Minh Khai',
  'Søren Kjærgaard', 'Amara Okonkwo', 'Kenji Watanabe', 'Lucía Fernández de la Torre',
  'Maximiliane Schönberger-Hohenfeld', 'Omar Haddad',
];

// These letters don't come apart into a plain letter and an accent.
const PLAIN: Record<string, string> = { ł: 'l', ø: 'o', æ: 'ae' };

const emailFor = (name: string) => {
  const plain = name.toLowerCase().replace(/[łøæ]/g, (letter) => PLAIN[letter]!).normalize('NFD');
  return `${plain.replace(/[^a-z ]/g, '').trim().replace(/ +/g, '.')}@example.com`;
};

export const CUSTOMERS: Customer[] = NAMES.map((name) => ({ name, email: emailFor(name) }));

const PRODUCTS = [
  { title: 'Cotton tote bag', price: 49900 },
  { title: 'Ceramic mug', price: 34900 },
  { title: 'Linen notebook', price: 27500 },
  { title: 'Brass desk lamp', price: 189900 },
  { title: 'Block-print cushion cover', price: 64900 },
  { title: 'Filter coffee set', price: 119900 },
];

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

const pick = <T>(list: T[]): T => list[randomInt(list.length)]!;
const token = (length: number) => Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
const sha = () => randomBytes(20).toString('hex');
const numericId = () => randomInt(1_000_000_000_000, 9_000_000_000_000);
const rupees = (paise: number) => (paise / 100).toFixed(2);
const unixNow = () => Math.floor(Date.now() / 1000);

/** Depends only on the order number, so the payment and the order for one purchase agree. */
function cart(orderNumber: number) {
  const items = Array.from({ length: 1 + (orderNumber % 3) }, (_, i) => ({
    ...PRODUCTS[(orderNumber + i * 2) % PRODUCTS.length]!,
    quantity: 1 + ((orderNumber + i) % 2),
  }));
  return { items, total: items.reduce((sum, item) => sum + item.price * item.quantity, 0) };
}

function stripeEvent(type: string, object: object): Sample {
  const id = `evt_${token(24)}`;
  const event = {
    id,
    object: 'event',
    api_version: '2026-11-18',
    created: unixNow(),
    data: { object },
    livemode: false,
    pending_webhooks: 1,
    request: { id: `req_${token(14)}`, idempotency_key: randomUUID() },
    type,
  };
  return { source: 'stripe', id, type, body: JSON.stringify(event) };
}

function payment(customer: Customer, orderNumber: number): Sample {
  const { total } = cart(orderNumber);
  return stripeEvent('payment_intent.succeeded', {
    id: `pi_${token(24)}`,
    object: 'payment_intent',
    amount: total,
    amount_received: total,
    currency: 'inr',
    created: unixNow(),
    livemode: false,
    metadata: { order_id: `#${orderNumber}` },
    payment_method_types: ['card'],
    receipt_email: customer.email,
    shipping: { name: customer.name, address: address() },
    status: 'succeeded',
  });
}

function checkout(customer: Customer, orderNumber: number): Sample {
  const { total } = cart(orderNumber);
  return stripeEvent('checkout.session.completed', {
    id: `cs_test_${token(40)}`,
    object: 'checkout.session',
    amount_subtotal: total,
    amount_total: total,
    client_reference_id: `#${orderNumber}`,
    created: unixNow(),
    currency: 'inr',
    customer_details: { email: customer.email, name: customer.name, address: address() },
    livemode: false,
    metadata: {},
    mode: 'payment',
    payment_intent: `pi_${token(24)}`,
    payment_status: 'paid',
    status: 'complete',
  });
}

function address() {
  return {
    line1: `${1 + randomInt(200)} Example Lane`,
    line2: null,
    city: 'Pune',
    state: 'MH',
    postal_code: '411000',
    country: 'IN',
  };
}

function order(customer: Customer, orderNumber: number): Sample {
  const { items, total } = cart(orderNumber);
  const [first = '', ...rest] = customer.name.split(' ');
  const id = numericId();
  const person = { first_name: first, last_name: rest.join(' ') };
  const home = address();
  const body = {
    id,
    admin_graphql_api_id: `gid://shopify/Order/${id}`,
    name: `#${orderNumber}`,
    order_number: orderNumber,
    email: customer.email,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    currency: 'INR',
    total_price: rupees(total),
    subtotal_price: rupees(total),
    financial_status: 'paid',
    fulfillment_status: null,
    test: true,
    customer: { id: numericId(), email: customer.email, ...person },
    line_items: items.map((item) => {
      const itemId = numericId();
      return {
        id: itemId,
        admin_graphql_api_id: `gid://shopify/LineItem/${itemId}`,
        title: item.title,
        quantity: item.quantity,
        price: rupees(item.price),
      };
    }),
    shipping_address: {
      ...person,
      name: customer.name,
      address1: home.line1,
      city: home.city,
      province: 'Maharashtra',
      zip: home.postal_code,
      country: 'India',
      country_code: 'IN',
    },
  };
  return { source: 'shopify', id: randomUUID(), type: 'orders/updated', body: JSON.stringify(body) };
}

const SUBJECTS = [
  'Fix rounding on the cart total', 'Show delivery estimate on the product page',
  'Retry the address lookup once', 'Tidy the order confirmation email',
  'Add a test for empty carts', 'Cache the category list', 'Rename the shipping helpers',
];

const DETAILS =
  'The old code did this in two places and the two had drifted apart.\n' +
  'It now lives in one helper with a test for each of the odd cases we have seen.\n' +
  'Nothing changes for customers. Checked by hand on a phone and on a laptop,\n' +
  'and with an empty cart, a single item and a very long product name.\n' +
  'The next step is to do the same for the returns page, in a separate change.';

function commit(index: number, detailed: boolean) {
  const id = sha();
  const author = pick(CUSTOMERS);
  const person = { name: author.name, email: author.email, username: `dev-${author.email.split('@')[0]}` };
  const subject = SUBJECTS[index % SUBJECTS.length]!;
  return {
    id,
    tree_id: sha(),
    distinct: true,
    message: detailed ? `${subject}\n\n${DETAILS}` : subject,
    timestamp: new Date().toISOString(),
    url: `https://git.example.com/practice-store/storefront/commit/${id}`,
    author: person,
    committer: person,
    added: [],
    removed: [],
    modified: [`src/shop/part-${index + 1}.ts`, `tests/shop/part-${index + 1}.test.ts`],
  };
}

function push(commitCount: number, detailed: boolean): Sample {
  const commits = Array.from({ length: commitCount }, (_, i) => commit(i, detailed));
  const head = commits.at(-1)!;
  const before = sha();
  const body = {
    ref: 'refs/heads/main',
    before,
    after: head.id,
    base_ref: null,
    created: false,
    deleted: false,
    forced: false,
    compare: `https://git.example.com/practice-store/storefront/compare/${before.slice(0, 12)}...${head.id.slice(0, 12)}`,
    commits,
    head_commit: head,
    pusher: { name: head.author.username, email: head.author.email },
    repository: { id: numericId(), name: 'storefront', full_name: 'practice-store/storefront', private: true },
    sender: { login: head.author.username, id: numericId(), type: 'User' },
  };
  return { source: 'github', id: randomUUID(), type: 'push', body: JSON.stringify(body) };
}

export function buildSample(kind: SampleKind, options: Options = {}): Sample {
  const customer = options.customer ?? pick(CUSTOMERS);
  // Six digits, so that a hundred at once are a hundred orders.
  const orderNumber = options.orderNumber ?? randomInt(100_000, 1_000_000);
  switch (kind) {
    case 'payment':
      return payment(customer, orderNumber);
    case 'checkout':
      return checkout(customer, orderNumber);
    case 'order':
      return order(customer, orderNumber);
    case 'push':
      return push(1 + randomInt(3), false);
    case 'big_push':
      return push(40, true);
  }
}

// Repeats set how often each kind turns up.
const MIX: SampleKind[] = [
  ...Array<SampleKind>(7).fill('payment'),
  ...Array<SampleKind>(7).fill('order'),
  ...Array<SampleKind>(5).fill('checkout'),
  'push',
];

export const randomSample = (): Sample => buildSample(pick(MIX));
