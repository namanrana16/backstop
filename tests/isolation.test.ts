import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest';
import * as dismissAll from '@/app/api/w/[ws]/apps/[id]/dismiss-all/route';
import * as sendAllAgain from '@/app/api/w/[ws]/apps/[id]/send-all-again/route';
import * as sendTheseAgain from '@/app/api/w/[ws]/apps/[id]/send-these-again/route';
import * as tryNow from '@/app/api/w/[ws]/apps/[id]/try-now/route';
import * as dismiss from '@/app/api/w/[ws]/deliveries/[id]/dismiss/route';
import * as sendAgain from '@/app/api/w/[ws]/deliveries/[id]/send-again/route';
import * as events from '@/app/api/w/[ws]/events/route';
import * as event from '@/app/api/w/[ws]/events/[id]/route';
import * as attempts from '@/app/api/w/[ws]/events/[id]/attempts/route';
import * as eventBody from '@/app/api/w/[ws]/events/[id]/body/route';
import * as followUp from '@/app/api/w/[ws]/follow-up/route';
import * as now from '@/app/api/w/[ws]/now/route';
import * as practiceApp from '@/app/api/w/[ws]/practice/apps/[id]/route';
import * as practiceBurst from '@/app/api/w/[ws]/practice/burst/route';
import * as practiceOutage from '@/app/api/w/[ws]/practice/outage/route';
import * as practiceReset from '@/app/api/w/[ws]/practice/reset/route';
import * as practiceSend from '@/app/api/w/[ws]/practice/send/route';
import * as remember from '@/app/api/w/[ws]/remember/route';
import * as setup from '@/app/api/w/[ws]/setup/route';
import { PayloadPreview } from '@/app/w/[ws]/events/[id]/PayloadPreview';
import { POST as postToInbox } from '@/app/practice/inbox/[ws]/route';
import { database } from '@/lib/db';
import { finish } from '@/lib/engine/lane';
import { receive } from '@/lib/engine/receive';
import { newSecret, newToken } from '@/lib/workspaces';
import { claimOne, deliveryOf, drain, githubHeaders, reply, shopifyHeaders, startHold, stripeHeaders, withTrigger } from './engine-helpers';
import { createStore, type Store, useDatabase } from './helpers';
import { testDatabaseUrl } from './test-database';

// The workspace link is the only key there is. Every route under it is tried here with somebody else's link,
// and a new route fails the first test until it has a line in the table.

const pool = useDatabase();
vi.stubEnv('DATABASE_URL', testDatabaseUrl());
vi.stubEnv('PUBLIC_URL', 'http://backstop.test');
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await database().end();
  vi.unstubAllEnvs();
});

/** What a sender put in an event. It must reach nobody else, and never run. */
const THEIRS = '<script>theirs()</script>';

/** A store with something for every route to give away or change. */
async function busyStore(mark = THEIRS) {
  const store = await createStore(pool);
  const email = mark === THEIRS ? 'theirs@example.com' : 'mine@example.com';
  const raw = Buffer.from(JSON.stringify({ type: mark, email }));
  const { body } = await receive(pool, { token: store.sources.custom.token, raw, headers: new Headers({ 'content-type': 'text/html' }) });
  const event = body.id as string;
  await pool.query('update events set customer_email = $2, customer_name = $3 where id = $1', [event, email, mark]);
  await pool.query('insert into inbox_messages (workspace_id, text) values ($1, $2)', [store.workspaceId, mark]);
  await finish(pool, await claimOne(pool, store.orders), reply(422, { responseStart: Buffer.from(mark) }));
  await drain(pool, store.analytics, 200);
  await startHold(pool, store);
  const delivery = await deliveryOf(pool, event, store.orders);
  const { rows: apps } = await pool.query('select rejection_version::text as version, signing_secret as secret from apps where workspace_id = $1 order by created_at', [store.workspaceId]);
  return {
    ...store, event, raw, delivery: delivery.id as string, deliveryVersion: delivery.version as string,
    version: apps[0].version as string, appSecrets: apps.map(({ secret }) => secret as string),
  };
}
type Busy = Awaited<ReturnType<typeof busyStore>>;

type Method = 'GET' | 'POST' | 'PATCH';
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
interface Line {
  route: Partial<Record<Method, Handler>>;
  /** What a stranger hears who has the owner's ids but another link. 'same': what they heard before this store existed. */
  stranger: 404 | 409 | 'same' | object;
  id?: (of: Busy) => string;
  query?: (of: Busy) => string;
  body?: (of: Busy) => object;
}
const ofApp = (of: Busy) => of.orders;
const ofEvent = (of: Busy) => of.event;
const ofDelivery = (of: Busy) => of.delivery;
const version = (of: Busy) => ({ version: of.version });

/** Each request is one its owner could really make, with the owner's own ids in it. */
const LINES: Record<string, Line> = {
  'GET now': { route: now, stranger: 'same' },
  'GET setup': { route: setup, stranger: 'same' },
  'GET follow-up': { route: followUp, stranger: 'same' },
  'GET events': { route: events, stranger: { events: [], more: false, turnedDown: { count: 0 } }, query: (of) => `?app=${of.orders}&state=needs_you` },
  'GET events/[id]': { route: event, stranger: 404, id: ofEvent },
  'GET events/[id]/body': { route: eventBody, stranger: 404, id: ofEvent },
  'GET events/[id]/attempts': { route: attempts, stranger: [], id: ofEvent, query: (of) => `?delivery=${of.delivery}&before=2` },
  'POST deliveries/[id]/send-again': { route: sendAgain, stranger: { sent: 0 }, id: ofDelivery, body: (of) => ({ version: of.deliveryVersion, confirmDuplicate: true }) },
  'POST deliveries/[id]/dismiss': { route: dismiss, stranger: { dismissed: 0 }, id: ofDelivery, body: (of) => ({ version: of.deliveryVersion }) },
  'POST apps/[id]/send-all-again': { route: sendAllAgain, stranger: { sent: 0 }, id: ofApp, body: version },
  'POST apps/[id]/send-these-again': { route: sendTheseAgain, stranger: { sent: 0 }, id: ofApp, body: () => ({ asOf: '2999-01-01T00:00:00.000Z' }) },
  'POST apps/[id]/dismiss-all': { route: dismissAll, stranger: { dismissed: 0 }, id: ofApp, body: () => ({ asOf: '2999-01-01T00:00:00.000Z' }) },
  'POST apps/[id]/try-now': { route: tryNow, stranger: { sent: 0 }, id: ofApp },
  'PATCH practice/apps/[id]': { route: practiceApp, stranger: 404, id: ofApp, body: () => ({ mode: 'failing' }) },
  // Changes nothing but a cookie, so its cookie is looked at below.
  'POST remember': { route: remember, stranger: 409, body: ({ workspaceId }) => ({ id: workspaceId }) },
  // These work on whatever store the link opens. So a stranger's works, on the stranger's own.
  'POST practice/send': { route: practiceSend, stranger: {}, body: () => ({ kind: 'payment' }) },
  'POST practice/burst': { route: practiceBurst, stranger: {} },
  'POST practice/outage': { route: practiceOutage, stranger: {} },
  'POST practice/reset': { route: practiceReset, stranger: {} },
};
const lines = Object.entries(LINES);

async function call(name: string, link: string, of: Busy) {
  const [method, path] = name.split(' ') as [Method, string];
  const { route, id, query, body } = LINES[name]!;
  const url = `http://backstop.test/api/w/${encodeURIComponent(link)}/${path.replace('[id]', id?.(of) ?? '')}${query?.(of) ?? ''}`;
  const request = new Request(url, { method, body: method === 'GET' ? undefined : JSON.stringify(body?.(of) ?? {}) });
  const response = await route[method]!(request, { params: Promise.resolve({ ws: link, id: id?.(of) ?? '' }) });
  return { status: response.status, headers: response.headers, text: await response.text() };
}

/** Samples leave as requests to our own address. This keeps them, answers as it would, and doesn't take 10 seconds. */
function catchSamples(): string[] {
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    sent.push(url);
    return Response.json({ id: '00000000-0000-4000-8000-000000000000' });
  });
  const wait = setTimeout;
  vi.stubGlobal('setTimeout', (work: () => void, ms = 0) => wait(work, ms / 50));
  return sent;
}

/** Every row a store owns, as text. When it was last visited is not its own doing. */
async function rowsOf(store: Store): Promise<string> {
  const own = {
    workspaces: 'id = $1', sources: 'workspace_id = $1', apps: 'workspace_id = $1', events: 'workspace_id = $1', alerts: 'workspace_id = $1', inbox_messages: 'workspace_id = $1',
    deliveries: 'app_id in (select id from apps where workspace_id = $1)',
    attempts: 'delivery_id in (select d.id from deliveries d join apps a on a.id = d.app_id where a.workspace_id = $1)',
  };
  const tables = await Promise.all(Object.entries(own).map(async ([table, condition]) =>
    (await pool.query(`select coalesce(string_agg((to_jsonb(t) - 'last_seen_at')::text, '|' order by id), '') as rows from ${table} t where ${condition}`, [store.workspaceId])).rows[0].rows));
  return tables.join('\n');
}

const secretsOf = (of: Busy) => [
  THEIRS, 'theirs@example.com', of.token, of.workspaceId, of.event, of.delivery, of.orders, of.analytics, ...of.appSecrets,
  ...Object.values(of.sources).flatMap(({ id, token, secret }) => [id, token, secret ?? token]),
];
const givesAway = (text: string, of: Busy) => secretsOf(of).filter((secret) => text.includes(secret));

test('the table has every route there is', () => {
  const root = fileURLToPath(new URL('../app/api/w/[ws]', import.meta.url));
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => /(^|[\\/])route\.[a-z]+$/.test(file));
  const found = files.flatMap((file) => {
    const path = file.split(/[\\/]/).slice(0, -1).join('/');
    const source = readFileSync(join(root, file), 'utf8');
    return [...source.matchAll(/export (?:const|(?:async )?function) (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)].map(([, method]) => `${method} ${path}`);
  });
  expect(found.sort()).toEqual(Object.keys(LINES).sort());
});

describe("another store's link", () => {
  const withoutTime = (text: string) => ({ ...JSON.parse(text), at: null });

  test.each(lines)('%s', async (name, { stranger }) => {
    const mine = await busyStore('mine');
    const before = stranger === 'same' ? withoutTime((await call(name, mine.token, mine)).text) : null;
    const theirs = await busyStore();
    const rows = await rowsOf(theirs);
    const sent = catchSamples();

    const { status, text } = await call(name, mine.token, theirs);
    expect(status).toBe(typeof stranger === 'number' ? stranger : 200);
    if (stranger === 'same') expect(withoutTime(text)).toEqual(before);
    else if (Array.isArray(stranger)) expect(JSON.parse(text)).toEqual(stranger);
    else if (typeof stranger === 'object') expect(JSON.parse(text)).toMatchObject(stranger);
    expect(givesAway(text + sent.join(), theirs)).toEqual([]);
    expect(await rowsOf(theirs)).toBe(rows);

    // The same request with the right link does work. So it was the link that stopped it.
    const samples = sent.length;
    const own = await call(name, theirs.token, theirs);
    expect(own.status).toBe(200);
    expect(own.headers.get('cache-control')).toBe('no-store');
    if (name.startsWith('GET')) expect(givesAway(own.text, theirs)).not.toEqual([]);
    else if (name === 'POST remember') expect(givesAway(own.headers.get('set-cookie')!, theirs)).toEqual([theirs.token]);
    else expect(sent.length > samples || (await rowsOf(theirs)) !== rows).toBe(true);
    for (const url of sent.slice(samples)) expect(givesAway(url, theirs)).not.toEqual([]);
  });
});

test.each(lines)('%s with a link nobody has is 404', async (name) => {
  const theirs = await busyStore();
  const before = await rowsOf(theirs);
  // Nearly right is not right, and nothing in a link is a wildcard.
  for (const link of [newToken(), '', '%', '_'.repeat(40), theirs.token.slice(0, 39), `${theirs.token}0`, theirs.token.toUpperCase()]) {
    const { status, text, headers } = await call(name, link, theirs);
    expect(status, link).toBe(404);
    expect(headers.get('cache-control')).toBe('no-store');
    expect(JSON.parse(text)).toEqual({ error: "This workspace doesn't exist or was cleared." });
  }
  expect(await rowsOf(theirs)).toBe(before);
});

test.each(lines.filter(([name]) => name.includes(' practice/')))("%s refuses an operator's workspace", async (name) => {
  const real = await busyStore();
  await pool.query('update workspaces set practice = false where id = $1', [real.workspaceId]);
  const sent = catchSamples();
  const before = await rowsOf(real);
  expect((await call(name, real.token, real)).status).toBe(403);
  expect(await rowsOf(real)).toBe(before);
  expect(sent).toEqual([]);
});

describe('what a sender wrote', () => {
  // `nosniff` and "never in a frame" are on every address: browser-headers.test.ts.
  test.each(lines.filter(([name]) => name.startsWith('GET')))('%s never answers with a web page', async (name) => {
    const store = await busyStore();
    const { headers } = await call(name, store.token, store);
    expect(headers.get('content-type')).toMatch(name.endsWith('/body') ? /^text\/plain; charset=utf-8$/ : /^application\/json$/);
  });

  test('the full payload comes back as it was sent, as plain text, whatever type the sender gave it', async () => {
    const store = await busyStore();
    const { headers, text } = await call('GET events/[id]/body', store.token, store);
    expect(text).toBe(store.raw.toString());
    expect(headers.get('x-content-type-options')).toBe('nosniff');
  });
});

test('nor does the event page draw it as one', () => {
  const html = renderToStaticMarkup(createElement(PayloadPreview, { body: `{"name":"<img src=x onerror=theirs()>"}`, wrap: false }));
  expect(html).toContain('&lt;img');
  expect(html).not.toContain('<img');
});

describe('a NUL character, which Postgres takes nowhere', () => {
  test("in a practice inbox's address", async () => {
    const response = await postToInbox(new Request('http://backstop.test/practice/inbox/x', { method: 'POST', body: '{"text":"hello"}' }), { params: Promise.resolve({ ws: '\0' }) });
    expect(response.status).toBe(400);
  });

  test.each(['q', 'app', 'state', 'before'])('in the %s of a search', async (name) => {
    const store = await busyStore();
    const response = await events.GET(new Request(`http://backstop.test/api/w/${store.token}/events?${name}=%00`), { params: Promise.resolve({ ws: store.token }) });
    // The last three are ignored when they can't be read, as any other nonsense there is.
    expect(response.status).toBe(name === 'q' ? 400 : 200);
  });

  test('in the workspace link, an id or a version', async () => {
    const store = await busyStore();
    expect((await call('GET now', `${store.token}\0`, store)).status).toBe(404);
    expect((await call('GET events/[id]', store.token, { ...store, event: '\0' })).status).toBe(404);
    expect((await call('POST apps/[id]/send-all-again', store.token, { ...store, version: '\0' })).status).toBe(400);
    expect((await call('POST deliveries/[id]/send-again', store.token, { ...store, deliveryVersion: '\0' })).status).toBe(400);
  });
});

test('an error of ours says nothing about how we work', async () => {
  const store = await busyStore();
  vi.spyOn(console, 'error').mockImplementationOnce(() => {});
  const { status, text } = await withTrigger(pool, 'apps', 'update', `raise exception 'disk on fire'`,
    () => call('PATCH practice/apps/[id]', store.token, store));
  expect(status).toBe(500);
  expect(JSON.parse(text)).toEqual({ error: "Backstop couldn't do that. Try again in a moment." });
});

describe('links and secrets', () => {
  // Shopify and GitHub sign only the body, so body and signature together can be posted again as a new event.
  test("an event shows that it was signed, never the signature", async () => {
    const store = await createStore(pool);
    const raw = Buffer.from('{"id":"evt_1"}');
    for (const [kind, headers] of [
      ['shopify', shopifyHeaders(store.sources.shopify.secret!, raw, { 'x-shopify-topic': 'orders/paid' })],
      ['github', githubHeaders(store.sources.github.secret!, raw, { 'x-hub-signature': 'sha1=older', 'x-github-event': 'push' })],
      ['stripe', stripeHeaders(store.sources.stripe.secret!, raw)],
    ] as const) {
      const { body } = await receive(pool, { token: store.sources[kind].token, raw, headers });
      const of = { ...(await busyStore()), ...store, event: body.id as string };
      const { text } = await call('GET events/[id]', store.token, of);
      const shown = JSON.parse(text).headers as Record<string, string>;
      const signatures = [...headers].filter(([name]) => /signature|hmac/.test(name));
      expect(signatures.length).toBeGreaterThan(0);
      for (const [name, value] of signatures) {
        expect(text).not.toContain(value);
        expect(shown[name]).toMatch(/^Hidden/);
      }
      if (kind === 'shopify') expect(shown['x-shopify-topic']).toBe('orders/paid');
    }
  });

  test("a real workspace never gives out its senders' signing secrets, and a practice store does", async () => {
    const store = await busyStore();
    const setup = async () => JSON.parse((await call('GET setup', store.token, store)).text) as { sources: { kind: string; secret: string | null }[] };
    const secrets = (await setup()).sources.map(({ kind, secret }) => [kind, secret]);
    expect(Object.fromEntries(secrets)).toEqual(Object.fromEntries(Object.entries(store.sources).map(([kind, { secret }]) => [kind, secret])));

    await pool.query('update workspaces set practice = false where id = $1', [store.workspaceId]);
    const { text } = await call('GET setup', store.token, store);
    for (const secret of store.appSecrets) expect(text.includes(secret)).toBe(false);
    for (const { secret, token } of Object.values(store.sources)) {
      expect(text).toContain(token);
      if (secret) expect(text).not.toContain(secret);
    }
    expect((await setup()).sources.map(({ secret }) => secret)).toEqual([null, null, null, null]);
  });

  test('can not be guessed: 160 and 256 bits, and none of them from Math.random', async () => {
    const guessable = vi.spyOn(Math, 'random');
    const stores = [await createStore(pool), await createStore(pool)];
    const { rows: apps } = await pool.query('select signing_secret as secret from apps');
    const tokens = [...stores.flatMap(({ token, sources }) => [token, ...Object.values(sources).map((source) => source.token)]), ...Array.from({ length: 200 }, newToken)];
    const secrets = [...apps.map(({ secret }) => secret as string), ...stores.flatMap(({ sources }) => Object.values(sources).flatMap(({ secret }) => secret ?? [])), newSecret()];
    expect(guessable).not.toHaveBeenCalled();
    guessable.mockRestore();

    for (const token of tokens) expect(token).toMatch(/^[0-9a-f]{40}$/);
    expect(new Set(tokens).size).toBe(tokens.length);
    // Padding or a counter would leave some place with only a few digits.
    for (let place = 0; place < 40; place += 1) expect(new Set(tokens.map((token) => token[place])).size).toBeGreaterThan(8);

    expect(secrets).toHaveLength(2 * 5 + 1);
    for (const secret of secrets) expect(Buffer.from(secret.replace(/^whsec_/, ''), 'base64')).toHaveLength(32);
    expect(new Set(secrets).size).toBe(secrets.length);
  });
});
