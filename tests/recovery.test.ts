import { expect, test } from 'vitest';
import { backfill, claim, finish, sendAgain, sendAllAgain } from '@/lib/engine/lane';
import { sweepAlerts } from '@/lib/engine/alerts';
import { readNow, findWorkspace } from '@/lib/now';
import { describe } from '@/lib/sentence';
import { createStore, elapse, useDatabase, type Store } from './helpers';
import { answer, claimOne, deliveryOf, drain, reply, secondsAhead, sendEvent, sendEvents } from './engine-helpers';

const pool = useDatabase();
const now = async (s: Store) => readNow(pool, (await findWorkspace(pool, s.token))!);

test('a hold on optional copies never marks prompt originals late', async () => {
  const s = await createStore(pool);
  await sendEvents(pool, s, 3);
  for (const { eventId } of await drain(pool, s.orders, 200)) {
    const d = await deliveryOf(pool, eventId, s.orders);
    await sendAgain(pool, s.workspaceId, d.id, d.tried_text, true);
  }
  await drain(pool, s.orders, 503);
  expect((await now(s)).apps[0]?.heldSince).toBeTruthy();
  await elapse(pool, 120);
  await drain(pool, s.orders, 200);
  expect((await now(s)).apps[0]).toMatchObject({ heldSince: null, acceptedLate: 0, open: 0 });
});

test('an expired lease cannot replace the quoted response from the latest attempt', async () => {
  const s = await createStore(pool);
  await sendEvent(pool, s);
  const first = await claimOne(pool, s.orders);
  await elapse(pool, 31);
  await finish(pool, await claimOne(pool, s.orders), reply(422, { responseStart: Buffer.from('new') }));
  await finish(pool, first, reply(422, { responseStart: Buffer.from('old') }));
  expect((await now(s)).alerts[0]?.said).toBe('new');
});

test('an old bulk request cannot queue repeat or unseen rejections', async () => {
  const s = await createStore(pool);
  await sendEvent(pool, s);
  await drain(pool, s.orders, 422);
  const snapshot = (await now(s)).apps[0]!.rejectionVersion;
  expect(await sendAllAgain(pool, s.workspaceId, s.orders, snapshot)).toBe(1);
  await drain(pool, s.orders, 422);
  expect(await sendAllAgain(pool, s.workspaceId, s.orders, snapshot)).toBe(0);
  const second = (await now(s)).apps[0]!.rejectionVersion;
  await sendEvent(pool, s);
  await drain(pool, s.orders, 422);
  expect(await sendAllAgain(pool, s.workspaceId, s.orders, second)).toBe(0);
  expect((await now(s)).apps[0]!.needsYou).toBe(2);
});

test('an older success cannot cancel a manual retry after lease expiry', async () => {
  const s = await createStore(pool);
  await sendEvent(pool, s);
  const first = await claimOne(pool, s.orders);
  await elapse(pool, 31);
  await drain(pool, s.orders, 422);
  expect(await sendAllAgain(pool, s.workspaceId, s.orders, '1')).toBe(1);
  await finish(pool, first, reply(200));
  expect((await claimOne(pool, s.orders)).number).toBe(3);
});

test('a failed extra copy never reopens a customer, alert or bulk action', async () => {
  const s = await createStore(pool);
  const event = await sendEvent(pool, s);
  await pool.query("update events set customer_email='test@example.com' where id=$1", [event]);
  await drain(pool, s.orders, 200);
  const d = await deliveryOf(pool, event, s.orders);
  await sendAgain(pool, s.workspaceId, d.id, d.tried_text, true);
  await drain(pool, s.orders, 422);
  const v = await now(s);
  expect(v.alerts).toEqual([]);
  expect(v.followUp).toMatchObject({outstanding: 0, late: 0});
  expect(v.apps[0]).toMatchObject({ needsYou: 0, extraFailed: 1 });
  expect(describe({ ...v, workerSeenAt: v.at }, String).tone).not.toBe('needs_you');
  expect(await sendAllAgain(pool, s.workspaceId, s.orders, v.apps[0]!.rejectionVersion)).toBe(0);
});

test('one rejection is quoted with its own status after a different failure recovers', async () => {
  const s = await createStore(pool);
  await sendEvents(pool, s, 2);
  const [a,b] = await claim(pool,s.orders);
  await finish(pool,a!,reply(422, {responseStart:Buffer.from('Invalid order')}));
  await finish(pool,b!,reply(400));
  const mixed = await now(s);
  expect(mixed.alerts[0]?.status).toBeNull();
  const d = await deliveryOf(pool,b!.eventId,s.orders);
  await sendAgain(pool,s.workspaceId,d.id,d.tried_text);
  await drain(pool,s.orders,200);
  await sweepAlerts(pool);
  expect((await now(s)).alerts[0]).toMatchObject({status:422,said:'Invalid order',count:1});
});

test('shorter concurrent 429 cannot shorten the deadline', async () => {
  const s = await createStore(pool);
  await sendEvents(pool, s, 2);
  const attempts = await claim(pool,s.orders);
  await answer(pool,attempts.slice(0,1),429,'600');
  await answer(pool,attempts.slice(1),429,'1');
  expect(await secondsAhead(pool,'apps','resume_after',s.orders)).toBeGreaterThan(590);
});

test('explicit backfill covers only unrouted events and belongs to the selected store', async () => {
  const s = await createStore(pool);
  const other = await createStore(pool);
  const id = await sendEvent(pool, s);
  await pool.query('delete from deliveries where event_id=$1',[id]);
  await sendEvent(pool,s);
  const v = await now(s);
  expect(describe({...v,workerSeenAt:v.at},String).tone).toBe('needs_you');
  expect(await backfill(pool,s.workspaceId,other.orders)).toBe(0);
  expect(await backfill(pool,s.workspaceId,s.orders)).toBe(1);
  expect(await backfill(pool,s.workspaceId,s.analytics)).toBe(0);
  expect((await now(s)).unsent).toBe(0);
});
