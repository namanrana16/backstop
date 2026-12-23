import pg from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';

// The delivery engine depends on two workers never claiming the same row.
// This proves the test database can show that, before any engine code exists.

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. Tests need a real Postgres they may wipe.');

const first = new pg.Client({ connectionString: url });
const second = new pg.Client({ connectionString: url });

beforeAll(async () => {
  await Promise.all([first.connect(), second.connect()]);
  await first.query('drop schema if exists tooling cascade');
  await first.query('create schema tooling');
  await first.query('create table tooling.jobs as select n as id from generate_series(1, 10) n');
});

afterAll(async () => {
  await first.query('drop schema if exists tooling cascade');
  await Promise.all([first.end(), second.end()]);
});

test('two open transactions claim different rows', async () => {
  const claim = 'select id from tooling.jobs order by id limit 5 for update skip locked';
  await first.query('begin');
  await second.query('begin');
  const mine = (await first.query(claim)).rows.map((row) => row.id);
  const theirs = (await second.query(claim)).rows.map((row) => row.id);
  await Promise.all([first.query('rollback'), second.query('rollback')]);

  expect(mine).toEqual([1, 2, 3, 4, 5]);
  expect(theirs).toEqual([6, 7, 8, 9, 10]);
});
