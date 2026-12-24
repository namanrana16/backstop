import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import { GET } from '@/app/api/health/route';
import { database } from '@/lib/db';
import { elapse, useDatabase } from './helpers';
import { testDatabaseUrl } from './test-database';

// What an outside monitor asks, because the worker can't report its own death.

const pool = useDatabase();
vi.stubEnv('DATABASE_URL', testDatabaseUrl());
afterAll(async () => {
  await database().end();
  vi.unstubAllEnvs();
});
beforeEach(() => pool.query('insert into worker_status (seen_at) values (now())'));

test('200 while the worker is heard from, 503 once it has been silent for over a minute', async () => {
  const well = await GET();
  expect(well.status).toBe(200);
  expect(well.headers.get('cache-control')).toBe('no-store');
  await elapse(pool, 58);
  expect((await GET()).status).toBe(200);
  await elapse(pool, 3);
  expect((await GET()).status).toBe(503);
});

test('503 if no worker ever ran', async () => {
  await pool.query('delete from worker_status');
  expect((await GET()).status).toBe(503);
});

test('503 if the database fails, without a word about why', async () => {
  const query = vi.spyOn(database(), 'query').mockRejectedValue(new Error('no route to db.secret-project.example') as never);
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const response = await GET();
  query.mockRestore();
  logged.mockRestore();
  expect(response.status).toBe(503);
  expect(await response.text()).toBe('{"ok":false}');
});

test('anyone can ask, so it says only yes or no', async () => {
  expect(await (await GET()).json()).toEqual({ ok: true });
});
