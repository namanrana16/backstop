import { afterAll, describe, expect, test, vi } from 'vitest';
import { POST } from '@/app/practice/app/[id]/route';
import { database } from '@/lib/db';
import { sign } from '@/lib/engine/send';
import { checkSignature } from '@/lib/practice/signature';
import { newSecret } from '@/lib/workspaces';
import { createStore, useDatabase } from './helpers';
import { testDatabaseUrl } from './test-database';

const pool = useDatabase();
const url = testDatabaseUrl();
vi.stubEnv('DATABASE_URL', url);
afterAll(async () => {
  await database().end();
  vi.unstubAllEnvs();
});

const secret = newSecret();
const body = Buffer.from('{"total":"49.00"}');
const NOW = new Date('2026-12-24T09:00:00Z');
const unix = (date: Date, change = 0) => Math.floor(date.getTime() / 1000) + change;

const signed = (timestamp: number, key = secret, raw = body, id = 'evt_1') => new Headers({
  'webhook-id': id, 'webhook-timestamp': String(timestamp), 'webhook-signature': `v1,${sign(key, id, timestamp, raw)}`,
});
const check = (headers: Headers, raw = body) => checkSignature(secret, headers, raw, NOW);
const withHeader = (name: string, value: string | null) => {
  const headers = signed(unix(NOW));
  if (value === null) headers.delete(name);
  else headers.set(name, value);
  return headers;
};

describe('checking a signature', () => {
  test('a good one passes, also up to 5 minutes away in either direction', () => {
    for (const change of [0, -299, 299]) expect(check(signed(unix(NOW, change)))).toBeNull();
  });

  test('one good signature among several is enough, as while a secret is being replaced', () => {
    const good = signed(unix(NOW)).get('webhook-signature')!;
    const old = `v1,${sign(newSecret(), 'evt_1', unix(NOW), body)}`;
    expect(check(withHeader('webhook-signature', `${old} ${good}`))).toBeNull();
  });

  test.each([
    ['another secret', () => signed(unix(NOW), newSecret())],
    ['a cut-off signature', () => withHeader('webhook-signature', signed(unix(NOW)).get('webhook-signature')!.slice(0, 20))],
    ['a longer one', () => withHeader('webhook-signature', `${signed(unix(NOW)).get('webhook-signature')}AAAA`)],
    ['an empty one', () => withHeader('webhook-signature', 'v1,')],
    ['another version', () => withHeader('webhook-signature', signed(unix(NOW)).get('webhook-signature')!.replace('v1,', 'v2,'))],
    ['no signature', () => withHeader('webhook-signature', null)],
    ['another event id', () => withHeader('webhook-id', 'evt_2')],
    ['no event id, though signed', () => signed(unix(NOW), secret, body, '')],
  ])('refuses %s', (_, headers) => {
    expect(check(headers())).toBe('Bad signature.');
  });

  // Anyone can sign with an empty key. This is what `process.env.SECRET ?? ''` leads to.
  test.each(['', 'whsec_', 'whsec_!!!!', 'whsec_c2hvcnQ='])('refuses everything while the secret is %j', (broken) => {
    expect(checkSignature(broken, signed(unix(NOW), broken), body, NOW)).toBe('The signing secret is missing or too short.');
  });

  test('refuses a body that was changed', () => {
    expect(check(signed(unix(NOW)), Buffer.from('{"total":"0.01"}'))).toBe('Bad signature.');
  });

  test.each([-301, 301, -86_400])('refuses a request signed %i seconds away, though its signature is right', (change) => {
    expect(check(signed(unix(NOW, change)))).toMatch(/5 minutes/);
  });

  test.each(['', 'soon', '1e9', '-5', ' ', '17665.5', null])('refuses a timestamp that is not one: %j', (value) => {
    expect(check(withHeader('webhook-timestamp', value))).toMatch(/5 minutes/);
  });
});

test('the practice app answers 200 to our own request and 401 to an old one replayed', async () => {
  const store = await createStore(pool);
  const { rows } = await pool.query('select signing_secret from apps where id = $1', [store.orders]);
  const ask = (timestamp: number) => POST(new Request('http://backstop.test/', { method: 'POST', body, headers: signed(timestamp, rows[0].signing_secret) }), {
    params: Promise.resolve({ id: store.orders }),
  });
  expect((await ask(unix(new Date()))).status).toBe(200);
  expect((await ask(unix(new Date(), -600))).status).toBe(401);
});
