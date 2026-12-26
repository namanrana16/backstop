#!/usr/bin/env node
// For whoever runs Backstop: sets up a real workspace, its senders and its apps.
// Only here can someone point our server at an address, so visitors never can.
import { parseArgs } from 'node:util';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import type pg from 'pg';
import { isId } from '../lib/api';
import { openPool } from '../lib/db';
import { backfill, removeApp } from '../lib/engine/lane';
import { count } from '../lib/sentence';
import type { SourceKind } from '../lib/types';
import { newSecret, newToken } from '../lib/workspaces';

const HELP = `
npm run operator -- workspace "Riya's store"
npm run operator -- app <workspace> "Orders app" https://... [--customers-notice]
npm run operator -- source <workspace> stripe|shopify|github|custom "Name" --secret <the sender's signing secret>
npm run operator -- alerts <workspace> https://hooks.slack.com/...
npm run operator -- list                     the workspaces, without their links
npm run operator -- list <workspace>         its apps and senders
npm run operator -- link <workspace>         its link, for somebody who lost it
npm run operator -- app-url <workspace> <app-id> https://...
npm run operator -- source-secret <workspace> <source-id> --secret <new-secret>
npm run operator -- backfill <workspace> <app-id>
npm run operator -- new-link <workspace>
npm run operator -- remove-app <workspace> <app-id> [--yes]

<workspace> is its id, or the last part of its address, after /w/.`;

const KINDS: SourceKind[] = ['stripe', 'shopify', 'github', 'custom'];
const COLOURS = ['canary', 'pink', 'sky', 'white'];
const site = (process.env.PUBLIC_URL ?? '').replace(/\/$/, '');

class Mistake extends Error {}

function httpsAddress(text = ''): string {
  const url = URL.parse(text);
  if (url?.protocol !== 'https:') throw new Mistake('The address must start with https://');
  // A guard against operator mistakes. Private networks still need to be blocked at egress.
  const host = url.hostname.replace(/\.$/, '');
  if (url.username || url.password || !host.includes('.') || isIP(host) ||
      /\.(localhost|local|internal)$/.test(host) || host === URL.parse(site)?.hostname.replace(/\.$/, '')) {
    throw new Mistake('Use a public HTTPS hostname outside Backstop, without embedded credentials.');
  }
  return url.href;
}

/** By its id too: whoever lost the link has nothing else to name it by. */
async function findWorkspace(db: pg.Pool, name = ''): Promise<{ id: string; token: string }> {
  const { rows } = await db.query<{ id: string; token: string }>(
    `select id, token from workspaces where (token = $1 or id::text = lower($1)) and not practice`, [name]);
  if (!rows[0]) throw new Mistake('There is no such workspace. Practice stores can’t be changed from here.');
  return rows[0];
}

async function addWorkspace(db: pg.Pool, name = "Riya's store") {
  const token = newToken();
  await db.query(`insert into workspaces (token, name, practice) values ($1, $2, false)`, [token, name]);
  return `Open it at ${site}/w/${token}\nAnyone with this address can see everything in it. Keep it like a password.`;
}

/** For a link that got out. One update, so there is no moment when both work, or neither. */
async function newLink(db: pg.Pool, workspaceId: string, old: string) {
  const token = newToken();
  const { rowCount } = await db.query(`update workspaces set token = $3 where id = $1 and token = $2`, [workspaceId, old, token]);
  if (!rowCount) throw new Mistake('Somebody else changed this link a moment ago. Use the one they were given.');
  return `The new address: ${site}/w/${token}
This command won't show it again. Keep it like a password.

The old one stopped working just now. Nothing else changed, so whoever had it may still know:
- your events up to now, with the customers in them
- your apps' signing secrets, if they opened it before 27 December 2026
- the receiving addresses. The one for Custom events needs no signature

Every device has to be given the new address once. Until then the links in alerts only ask for it there.
Messages sent before 27 December 2026 may hold the old address: remove them from shared channels.`;
}

async function addSource(db: pg.Pool, workspaceId: string, kind: string, name: string | undefined, secret: string | undefined) {
  if (!KINDS.includes(kind as SourceKind)) throw new Mistake(`The kind must be one of: ${KINDS.join(', ')}.`);
  if (kind !== 'custom' && !secret) throw new Mistake(`Add --secret with the signing secret that ${kind} shows you.`);
  const token = newToken();
  const { rows } = await db.query<{ id: string; ready: boolean }>(
    `insert into sources (workspace_id, kind, name, token, secret) values ($1, $2, $3, $4, $5)
     returning id, exists(select from apps where workspace_id = $1 and removed_at is null) as ready`,
    [workspaceId, kind, name || kind, token, kind === 'custom' ? null : secret],
  );
  const source = rows[0]!;
  const instruction = source.ready ? `Point the sender at ${site}/in/${token}` : 'Add an app before sending events. Then open Connect to copy the address.';
  return `Source ID ${source.id}\n${instruction}`;
}

async function addApp(db: pg.Pool, workspaceId: string, name: string | undefined, address: string | undefined, customersNotice: boolean) {
  if (!name) throw new Mistake('Give the app a name.');
  const url = httpsAddress(address);
  const secret = newSecret();
  const { rows } = await db.query<{ count: number }>(`select count(*)::int as count from apps where workspace_id = $1`, [workspaceId]);
  const added = await db.query<{ id: string }>(
    `insert into apps (workspace_id, name, url, signing_secret, colour, customers_notice) values ($1, $2, $3, $4, $5, $6)
     returning id`,
    [workspaceId, name, url, secret, COLOURS[rows[0]!.count % COLOURS.length], customersNotice],
  );
  return `App ID ${added.rows[0]!.id}\n${name} gets every event from now on. Use backfill for earlier events that went nowhere.\nIts signing secret: ${secret}`;
}

async function setAlerts(db: pg.Pool, workspaceId: string, address: string | undefined) {
  await db.query(`update workspaces set alert_url = $2 where id = $1`, [workspaceId, httpsAddress(address)]);
  return 'Messages go there when something needs you, and when it no longer does.';
}

/** Never the links: this is what scrolls by on a screen that others can see. */
async function listWorkspaces(db: pg.Pool) {
  const { rows } = await db.query<{ id: string; name: string; made: string; seen: string }>(
    `select id, name, to_char(created_at at time zone 'utc', 'YYYY-MM-DD') as made, to_char(last_seen_at at time zone 'utc', 'YYYY-MM-DD') as seen
     from workspaces where not practice order by name, created_at`);
  return rows.map(({ id, name, made, seen }) => `${id}  ${name}  made ${made}, last open ${seen}`).join('\n') || 'No workspaces yet.';
}

async function list(db: pg.Pool, workspaceId: string) {
  const { rows } = await db.query<{ item: string; id: string; name: string }>(
    `select 'App' as item, id, name from apps where workspace_id = $1 and removed_at is null
     union all select 'Source', id, name from sources where workspace_id = $1
     order by item, name, id`,
    [workspaceId],
  );
  return rows.map(({ item, id, name }) => `${item}  ${id}  ${name}`).join('\n') || 'No apps or sources yet.';
}

async function changeAddress(db: pg.Pool, workspaceId: string, appId: string, address?: string) {
  const { rowCount } = await db.query(
    'update apps set url = $3 where workspace_id = $1 and id = $2 and removed_at is null',
    [workspaceId, appId, httpsAddress(address)],
  );
  if (!rowCount) throw new Mistake('No such app in this workspace.');
  return 'New requests will use this address. The signing secret and pending deliveries stay with the app.';
}

async function remove(db: pg.Pool, workspaceId: string, appId: string, confirmed: boolean) {
  const found = isId(appId) ? await removeApp(db, workspaceId, appId, confirmed) : null;
  if (!found) throw new Mistake('No such app in this workspace.');
  const { name, waiting, needsYou, sending, removed } = found;
  const left = `${count(waiting, 'event')} ${waiting === 1 ? 'waits' : 'wait'} for it, and ${needsYou} it turned down ${needsYou === 1 ? 'needs' : 'need'} someone`;
  if (removed) {
    return `${name} is removed. ${count(waiting + needsYou, 'event')} left for it ${waiting + needsYou === 1 ? 'is' : 'are'} marked as handled.\nWhat it was sent stays on each event's page. New events don't go to it.`;
  }
  if (confirmed) throw new Mistake(`${count(sending, 'event')} ${sending === 1 ? 'is' : 'are'} being sent to ${name} right now. Nothing was changed. Try again in a minute.`);
  return `Remove ${name}? ${left}.\nAll of that would be marked as handled and never sent. New events wouldn't go to it, and no command undoes this.\nTo do it, run the same command again with --yes`;
}

async function rotateSecret(db: pg.Pool, workspaceId: string, sourceId: string, secret?: string) {
  if (!secret) throw new Mistake('Add --secret with the new signing secret from the sender.');
  const { rowCount } = await db.query(
    `update sources set secret = $3 where workspace_id = $1 and id = $2 and kind <> 'custom'`,
    [workspaceId, sourceId, secret],
  );
  if (!rowCount) throw new Mistake('No such signed source in this workspace. Custom sources have no secret.');
  return 'The new signing secret is in effect. The receiving address stays the same.';
}

export async function operator(db: pg.Pool, args: string[]): Promise<string> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { secret: { type: 'string' }, 'customers-notice': { type: 'boolean', default: false }, yes: { type: 'boolean', default: false } },
  });
  const [command, first, second, third] = positionals;
  if (command === 'workspace') return addWorkspace(db, first);
  if (command === 'list' && !first) return listWorkspaces(db);
  if (!first) throw new Mistake(HELP);
  const { id: workspaceId, token } = await findWorkspace(db, first);
  switch (command) {
    case 'source': return addSource(db, workspaceId, second ?? '', third, values.secret);
    case 'app': return addApp(db, workspaceId, second, third, values['customers-notice']);
    case 'alerts': return setAlerts(db, workspaceId, second);
    case 'list': return list(db, workspaceId);
    case 'new-link': return newLink(db, workspaceId, token);
    case 'link': return `${site}/w/${token}\nAnyone with this address can see everything in it. Give it to that person only, not to a channel.`;
    case 'app-url':
    case 'source-secret':
    case 'remove-app':
    case 'backfill': {
      if (!second) throw new Mistake('Give the ID shown by the list command.');
      if (command === 'app-url') return changeAddress(db, workspaceId, second, third);
      if (command === 'remove-app') return remove(db, workspaceId, second, values.yes);
      if (command === 'source-secret') return rotateSecret(db, workspaceId, second, values.secret);
      const { rowCount } = await db.query('select id from apps where workspace_id = $1 and id = $2 and removed_at is null', [workspaceId, second]);
      if (!rowCount) throw new Mistake('No such app in this workspace.');
      const queued = await backfill(db, workspaceId, second);
      return `Queued ${queued} previously unrouted ${queued === 1 ? 'event' : 'events'} for this app.`;
    }
    default: throw new Mistake(HELP);
  }
}

async function main() {
  const url = process.env.DATABASE_URL_DIRECT;
  if (!url || !site) throw new Mistake('Set DATABASE_URL_DIRECT and PUBLIC_URL in .env.local first.');
  const db = openPool(url, 1);
  try {
    console.log(await operator(db, process.argv.slice(2)));
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
