import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { POST as rememberRoute } from '@/app/api/w/[ws]/remember/route';
import { POST as forgetRoute } from '@/app/api/forget/route';
import Home from '@/app/page';
import { database } from '@/lib/db';
import { cookieOf, offers, readOpened, wayTo } from '@/lib/opened';
import { newToken } from '@/lib/workspaces';
import { operator } from '@/scripts/operator';
import { createStore, elapse, type Store, useDatabase } from './helpers';
import { testDatabaseUrl } from './test-database';

const browser = vi.hoisted(() => ({ cookie: '', dest: 'document' as string | null }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'backstop_opened' && browser.cookie ? { name, value: browser.cookie } : undefined) }),
  headers: async () => new Headers(browser.dest ? { 'sec-fetch-dest': browser.dest } : {}),
}));

const pool = useDatabase();
beforeAll(() => {
  vi.stubEnv('DATABASE_URL', testDatabaseUrl());
  vi.stubEnv('PUBLIC_URL', '');
});
afterAll(async () => {
  await database().end();
  vi.unstubAllEnvs();
});
const operate = (...args: string[]) => operator(pool, args);

interface Device { cookie: string }
const device = (): Device => ({ cookie: '' });

/** Opens a workspace's page on a device, which keeps the cookie as a browser would. */
async function open(on: Device, token: string, id?: string, headers: Record<string, string> = {}) {
  const request = new Request(`https://backstop.test/api/w/${token}/remember`, {
    method: 'POST', body: JSON.stringify({ id }), headers: { cookie: `other=1; backstop_opened=${on.cookie}`, ...headers },
  });
  const response = await rememberRoute(request, { params: Promise.resolve({ ws: token }) });
  const set = response.headers.get('set-cookie');
  if (set) on.cookie = set.match(/^backstop_opened=([^;]*)/)![1]!;
  return { status: response.status, set, body: await response.json() };
}
const follow = (on: Device, id: string, dest: string | null = 'document') => wayTo(() => pool, id, readOpened(on.cookie), dest);

async function real(name = "Riya's store"): Promise<{ id: string; token: string }> {
  const token = newToken();
  const { rows } = await pool.query(`insert into workspaces (token, name, practice) values ($1, $2, false) returning id`, [token, name]);
  return { id: rows[0].id, token };
}

describe('remembering', () => {
  test('the cookie is out of reach of scripts, and only sent when our own page is opened', async () => {
    const { set } = await open(device(), (await real()).token);
    expect(set).toMatch(/; Path=\/; Max-Age=15552000; HttpOnly; SameSite=Lax; Secure$/);
    vi.stubEnv('PUBLIC_URL', 'http://localhost:3000');
    expect((await open(device(), (await real()).token)).set).not.toContain('Secure');
    vi.stubEnv('PUBLIC_URL', '');
  });

  test('a link to another workspace is neither opened nor remembered', async () => {
    const [hers, other] = [await real(), await real('Another')];
    const on = device();
    const answer = await open(on, other.token, hers.id);
    expect(answer).toMatchObject({ status: 409, set: null });
    expect(answer.body.error).toContain('another workspace');
    expect(JSON.stringify(answer.body)).not.toMatch(/Riya|Another"/);
    expect(on.cookie).toBe('');
  });

  test('a link that opens nothing is a 404 and changes nothing', async () => {
    expect(await open(device(), newToken())).toMatchObject({ status: 404, set: null });
  });

  test('another site can neither add to it nor empty it', async () => {
    const store = await real();
    const foreign: Record<string, string>[] = [{ origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }];
    for (const headers of foreign) {
      expect(await open(device(), store.token, undefined, headers)).toMatchObject({ status: 403, set: null });
      const forgotten = await forgetRoute(new Request('https://backstop.test/api/forget', { method: 'POST', headers }));
      expect([forgotten.status, forgotten.headers.get('set-cookie')]).toEqual([403, null]);
    }
  });

  test('trying things out never pushes out a real workspace', async () => {
    const hers = device();
    const store = await real();
    await open(hers, store.token);
    const practice: Store[] = [];
    for (let i = 0; i < 10; i++) practice.push(await createStore(pool));
    for (const { token } of practice) await open(hers, token);
    expect(readOpened(hers.cookie)).toEqual([...practice.slice(3).reverse().map(({ token }) => token), store.token]);
    expect(await follow(hers, store.id)).toEqual({ to: `/w/${store.token}` });
  });

  test('with eight real ones the one just opened gets in, also when it is practice', async () => {
    const hers = device();
    const stores = await Promise.all(Array.from({ length: 8 }, () => real()));
    for (const { token } of stores) await open(hers, token);
    const { token } = await createStore(pool);
    await open(hers, token);
    expect(readOpened(hers.cookie)).toEqual([token, ...stores.slice(1).reverse().map((store) => store.token)]);
  });

  test('opening one again moves it to the front, once', async () => {
    const hers = device();
    const [a, b] = [await real('A'), await real('B')];
    for (const { token } of [a, b, a]) await open(hers, token);
    expect(readOpened(hers.cookie)).toEqual([a.token, b.token]);
  });

  test('what is gone, damaged or not ours is dropped', async () => {
    const [store, gone] = [await real(), await createStore(pool)];
    const hers = { cookie: [gone.token, 'nonsense', "' or 1=1", 'A'.repeat(40), newToken()].join('.') };
    await pool.query('delete from workspaces where id = $1', [gone.workspaceId]);
    await open(hers, store.token);
    expect(hers.cookie).toBe(store.token);
    expect(readOpened(undefined)).toEqual([]);
    // A header can be made as long as one likes.
    expect(readOpened(Array(500).fill(0).map(newToken).join('.')).length).toBe(8);
  });

  test('the API answers nobody for having the cookie', async () => {
    const store = await real();
    const response = await rememberRoute(new Request('https://backstop.test/api/w/x/remember', {
      method: 'POST', body: '{}', headers: { cookie: `backstop_opened=${store.token}` },
    }), { params: Promise.resolve({ ws: '' }) });
    expect(response.status).toBe(404);
  });

  test('forgetting removes it', async () => {
    const response = await forgetRoute(new Request('https://backstop.test/api/forget', { method: 'POST' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toMatch(/^backstop_opened=; Path=\/; Max-Age=0; HttpOnly; SameSite=Lax/);
    expect(cookieOf([], false)).toContain('Max-Age=0');
  });
});

test('the front page offers three, real ones first, and holds no key', async () => {
  const hers = device();
  const store = await real();
  await open(hers, store.token);
  const practice: Store[] = [];
  for (let i = 0; i < 4; i++) practice.push(await createStore(pool));
  for (const { token } of practice) await open(hers, token);
  await pool.query('update workspaces set used_events = 109 where id = $1', [practice[3]!.workspaceId]);
  await pool.query('delete from workspaces where id = $1', [practice[2]!.workspaceId]);

  const shown = await offers(pool, readOpened(hers.cookie));
  expect(shown).toMatchObject([
    { id: store.id, name: "Riya's store", practice: false },
    { id: practice[3]!.workspaceId, practice: true, events: 109 },
    { id: practice[1]!.workspaceId, practice: true, events: 0 },
  ]);
  expect(shown).toHaveLength(3);
  for (const { token } of [store, ...practice]) expect(JSON.stringify(shown)).not.toContain(token);
  expect(await offers(pool, [])).toEqual([]);
});
