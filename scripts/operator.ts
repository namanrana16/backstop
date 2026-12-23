#!/usr/bin/env node
// For whoever runs Backstop: sets up a real workspace, its senders and its apps.
// Only here can someone point our server at an address, so visitors never can.
import { parseArgs } from 'node:util';
import pg from 'pg';
import { connectionOptions } from '../lib/connection.mjs';
import type { SourceKind } from '../lib/types';
import { newSecret, newToken } from '../lib/workspaces';

const HELP = `
npm run operator -- workspace "Riya's store"
npm run operator -- source <workspace> stripe|shopify|github|custom "Name" --secret <the sender's signing secret>
npm run operator -- app <workspace> "Orders app" https://... [--customers-notice]
npm run operator -- alerts <workspace> https://hooks.slack.com/...

<workspace> is the last part of its address, after /w/.`;

const KINDS: SourceKind[] = ['stripe', 'shopify', 'github', 'custom'];
const COLOURS = ['canary', 'pink', 'sky', 'white'];
const site = (process.env.PUBLIC_URL ?? '').replace(/\/$/, '');

class Mistake extends Error {}

function httpsAddress(text = ''): string {
  const url = URL.parse(text);
  if (url?.protocol !== 'https:') throw new Mistake('The address must start with https://');
  return url.href;
}

async function findWorkspace(db: pg.Client, token = ''): Promise<string> {
  const { rows } = await db.query<{ id: string }>(`select id from workspaces where token = $1 and not practice`, [token]);
  if (!rows[0]) throw new Mistake('There is no such workspace. Practice stores can’t be changed from here.');
  return rows[0].id;
}

async function addWorkspace(db: pg.Client, name = "Riya's store") {
  const token = newToken();
  await db.query(`insert into workspaces (token, name, practice) values ($1, $2, false)`, [token, name]);
  return `Open it at ${site}/w/${token}\nAnyone with this address can see everything in it. Keep it like a password.`;
}

async function addSource(db: pg.Client, workspaceId: string, kind: string, name: string | undefined, secret: string | undefined) {
  if (!KINDS.includes(kind as SourceKind)) throw new Mistake(`The kind must be one of: ${KINDS.join(', ')}.`);
  if (kind !== 'custom' && !secret) throw new Mistake(`Add --secret with the signing secret that ${kind} shows you.`);
  const token = newToken();
  await db.query(`insert into sources (workspace_id, kind, name, token, secret) values ($1, $2, $3, $4, $5)`, [
    workspaceId, kind, name || kind, token, kind === 'custom' ? null : secret,
  ]);
  return `Point the sender at ${site}/in/${token}`;
}

async function addApp(db: pg.Client, workspaceId: string, name: string | undefined, address: string | undefined, customersNotice: boolean) {
  if (!name) throw new Mistake('Give the app a name.');
  const url = httpsAddress(address);
  const secret = newSecret();
  const { rows } = await db.query<{ count: number }>(`select count(*)::int as count from apps where workspace_id = $1`, [workspaceId]);
  await db.query(
    `insert into apps (workspace_id, name, url, signing_secret, colour, customers_notice) values ($1, $2, $3, $4, $5, $6)`,
    [workspaceId, name, url, secret, COLOURS[rows[0]!.count % COLOURS.length], customersNotice],
  );
  return `${name} gets every event from now on, but not earlier ones.\nIts signing secret: ${secret}`;
}

async function setAlerts(db: pg.Client, workspaceId: string, address: string | undefined) {
  await db.query(`update workspaces set alert_url = $2 where id = $1`, [workspaceId, httpsAddress(address)]);
  return 'Messages go there when something needs you, and when it no longer does.';
}

async function run(): Promise<string> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { secret: { type: 'string' }, 'customers-notice': { type: 'boolean', default: false } },
  });
  const [command, first, second, third] = positionals;
  if (!['workspace', 'source', 'app', 'alerts'].includes(command ?? '')) throw new Mistake(HELP);
  const url = process.env.DATABASE_URL_DIRECT;
  if (!url || !site) throw new Mistake('Set DATABASE_URL_DIRECT and PUBLIC_URL in .env.local first.');

  const db = new pg.Client(connectionOptions(url));
  await db.connect();
  try {
    if (command === 'workspace') return await addWorkspace(db, first);
    const workspaceId = await findWorkspace(db, first);
    if (command === 'source') return await addSource(db, workspaceId, second ?? '', third, values.secret);
    if (command === 'app') return await addApp(db, workspaceId, second, third, values['customers-notice']);
    return await setAlerts(db, workspaceId, second);
  } finally {
    await db.end();
  }
}

try {
  console.log(await run());
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
