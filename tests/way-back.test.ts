import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { POST as rememberRoute } from '@/app/api/w/[ws]/remember/route';
import { POST as forgetRoute } from '@/app/api/forget/route';
import Home from '@/app/page';
import OpenPage from '@/app/open/[id]/page';
import { linkIn, readAlert, tokenFor } from '@/components/links';
import { database } from '@/lib/db';
import { signed } from '@/lib/engine/post';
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

describe("an alert's link", () => {
  test('goes straight to the workspace on a device that opened it, and nowhere on any other', async () => {
    const store = await real();
    const hers = device();
    await open(hers, store.token);
    expect(await follow(hers, store.id)).toEqual({ to: `/w/${store.token}` });
    expect(await follow(device(), store.id)).toEqual({ ask: 'link' });
  });

  test('says the same for a workspace that exists, one that does not, and something that is no id', async () => {
    const store = await real();
    const stranger = device();
    await open(stranger, (await createStore(pool)).token);
    for (const id of [store.id, '00000000-0000-4000-8000-000000000000', 'abc', '%', '\0']) expect(await follow(stranger, id), id).toEqual({ ask: 'link' });
  });

  test('is in the message and holds no key', async () => {
    const store = await real();
    const text = signed({ token: store.token, workspace_id: store.id, workspace: "Riya's store", practice: false, alert_url: null }, 'Orders app is back.', 'https://backstop.test');
    expect(text).toBe(`Backstop, Riya's store: Orders app is back. https://backstop.test/open/${store.id}`);
    expect(text).not.toContain(store.token);
  });

  test('a script that fetches it never reads the link', async () => {
    const store = await real();
    const hers = device();
    await open(hers, store.token);
    for (const dest of ['empty', 'iframe', 'image', 'script']) expect(await follow(hers, store.id, dest)).toEqual({ ask: 'link' });
    expect(await follow(hers, store.id, null)).toHaveProperty('to');
  });

  test('stops working on every device when the link is replaced, until the new one is used there', async () => {
    const store = await real();
    const hers = device();
    await open(hers, store.token);
    const next = (await operate('new-link', store.token)).match(/\/w\/([0-9a-f]{40})/)![1]!;
    expect(await follow(hers, store.id)).toEqual({ ask: 'link' });
    expect((await open(hers, next, store.id)).status).toBe(200);
    expect(await follow(hers, store.id)).toEqual({ to: `/w/${next}` });
    expect(hers.cookie).toBe(next);
    expect((await open(hers, next, store.id.toUpperCase())).status).toBe(200);
  });

  test('never says that a link is wrong while the database is out of reach', async () => {
    const store = await real();
    const down = { query: async () => { throw new Error('gone'); } } as unknown as typeof pool;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await wayTo(() => down, store.id, [store.token], 'document')).toEqual({ ask: 'later' });
    // Nothing is remembered here, so there was nothing to look up.
    expect(await wayTo(() => down, store.id, [], 'document')).toEqual({ ask: 'link' });
    vi.restoreAllMocks();
  });
});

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

const T = 'ab12'.repeat(10);
test.each([
  [`https://backstop.test/w/${T}`, T], [`https://backstop.test/w/${T}/events?q=${'c'.repeat(40)}#x`, T], [`/w/${T}`, T], [`  ${T}\n`, T],
  [T.toUpperCase(), T], [`HTTPS://BACKSTOP.TEST/W/${T.toUpperCase()}`, T], [`<https://backstop.test/w/${T}>`, T],
  ['', null], ['hello', null], [T.slice(1), null], [`${T}0`, null], [`/w/${T}0`, null], [`https://backstop.test/in/${T}`, null],
  [`https://backstop.test/open/00000000-0000-4000-8000-000000000000`, null], [`the commit ${T}`, null],
])('in %j the link is %s', (pasted, expected) => expect(linkIn(pasted)).toBe(expected));

describe('whoever runs Backstop', () => {
  test('finds a workspace whose link is lost, and shows the link without breaking it', async () => {
    const [store, other] = [await real(), await real('Second shop')];
    await createStore(pool);
    const listed = await operate('list');
    expect(listed).toContain("Riya's store");
    expect(listed).toContain('Second shop');
    expect(listed).toContain(store.id);
    expect(listed).not.toContain('Practice store');
    for (const { token } of [store, other]) expect(listed).not.toContain(token);

    const hers = device();
    await open(hers, store.token);
    expect(await operate('link', store.id)).toContain(`/w/${store.token}`);
    expect(await follow(hers, store.id)).toHaveProperty('to');
  });

  test('can use the id in every command, and can replace a link nobody has any more', async () => {
    const store = await real();
    expect(await operate('app', store.id, 'Orders', 'https://orders.example.com')).toContain('Orders');
    expect(await operate('list', store.id.toUpperCase())).toContain('Orders');
    const next = (await operate('new-link', store.id)).match(/\/w\/([0-9a-f]{40})/)![1]!;
    expect(next).not.toBe(store.token);
    expect(await operate('link', store.id)).toContain(next);
    // Practice stores stay out of reach, whichever way they are named.
    const practice = await createStore(pool);
    for (const name of [practice.token, practice.workspaceId]) await expect(operate('link', name)).rejects.toThrow(/Practice stores/);
    await expect(operate('link')).rejects.toThrow(/operator/);
  });

  test('sees when each was last open, and is told if there is none', async () => {
    expect(await operate('list')).toMatch(/No workspaces yet/);
    await real();
    await elapse(pool, 3 * 86_400);
    const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    expect(await operate('list')).toContain(day);
  });
});

describe('the pages themselves', () => {
  const visit = (id: string) => OpenPage({ params: Promise.resolve({ id }) });

  test("an alert's page sends a device that remembers on, and never a script", async () => {
    const store = await real();
    const hers = device();
    await open(hers, store.token);
    Object.assign(browser, { cookie: hers.cookie, dest: 'document' });
    await expect(visit(store.id)).rejects.toMatchObject({ digest: expect.stringContaining(`/w/${store.token};`) });
    browser.dest = 'empty';
    expect((await visit(store.id)).props).toEqual({ id: store.id, later: false });
    Object.assign(browser, { cookie: '', dest: 'document' });
    expect((await visit(store.id)).props).toEqual({ id: store.id, later: false });
  });

  test('the front page is given what the device remembers', async () => {
    const store = await real();
    browser.cookie = store.token;
    expect((await Home()).props).toMatchObject({ remembers: true, back: [{ id: store.id }] });
    browser.cookie = '';
    expect((await Home()).props).toMatchObject({ remembers: false, back: [] });
  });
});

describe('what she pastes', () => {
  const asks = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  const paste = (text: string) => { vi.stubGlobal('fetch', asks); return tokenFor('the-id', text).finally(() => vi.unstubAllGlobals()); };

  test('is asked about together with the id from the alert, so that another workspace is refused', async () => {
    asks.mockResolvedValueOnce(Response.json({ ok: true }));
    expect(await paste(`https://backstop.test/w/${T}`)).toBe(T);
    expect(asks.mock.calls[0]![0]).toBe(`/api/w/${T}/remember`);
    expect(asks.mock.calls[0]![1].body).toBe('{"id":"the-id"}');
    asks.mockResolvedValueOnce(Response.json({ error: 'That link opens another workspace.' }, { status: 409 }));
    await expect(paste(T)).rejects.toThrow('That link opens another workspace.');
  });

  test('gets an answer that says what to do', async () => {
    asks.mockResolvedValueOnce(Response.json({ error: 'x' }, { status: 404 }));
    await expect(paste(T)).rejects.toThrow(/may have been replaced, or part of it is missing. Ask whoever runs/);
    asks.mockClear();
    await expect(paste('  ')).rejects.toThrow('Paste your Backstop link first.');
    await expect(paste('https://backstop.test/open/598bc294-ca04-44f0-bbbc-cf30b267a222')).rejects.toThrow(/link from an alert/);
    await expect(paste(`https://backstop.test/w/${T.slice(9)}`)).rejects.toThrow(/isn't a whole Backstop link/);
    expect(asks).not.toHaveBeenCalled();
  });
});

test("a message's link can only lead to a workspace here, whatever address it names", () => {
  const id = '598bc294-ca04-44f0-bbbc-cf30b267a222';
  expect(readAlert(`Backstop, Shop: Fixed. https://evil.example/open/${id}`)).toEqual({ words: 'Backstop, Shop: Fixed.', id });
  expect(readAlert(`Fixed. https://backstop.test/w/${T}`)).toEqual({ words: 'Fixed.' });
  for (const text of ['Fixed.', 'See https://evil.example/open/me', `https://evil.example/open/${id}?x`]) expect(readAlert(text)).toEqual({ words: text });
});
