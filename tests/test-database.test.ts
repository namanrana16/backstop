import { X509Certificate } from 'node:crypto';
import { inspect } from 'node:util';
import { expect, test, vi } from 'vitest';
import { connectionOptions } from '@/lib/connection.mjs';
import { testDatabaseUrl } from './test-database';

test('remote TLS verifies the server even if the URL tries to supply its own SSL options', () => {
  const options = connectionOptions('postgres://db.example.com/test?sslmode=disable&ssl=false');
  expect(options.ssl).toMatchObject({ rejectUnauthorized: true });
  expect(options.connectionString).not.toContain('ssl');
  expect(connectionOptions('postgres://localhost/test?host=db.example.com').ssl).toMatchObject({ rejectUnauthorized: true });
});

test('a configured database CA supports escaped line breaks without disabling checks', () => {
  vi.stubEnv('DATABASE_CA_CERT', 'first\\nsecond');
  try {
    expect(connectionOptions('postgres://db.example.com/test').ssl).toEqual({ ca: 'first\nsecond', rejectUnauthorized: true });
    expect(connectionOptions('postgres://localhost/test').ssl).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});

test("Supabase's own authority is trusted for Supabase's addresses and no others, and its certificates are whole", () => {
  const ca = (url: string) => (connectionOptions(url).ssl as { ca?: string; rejectUnauthorized: boolean });
  for (const url of [DIRECT, SESSION_POOLER, TRANSACTION_POOLER]) {
    expect(ca(url).rejectUnauthorized).toBe(true);
    const roots = ca(url).ca!.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g)!.map((pem) => new X509Certificate(pem));
    expect(roots.map(({ ca, fingerprint256 }) => [ca, fingerprint256.slice(0, 11)])).toEqual([[true, '80:70:25:AD'], [true, '5F:9B:77:95']]);
    for (const root of roots) expect(root.verify(root.publicKey)).toBe(true);
  }
  for (const host of ['db.example.com', 'pooler.supabase.com.example.com', 'notsupabase.com']) expect(ca(`postgres://me:made-up@${host}/shop`).ca).toBeUndefined();
});

// Every address here is made up. The project names are not real ones.
const DIRECT = 'postgresql://postgres:made-up@db.liveliveliveliveliv.supabase.co:5432/postgres';
const SESSION_POOLER = 'postgresql://postgres.liveliveliveliveliv:made-up@aws-0-region-1.pooler.supabase.com:5432/postgres';
const TRANSACTION_POOLER = 'postgresql://postgres.liveliveliveliveliv:made-up@aws-0-region-1.pooler.supabase.com:6543/postgres';
const OTHER_PROJECT = 'postgresql://postgres.testtesttesttesttest:made-up@aws-0-region-1.pooler.supabase.com:5432/postgres';

const check = (test: string | undefined, live: { site?: string; worker?: string } = {}) =>
  testDatabaseUrl({ TEST_DATABASE_URL: test, DATABASE_URL: live.site, DATABASE_URL_DIRECT: live.worker });

test.each([
  ['the same address', SESSION_POOLER, SESSION_POOLER],
  ['the pooler, when the live address is the direct one', SESSION_POOLER, DIRECT],
  ['the direct address, when the live one is the pooler', DIRECT, SESSION_POOLER],
  ['the other pooler port', TRANSACTION_POOLER, SESSION_POOLER],
  ['another password, options and capitals', SESSION_POOLER.replace('made-up', 'x').replace('aws', 'AWS') + '?sslmode=require', DIRECT],
  ['a user name written with escapes', SESSION_POOLER.replace('postgres.live', 'postgres%2Elive'), DIRECT],
  ['a pooler on another port of the same server', 'postgres://me@db.example.com:6432/shop', 'postgres://you@db.example.com/shop'],
  ['a dot at the end of the host', DIRECT.replace('.co:', '.co.:'), SESSION_POOLER],
  ['a database name written with escapes', 'postgres://me@db.example.com/sh%6Fp', 'postgres://me@db.example.com/shop'],
  ['another name for this computer', 'postgres://me@127.0.0.1/shop', 'postgres://me@localhost:5432/shop'],
])('refuses the live database by %s', (_, url, live) => {
  expect(() => check(url, { worker: live })).toThrow(/live database/);
  expect(() => check(url, { site: live })).toThrow(/live database/);
});

test('allows another project on the same pooler, and another database on the same server', () => {
  expect(check(OTHER_PROJECT, { site: TRANSACTION_POOLER, worker: SESSION_POOLER })).toBe(OTHER_PROJECT);
  const local = 'postgres://me@localhost/shop_test';
  expect(check(local, { worker: 'postgres://me@localhost/shop' })).toBe(local);
  expect(check(local)).toBe(local);
});

test('refuses what it cannot check: no address, an unreadable one, a pooler with no project, or nothing to compare with', () => {
  expect(() => check(undefined)).toThrow(/not set/);
  expect(() => check(OTHER_PROJECT)).toThrow(/DATABASE_URL_DIRECT/);
  expect(() => check('postgres://me:pa#ss@db.example.com/shop', { worker: DIRECT })).toThrow(/can't be told apart/);
  const unnamed = 'postgresql://postgres:x@aws-0-region-1.pooler.supabase.com/postgres?options=reference%3Dliveliveliveliveliv';
  expect(() => check(unnamed, { worker: DIRECT })).toThrow(/can't be told apart/);
  expect(() => check('postgres://a%zz:x@db.example.com/shop', { worker: 'postgres://b@db.example.com/shop' })).toThrow(/live database/);
  expect(() => check(OTHER_PROJECT, { worker: 'postgres://me:pa#ss@db.example.com/shop' })).toThrow(/can't be told apart/);
});

// The driver lets the options overrule the rest of the address.
test.each(['host=db.liveliveliveliveliv.supabase.co', 'user=postgres.liveliveliveliveliv', 'database=postgres'])('refuses an address that hides where it leads: ?%s', (option) => {
  for (const url of [`postgres://me@localhost/shop_test?${option}`, `${OTHER_PROJECT}?${option}`]) {
    expect(() => check(url, { worker: DIRECT })).toThrow(/can't be told apart/);
    expect(() => check(url)).toThrow(/DATABASE_URL_DIRECT/);
  }
});

test('an address the driver cannot read is refused without showing it', () => {
  let error: unknown;
  try { connectionOptions('postgres://me:made-up#@db.example.com/shop'); } catch (thrown) { error = thrown; }
  expect(inspect(error)).toMatch(/can't be read/);
  expect(inspect(error)).not.toContain('made-up');
});

test('a refusal never shows the address, which holds a password', () => {
  for (const url of [SESSION_POOLER, 'postgres://me:made-up#@db.example.com/shop']) {
    let message = '';
    try { check(url, { worker: DIRECT }); } catch (error) { message = String(error); }
    expect(message).toMatch(/live database/);
    expect(message).not.toMatch(/made-up|supabase|example/);
  }
});
