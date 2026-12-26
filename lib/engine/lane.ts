import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { transaction } from '../db';
import { DELIVERY_VERSION, matchValues, TURNED_DOWN, type EventMatch } from '../events';
import type { AttemptKind, DeliveryState, Result, SourceKind } from '../types';
import { clean } from '../sources/signature';
import { closeAppAlert, openAppAlert } from './alerts';
import {
  CONFLICTS_TO_RETRY, EVENTS_TO_HOLD, FAILURES_TO_HOLD, LEASE_SECONDS, MAX_IN_FLIGHT, mayHaveItAlready,
  probeWaitSeconds, readAnswer, RESEND_AT_ONCE, retryWaitSeconds, slowDownSeconds,
} from './policy';

// Section 13 of the spec. A lane is all deliveries for one app.
//
// Every change to a lane starts by locking the app's row, so two workers, a finishing request and
// a press of "Send again" take turns. Each change is one transaction: a crash leaves it done or undone.

export interface Claimed {
  deliveryId: string;
  eventId: string;
  attemptId: string;
  leaseToken: string;
  generation: number;
  appId: string;
  number: number;
  kind: AttemptKind;
  /** By the database's clock. */
  startedAt: Date;
  /** Null for a practice app, which lives inside this site. */
  url: string | null;
  signingSecret: string;
  sourceKind: SourceKind;
  type: string;
  /** The sender's, as we kept them. Most must not leave here: see `requestHeaders`. */
  headers: Record<string, string>;
  body: Buffer;
}

export interface Answer {
  /** Null when there was no answer at all. */
  status: number | null;
  error?: string | null;
  retryAfter?: string | null;
  durationMs: number;
  responseStart?: Buffer | null;
}

interface App {
  id: string;
  practice: boolean;
  held: boolean;
  held_seconds: number;
  probe_due: boolean;
  told_to_wait: boolean;
  last_accepted_at: Date | null;
  last_result: Result | null;
  /** The database's clock, at the same moment as every `now()` here. The worker's own may be wrong. */
  now: Date;
}

/** Apps the worker should give a turn now. */
export async function appsWithWork(pool: pg.Pool): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `select a.id from apps a
     where (a.resume_after is null or a.resume_after <= now())
       and case when a.held_at is not null then a.next_probe_at <= now()
           else exists (select 1 from deliveries d where d.app_id = a.id
                        and ((d.state = 'waiting' and d.next_try_at <= now())
                          or (d.state = 'sending' and d.lease_until < now()))) end`,
  );
  return rows.map((row) => row.id);
}

/**
 * Takes up to `max` deliveries to send now. While the app is held that is at most one probe.
 * `hasRoom` is asked about each event of a practice app, by size, before it is loaded.
 */
export function claim(pool: pg.Pool, appId: string, max = MAX_IN_FLIGHT, hasRoom: (size: number) => boolean = () => true): Promise<Claimed[]> {
  return transaction(pool, async (db) => {
    const app = await lockApp(db, appId);
    // Checked under the lock: a turn already running would otherwise ignore "slow down".
    if (!app || app.told_to_wait || (app.held && !app.probe_due)) return [];

    const inFlight = await countInFlight(db, appId);
    const room = app.held ? Number(inFlight === 0) : Math.min(max, MAX_IN_FLIGHT - inFlight);
    if (room <= 0) return [];

    const due = await choose(db, app, room);
    if (app.held && !due.length) await endHold(db, appId);
    const chosen = app.practice ? due.filter(({ size }) => hasRoom(size)) : due;
    if (!chosen.length) return [];
    // Never null. If this worker dies, the next probe still comes.
    if (app.held) await setNextProbe(db, appId, LEASE_SECONDS);
    return startAttempts(db, chosen, app.held);
  });
}

/** Records an answer and decides what happens next to the delivery and to its lane. */
export function finish(pool: pg.Pool, claimed: Claimed, answer: Answer): Promise<void> {
  return transaction(pool, async (db) => {
    const app = await lockApp(db, claimed.appId, true);
    if (!app) return; // The workspace was cleared while we were sending.
    const conflict = answer.status === 409 && mayHaveItAlready(await earlierAnswers(db, claimed));
    const result = conflict ? 'trouble' : readAnswer(answer.status);
    await recordAttempt(db, claimed, answer, result);

    const { rows } = await db.query<{ state: DeliveryState; lease_token: string | null; generation: number; unresolved_rejection: boolean; tries: number; waited: number }>(
      `select state, lease_token, generation, unresolved_rejection, tries, extract(epoch from now() - queued_at)::float as waited from deliveries where id = $1`,
      [claimed.deliveryId],
    );
    const delivery = rows[0];
    // A manual send starts a new generation. A stale automatic retry can only settle its own.
    if (!delivery || delivery.generation !== claimed.generation) return;
    if (delivery.state !== 'sending' || delivery.lease_token !== claimed.leaseToken) {
      // Too late: another worker has this delivery, or it is settled. The app does have it if it said yes.
      if (result === 'accepted') await markAccepted(db, claimed, answer.status, delivery.unresolved_rejection);
      return;
    }

    await noteAnswer(db, app, result, answer.status);
    if (result === 'accepted' || result === 'turned_down') {
      if (result === 'accepted') await markAccepted(db, claimed, answer.status, delivery.unresolved_rejection);
      else await markTurnedDown(db, claimed, answer);
      // Either answer proves the app is up.
      await db.query(
        `update apps set failures_in_a_row = 0, last_accepted_at = case when $2 then now() else last_accepted_at end where id = $1`,
        [app.id, result === 'accepted'],
      );
      if (app.held) await endHold(db, app.id);
    } else if (result === 'slow_down') {
      await waitAsAsked(db, app, claimed.deliveryId, slowDownSeconds(answer.retryAfter ?? null, app.now));
    } else {
      // A 409 proves the app is up. Before the delivery's own wait, which ending a hold would cut short.
      if (conflict) await db.query('update apps set failures_in_a_row = 0 where id = $1', [app.id]);
      if (conflict && app.held) await endHold(db, app.id);
      const wait = retryWaitSeconds(delivery.tries + 1, delivery.waited);
      await db.query(
        `update deliveries set state = 'waiting', lease_token = null, lease_until = null, tries = tries + 1, delayed = delayed or accepted_at is null,
           last_failed_at = now(), next_try_at = now() + make_interval(secs => $2), next_kind = 'retry',
           last_status = $3, last_error = $4
         where id = $1`,
        [claimed.deliveryId, wait, answer.status, clean(answer.error)],
      );
      if (!conflict) await noteFailure(db, app, claimed.kind, answer.status);
    }
  });
}

/** Puts one settled delivery back in line. Returns 0 if someone, or an earlier press, got there first. */
export function sendAgain(pool: pg.Pool, workspaceId: string, deliveryId: string, version: string, confirmDuplicate = false): Promise<number> {
  return transaction(pool, async (db) => {
    const { rows } = await db.query<{ app_id: string }>(
      `select d.app_id from deliveries d join apps a on a.id = d.app_id where d.id = $1 and a.workspace_id = $2`,
      [deliveryId, workspaceId],
    );
    if (!rows[0]) return 0;
    return requeue(db, rows[0].app_id, `id = $2 and state in ('needs_you', 'accepted', 'dismissed')
      and ${DELIVERY_VERSION} = $3 and (accepted_at is null or $4)`, [
      deliveryId, version, confirmDuplicate,
    ]);
  });
}

/** Recheck the displayed batch under the lane lock. Never add unseen failures to an old action. */
export function sendAllAgain(pool: pg.Pool, workspaceId: string, appId: string, version: string): Promise<number> {
  return transaction(pool, async (db) => {
    if (!(await belongsTo(db, appId, workspaceId))) return 0;
    const sent = await requeue(db, appId, `id = any(array(
      select d.id from deliveries d join events e on e.id = d.event_id
      where d.app_id = $1 and d.state = 'needs_you' and d.accepted_at is null
        and exists (select 1 from apps where id = $1 and rejection_version::text = $2)
      order by e.received_at, e.id limit ${RESEND_AT_ONCE}))`, [version]);
    // A repeated click must not take the next page of the same snapshot.
    if (sent) await db.query('update apps set rejection_version = rejection_version + 1 where id = $1', [appId]);
    return sent;
  });
}

/**
 * The part of it that a search and times cover, oldest first. Never what the app accepted: section 5.6 of the spec.
 * Anything turned down after `asOf`, the newest she saw, is left alone. So no press sends an event twice, and
 * an app that keeps turning things down can't make every press fail.
 */
export function sendTheseAgain(pool: pg.Pool, workspaceId: string, appId: string, asOf: string, match: EventMatch): Promise<number> {
  return transaction(pool, async (db) => {
    if (!(await belongsTo(db, appId, workspaceId))) return 0;
    // An array is worked out once. `in (select ...)` may be worked out again for every row, while the lane is locked.
    return requeue(db, appId, `id = any(array(
        select d.id ${TURNED_DOWN} and d.last_failed_at <= $7::timestamptz order by e.received_at, e.id limit ${RESEND_AT_ONCE}))`,
      [workspaceId, ...matchValues(match), asOf]);
  });
}

/** "I've handled this", for one event that needs her or is waiting. Returns 0 if it is being sent or is settled. */
export function dismiss(pool: pg.Pool, workspaceId: string, deliveryId: string, version: string): Promise<number> {
  return transaction(pool, async (db) => {
    const { rows } = await db.query<{ app_id: string }>(
      `select d.app_id from deliveries d join apps a on a.id = d.app_id where d.id = $1 and a.workspace_id = $2`,
      [deliveryId, workspaceId],
    );
    return rows[0] ? drop(db, rows[0].app_id, `id = $2 and state in ('needs_you', 'waiting') and ${DELIVERY_VERSION} = $3`, [deliveryId, version]) : 0;
  });
}

/** The same for everything the app had turned down when she looked. `asOf` is the newest of those, as in `sendTheseAgain`. */
export function dismissAll(pool: pg.Pool, workspaceId: string, appId: string, asOf: string): Promise<number> {
  return transaction(pool, async (db) => {
    if (!(await belongsTo(db, appId, workspaceId))) return 0;
    return drop(db, appId, `state = 'needs_you' and accepted_at is null and last_failed_at <= $2::timestamptz`, [asOf]);
  });
}

/** Only events that never had an app, in the order they arrived. Serialize the choice across different target apps. */
export function backfill(pool: pg.Pool, workspaceId: string, appId: string): Promise<number> {
  return transaction(pool, async (db) => {
    await db.query('select id from workspaces where id = $1 for no key update', [workspaceId]);
    if (!(await belongsTo(db, appId, workspaceId)) || !(await lockApp(db, appId))) return 0;
    const { rowCount } = await db.query(
      // The lane sends by `created_at`. How long each has waited counts from `queued_at`, which is now.
      `insert into deliveries(event_id, app_id, delayed, created_at)
       select e.id, $2, true, e.received_at from events e where e.workspace_id = $1
         and not exists (select 1 from deliveries d where d.event_id = e.id)
       on conflict (event_id, app_id) do nothing`, [workspaceId, appId]);
    return rowCount ?? 0;
  });
}

export interface Removal {
  name: string;
  waiting: number;
  needsYou: number;
  /** Being sent at this moment. Then it isn't removed. */
  sending: number;
  removed: boolean;
}

/**
 * For an app that is gone for good. Handles what is left for it, as she would, and then closes the lane.
 * What it was sent before stays on record. Without `confirmed` it only counts. Null if there is no such app.
 */
export function removeApp(pool: pg.Pool, workspaceId: string, appId: string, confirmed: boolean): Promise<Removal | null> {
  return transaction(pool, async (db) => {
    // Saving an event takes this lock first too. So none can slip in between, and wait for ever.
    await db.query('select id from workspaces where id = $1 for no key update', [workspaceId]);
    if (!(await belongsTo(db, appId, workspaceId)) || !(await lockApp(db, appId))) return null;
    // What a worker died with is nobody's any more.
    const left = `(state in ('waiting', 'needs_you') or (state = 'sending' and lease_until < now()))`;
    const { rows } = await db.query<Omit<Removal, 'removed'>>(
      `select a.name, count(*) filter (where state in ('waiting', 'sending') and ${left})::int as waiting,
              count(*) filter (where state = 'needs_you' and accepted_at is null)::int as "needsYou",
              count(*) filter (where state = 'sending' and not ${left})::int as sending
       from apps a left join deliveries d on d.app_id = a.id where a.id = $1 group by a.id`, [appId]);
    const found = rows[0]!;
    if (!confirmed || found.sending) return { ...found, removed: false };
    await db.query(
      `update attempts t set result = 'unknown', finished_at = now() from deliveries d
       where d.id = t.delivery_id and d.app_id = $1 and t.finished_at is null`, [appId]);
    await drop(db, appId, left, []);
    // Quietly: whoever ran the command knows.
    await db.query(
      `update alerts set closed_at = coalesce(closed_at, now()), close_sent_at = coalesce(close_sent_at, now()) where app_id = $1`, [appId]);
    await db.query(
      `update apps set removed_at = now(), held_at = null, next_probe_at = null, resume_after = null where id = $1`, [appId]);
    return { ...found, removed: true };
  });
}

/** Stops waiting: probes a held app, or makes its waiting deliveries due. */
export function tryNow(pool: pg.Pool, workspaceId: string, appId: string): Promise<number> {
  return transaction(pool, async (db) => {
    if (!(await belongsTo(db, appId, workspaceId))) return 0;
    const app = await lockApp(db, appId);
    if (!app) return 0;
    if (app.told_to_wait) return 0;
    if (app.held) {
      await setNextProbe(db, appId, 0);
      return 1;
    }
    // A retry she brings forward is one she caused. A practice store counts those.
    const { rowCount } = await db.query(
      `update deliveries set next_try_at = now(), next_kind = case next_kind when 'retry' then 'resend' else next_kind end where app_id = $1 and state = 'waiting' and next_try_at > now()`, [appId]);
    return rowCount ?? 0;
  });
}

/** "Start over" in a practice store. Its address, senders and apps stay. */
export function emptyStore(pool: pg.Pool, workspaceId: string): Promise<void> {
  return transaction(pool, async (db) => {
    // Serialize resets with intake, then lock every lane in a stable order.
    await db.query('select id from workspaces where id = $1 for no key update', [workspaceId]);
    await db.query(`select id from apps where workspace_id = $1 order by id for no key update`, [workspaceId]);
    for (const table of ['events', 'alerts', 'inbox_messages']) {
      await db.query(`delete from ${table} where workspace_id = $1`, [workspaceId]);
    }
    await db.query(
      `update sources set last_good_at = null, bad_signatures = 0, bad_signature_at = null, compressed_at = null, too_large = 0, too_large_at = null
       where workspace_id = $1`, [workspaceId]);
    await db.query(
      `update apps set practice_mode = 'working', practice_until = null, held_at = null, next_probe_at = null, failures_in_a_row = 0,
         last_accepted_at = null, last_status = null, last_result = null, resume_after = null
       where workspace_id = $1 and practice_mode is not null`, [workspaceId]);
    await db.query(`update workspaces set used_events = 0, used_bytes = 0, refused_at = null, refused_why = null where id = $1`, [workspaceId]);
  });
}

// ---------------------------------------------------------------- the lock

/**
 * `for no key update` and not `for update`: saving an event briefly shares a lock on this row through
 * its foreign key. The stronger lock would let one stuck lane stop us receiving events.
 * A removed app has no lane any more. Nothing can change anything for it but a late answer.
 */
async function lockApp(db: pg.PoolClient, appId: string, evenRemoved = false): Promise<App | undefined> {
  const { rows } = await db.query<App>(
    `select id, practice_mode is not null as practice, held_at is not null as held, coalesce(extract(epoch from now() - held_at), 0)::float as held_seconds,
            coalesce(next_probe_at <= now(), false) as probe_due, coalesce(resume_after > now(), false) as told_to_wait,
            last_accepted_at, last_result, now() as now
     from apps where id = $1 and (removed_at is null or $2) for no key update`,
    [appId, evenRemoved],
  );
  return rows[0];
}

async function belongsTo(db: pg.PoolClient, appId: string, workspaceId: string): Promise<boolean> {
  const { rowCount } = await db.query(`select 1 from apps where id = $1 and workspace_id = $2`, [appId, workspaceId]);
  return rowCount === 1;
}

// ---------------------------------------------------------------- claiming

async function countInFlight(db: pg.PoolClient, appId: string): Promise<number> {
  const { rows } = await db.query<{ count: number }>(
    `select count(*)::int as count from deliveries where app_id = $1 and state = 'sending' and lease_until >= now()`, [appId]);
  return rows[0]!.count;
}

interface Chosen { id: string; next_kind: AttemptKind; size: number }

/** Due deliveries, oldest first. For a held app, whichever was tried longest ago, due or not. */
async function choose(db: pg.PoolClient, app: App, room: number): Promise<Chosen[]> {
  const abandoned = `(state = 'sending' and lease_until < now())`;
  const size = `(select e.size from events e where e.id = d.event_id) as size`;
  const { rows } = await db.query<Chosen>(
    app.held
      ? `select id, next_kind, ${size} from deliveries d where app_id = $1 and (state = 'waiting' or ${abandoned})
         order by last_tried_at nulls first, created_at, id limit $2`
      : `select id, next_kind, ${size} from deliveries d where app_id = $1 and ((state = 'waiting' and next_try_at <= now()) or ${abandoned})
         order by created_at, id limit $2`,
    [app.id, room],
  );
  return rows;
}

async function startAttempts(db: pg.PoolClient, chosen: Chosen[], probing: boolean): Promise<Claimed[]> {
  const ids = chosen.map((delivery) => delivery.id);
  // An attempt still open here belongs to a worker that stopped before hearing back.
  await db.query(`update attempts set result = 'unknown', finished_at = now() where delivery_id = any($1) and finished_at is null`, [ids]);

  const leaseToken = randomUUID();
  await db.query(
    `update deliveries set state = 'sending', lease_token = $2, lease_until = now() + make_interval(secs => $3),
       last_tried_at = now(), next_kind = 'retry'
     where id = any($1)`,
    [ids, leaseToken, LEASE_SECONDS],
  );
  const kinds = chosen.map((delivery) => (probing ? 'probe' : delivery.next_kind));
  const { rows } = await db.query(
    `with started as (
       insert into attempts (delivery_id, number, kind)
       select c.id, 1 + coalesce((select max(number) from attempts a where a.delivery_id = c.id), 0), c.kind
       from unnest($1::uuid[], $2::text[]) as c (id, kind)
       returning id, delivery_id, number, kind, started_at
     )
     select t.id as "attemptId", t.delivery_id as "deliveryId", t.number, t.kind, t.started_at as "startedAt", d.generation, d.event_id as "eventId",
            a.id as "appId", a.url, a.signing_secret as "signingSecret", s.kind as "sourceKind", e.type, e.body, e.headers
     from started t join deliveries d on d.id = t.delivery_id join apps a on a.id = d.app_id
       join events e on e.id = d.event_id join sources s on s.id = e.source_id
     order by d.created_at, d.id`,
    [ids, kinds],
  );
  return rows.map((row) => ({ ...row, leaseToken }));
}

// ---------------------------------------------------------------- finishing

/** What came back from the tries before this one, latest first. */
async function earlierAnswers(db: pg.PoolClient, claimed: Claimed): Promise<(number | null)[]> {
  const { rows } = await db.query<{ status: number | null }>(
    `select status from attempts where delivery_id = $1 and number < $2 order by number desc limit $3`,
    [claimed.deliveryId, claimed.number, CONFLICTS_TO_RETRY],
  );
  return rows.map((row) => row.status);
}

async function recordAttempt(db: pg.PoolClient, claimed: Claimed, answer: Answer, result: Result) {
  await db.query(
    `update attempts set finished_at = now(), duration_ms = $2, status = $3, result = $4, error = $5, response_start = $6 where id = $1`,
    [claimed.attemptId, Math.round(answer.durationMs), answer.status, result, clean(answer.error), answer.responseStart ?? null],
  );
}

async function markAccepted(db: pg.PoolClient, claimed: Claimed, status: number | null, resolving: boolean) {
  await db.query(
    `update deliveries set state = 'accepted', unresolved_rejection = false, dismissed_at = null, accepted_at = coalesce(accepted_at, now()), lease_token = null, lease_until = null,
       last_status = $2, last_error = null
     where id = $1`,
    [claimed.deliveryId, status],
  );
  // Finish holds the app lock. A concurrent 422 cannot slip between the check and close.
  if (resolving) await closeTurnedDown(db, claimed.appId);
}

/** Closes the alert once nothing the app turned down is left. */
async function closeTurnedDown(db: pg.PoolClient, appId: string) {
  await db.query(
    `update alerts set closed_at = now() where app_id = $1 and kind = 'turned_down' and closed_at is null
       and not exists (select from deliveries where app_id = $1 and unresolved_rejection and accepted_at is null)`,
    [appId],
  );
}

async function markTurnedDown(db: pg.PoolClient, claimed: Claimed, answer: Answer) {
  // clock_timestamp() and not now(), which is when we began waiting for the lane. So these times are in the order
  // the answers became visible, and "up to the newest one she saw" can't take in one she didn't.
  const { rows } = await db.query(
    `update deliveries set state = 'needs_you', delayed = delayed or accepted_at is null,
       unresolved_rejection = accepted_at is null, last_failed_at = clock_timestamp(), lease_token = null, lease_until = null,
       last_status = $2, last_error = null
     where id = $1 returning unresolved_rejection`,
    [claimed.deliveryId, answer.status],
  );
  if (!rows[0].unresolved_rejection) return;
  await db.query('update apps set rejection_version = rejection_version + 1 where id = $1', [claimed.appId]);
  await openAppAlert(db, claimed.appId, 'turned_down', answer.status);
}

/** Two refusals in a row raise an alert. Only a yes or a no to an event clears it: a timeout proves nothing. */
async function noteAnswer(db: pg.PoolClient, app: App, result: Result, status: number | null) {
  await db.query(`update apps set last_result = $2, last_status = $3 where id = $1`, [app.id, result, status]);
  if (result === 'accepted' || result === 'turned_down') await closeAppAlert(db, app.id, 'refusing');
  else if (result === 'refusing' && app.last_result === 'refusing') await openAppAlert(db, app.id, 'refusing', status);
}

async function waitAsAsked(db: pg.PoolClient, app: App, deliveryId: string, seconds: number) {
  await db.query(`update apps set resume_after = greatest(resume_after, now() + make_interval(secs => $2)) where id = $1`, [app.id, seconds]);
  await db.query(
    `update deliveries set state = 'waiting', lease_token = null, lease_until = null, last_status = 429, last_error = null,
       next_try_at = (select resume_after from apps where id = $2)
     where id = $1`,
    [deliveryId, app.id],
  );
  if (app.held) await db.query('update apps set next_probe_at = resume_after where id = $1', [app.id]);
}

async function noteFailure(db: pg.PoolClient, app: App, kind: AttemptKind, status: number | null) {
  const { rows } = await db.query<{ failures: number }>(
    `update apps set failures_in_a_row = failures_in_a_row + 1 where id = $1 returning failures_in_a_row as failures`, [app.id]);
  if (app.held) {
    if (kind === 'probe') await setNextProbe(db, app.id, probeWaitSeconds(app.held_seconds));
    return;
  }
  if (rows[0]!.failures >= FAILURES_TO_HOLD && (await eventsFailing(db, app)) >= EVENTS_TO_HOLD) {
    await startHold(db, app.id, status);
  }
}

/** How many different events have failed since the app last accepted one. One bad event isn't the app's fault. */
async function eventsFailing(db: pg.PoolClient, app: App): Promise<number> {
  const { rows } = await db.query<{ count: number }>(
    `select count(*)::int as count from deliveries d join apps a on a.id = d.app_id
     where d.app_id = $1 and d.state in ('waiting', 'sending') and d.last_failed_at is not null
       and (a.last_accepted_at is null or d.last_failed_at > a.last_accepted_at)`,
    [app.id],
  );
  return rows[0]!.count;
}

// ---------------------------------------------------------------- holding

async function startHold(db: pg.PoolClient, appId: string, status: number | null) {
  await db.query(
    `update apps set held_at = now(), next_probe_at = now() + make_interval(secs => $2) where id = $1`, [appId, probeWaitSeconds(0)]);
  await db.query(`update deliveries set delayed = true where app_id = $1 and accepted_at is null and state in ('waiting', 'sending')`, [appId]);
  await openAppAlert(db, appId, 'held', status);
}

async function endHold(db: pg.PoolClient, appId: string) {
  await db.query(`update apps set held_at = null, next_probe_at = null, failures_in_a_row = 0 where id = $1`, [appId]);
  // Marked again: an event can arrive while the hold is starting and miss the first marking.
  await db.query(`update deliveries set delayed = true where app_id = $1 and accepted_at is null and state in ('waiting', 'sending')`, [appId]);
  await db.query(`update deliveries set next_try_at = now(), tries = 0 where app_id = $1 and state = 'waiting'`, [appId]);
  await closeAppAlert(db, appId, 'held');
}

async function setNextProbe(db: pg.PoolClient, appId: string, seconds: number) {
  await db.query(`update apps set next_probe_at = now() + make_interval(secs => $2) where id = $1`, [appId, seconds]);
}

/** `condition` is written in this file, never by a visitor. */
async function requeue(db: pg.PoolClient, appId: string, condition: string, values: unknown[]): Promise<number> {
  const app = await lockApp(db, appId);
  if (!app) return 0;
  const { rowCount } = await db.query(
    `update deliveries set state = 'waiting', generation = generation + 1, tries = 0, queued_at = now(), next_try_at = now(), next_kind = 'resend', dismissed_at = null
     where app_id = $1 and ${condition}`,
    [appId, ...values],
  );
  if (app.held && !app.told_to_wait && rowCount) await setNextProbe(db, appId, 0);
  return rowCount ?? 0;
}

/** `condition` as for `requeue`. It must leave out what is being sent now: the app may be about to say yes. */
async function drop(db: pg.PoolClient, appId: string, condition: string, values: unknown[]): Promise<number> {
  const app = await lockApp(db, appId);
  if (!app) return 0;
  // An extra copy of something the app already has goes back to being accepted.
  const { rowCount } = await db.query(
    `update deliveries set state = case when accepted_at is null then 'dismissed' else 'accepted' end,
       dismissed_at = case when accepted_at is null then now() end, unresolved_rejection = false, lease_token = null, lease_until = null
     where app_id = $1 and ${condition}`,
    [appId, ...values],
  );
  if (!rowCount) return 0;
  await closeTurnedDown(db, appId);
  const { rowCount: left } = await db.query(`select from deliveries where app_id = $1 and state in ('waiting', 'sending') limit 1`, [appId]);
  if (left) return rowCount;
  // With nothing left for it, a refusing app is no longer her problem. No message: she just did this.
  await db.query(
    `update alerts set closed_at = now(), close_sent_at = now() where app_id = $1 and kind = 'refusing' and closed_at is null`, [appId]);
  if (app.held) {
    // The hold is over because nothing is left, not because the app came back. A closed record would say it did.
    await db.query('update apps set held_at = null, next_probe_at = null, failures_in_a_row = 0 where id = $1', [appId]);
    await db.query(`delete from alerts where app_id = $1 and kind = 'held' and closed_at is null`, [appId]);
  }
  return rowCount;
}
