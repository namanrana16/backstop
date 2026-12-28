import type pg from 'pg';
import { isUnreachable } from '../lib/db';
import { sweepAlerts } from '../lib/engine/alerts';
import { appsWithWork, claim, finish, type Answer, type Claimed } from '../lib/engine/lane';
import { PracticeMemory } from '../lib/engine/memory';
import { dueMessages } from '../lib/engine/messages';
import { MAX_STARTS_PER_SECOND, PRACTICE_CROWDED_BYTES, PRACTICE_CROWDED_EVENTS } from '../lib/engine/policy';
import { send } from '../lib/engine/send';

const TICK_MS = 1_000;
/** After so long with nothing to deliver, alerts and messages are looked at less often. Deliveries never are. */
const QUIET_AFTER_MS = 60_000;
const QUIET_LOOK_MS = 5_000;
const LONGEST_PAUSE_MS = 30_000;
/** After a shorter time out of reach most senders have tried again already. Twice the longest pause, so no pause looks like one. */
const GAP_WORTH_NOTING_SECONDS = 60;
/** Longer than a request may take, shorter than Railway waits before killing us. */
const STOP_WITHIN_MS = 12_000;

/** Only practice apps have no address of their own. */
const practiceBytes = (delivery: Claimed) => (delivery.url === null ? delivery.body.length : 0);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Section 13 of the spec: one loop, once a second. */
export class Worker {
  private stopping = false;
  private readonly turns = new Map<string, Promise<void>>();
  private readonly messages = new Set<Promise<void>>();
  private choosing: Promise<void> | null = null;
  private lastHour = 0;
  private lastTurn = performance.now();
  private lastLook = -Infinity;
  private readonly memory = new PracticeMemory();

  /** When the database last answered, by a clock that only runs forward. Until it does, from our start. */
  private lastAnswer = performance.now();
  private outOfReach = false;

  constructor(
    private readonly pool: pg.Pool,
    private readonly publicUrl: string,
  ) {}

  /** Runs until `stop`. A lost database is waited out, never fatal. */
  async run(): Promise<void> {
    let pause = TICK_MS;
    while (!this.stopping) {
      try {
        await this.tick();
        pause = TICK_MS;
      } catch (error) {
        this.note(error as Error);
        pause = Math.min(pause * 2, LONGEST_PAUSE_MS);
      }
      await sleep(pause);
    }
  }

  /** Takes nothing new, and gives requests already sent a chance to be recorded. */
  async stop(): Promise<void> {
    this.stopping = true;
    await Promise.race([Promise.all([...this.turns.values(), this.choosing, ...this.messages]), sleep(STOP_WITHIN_MS)]);
  }

  /** Remembers that the database was gone, so that the next good tick can write it down. */
  note(error: Error) {
    console.error('A round of the worker failed:', error.message);
    if (isUnreachable(error)) this.outOfReach = true;
  }

  async tick(): Promise<void> {
    await this.heartbeat();
    for (const appId of await appsWithWork(this.pool)) this.startTurn(appId);
    if (this.timeToLook()) {
      await sweepAlerts(this.pool);
      this.sendMessages();
      this.lastLook = performance.now();
    }
    await this.housekeeping();
  }

  /** Most of what a round asks the database is about alerts, and a free plan counts every answer. */
  private timeToLook(): boolean {
    const now = performance.now();
    if (this.turns.size) this.lastTurn = now;
    return now - this.lastTurn < QUIET_AFTER_MS || now - this.lastLook >= QUIET_LOOK_MS;
  }

  /** Nobody waits for a message, not even the next one: an address may take 10 seconds to say nothing. */
  private sendMessages() {
    const complain = (error: Error) => console.error('Messages could not be sent:', error.message);
    this.choosing ??= dueMessages(this.pool, this.publicUrl)
      .then((messages) => {
        for (const send of messages) {
          const sending: Promise<void> = send().catch(complain).finally(() => this.messages.delete(sending));
          this.messages.add(sending);
        }
      })
      .catch(complain)
      .finally(() => (this.choosing = null));
  }

  /**
   * Also writes down how long the database was out of reach, if it was: senders may have been refused, and nothing
   * could be written while it lasted. Not from before our own start, and not while another worker still reached it.
   */
  private async heartbeat(): Promise<void> {
    const silent = this.outOfReach ? (performance.now() - this.lastAnswer) / 1000 : 0;
    await this.pool.query(
      `with beat as (
         insert into worker_status (seen_at) values (now()) on conflict (only_row) do update set seen_at = now()
       )
       -- The heartbeat as it was before this statement.
       insert into gaps (from_at) select last from (
         select greatest(now() - make_interval(secs => $1), (select seen_at from worker_status)) as last) gap
       where last <= now() - make_interval(secs => $2)`,
      [silent, GAP_WORTH_NOTING_SECONDS]);
    this.lastAnswer = performance.now();
    this.outOfReach = false;
  }

  /** Not awaited by anyone: one slow app must never hold up another. */
  private startTurn(appId: string) {
    if (this.turns.has(appId)) return;
    const turn = this.turn(appId)
      .catch((error: Error) => console.error(`Turn for app ${appId} ended early:`, error.message))
      .finally(() => this.turns.delete(appId));
    this.turns.set(appId, turn);
  }

  /** Sends until nothing is due and nothing is in flight, refilling as answers arrive. */
  private async turn(appId: string): Promise<void> {
    const inFlight = new Set<Promise<void>>();
    let starts: number[] = [];
    while (!this.stopping) {
      starts = starts.filter((time) => time > performance.now() - 1_000);
      const allowed = MAX_STARTS_PER_SECOND - starts.length;
      const claimed = allowed > 0 ? await this.claim(appId, allowed) : [];
      for (const delivery of claimed) {
        starts.push(performance.now());
        const request = this.deliver(delivery).finally(() => inFlight.delete(request));
        inFlight.add(request);
      }
      if (!claimed.length && !inFlight.size && allowed > 0) return;
      const untilNextStart = allowed > 0 ? TICK_MS : Math.max(10, starts[0]! + 1_000 - performance.now());
      await Promise.race([...inFlight, sleep(untilNextStart)]);
    }
    await Promise.all(inFlight);
  }

  /** Room is taken as each event is chosen, and given back here for any that weren't claimed after all. */
  private async claim(appId: string, max: number): Promise<Claimed[]> {
    let taken = 0;
    let claimed: Claimed[] = [];
    try {
      claimed = await claim(this.pool, appId, max, (size) => {
        if (!this.memory.take(size)) return false;
        taken += size;
        return true;
      });
      return claimed;
    } finally {
      this.memory.give(taken - claimed.reduce((sum, delivery) => sum + practiceBytes(delivery), 0));
    }
  }

  private async deliver(delivery: Claimed): Promise<void> {
    try {
      await this.record(delivery, await send(delivery, this.publicUrl));
    } finally {
      this.memory.give(practiceBytes(delivery));
    }
  }

  /** The answer is worth a few tries to save: losing it means sending the event twice. */
  private async record(delivery: Claimed, answer: Answer): Promise<void> {
    for (let tries = 1; ; tries += 1) {
      try {
        return await finish(this.pool, delivery, answer);
      } catch (error) {
        console.error(`Could not record an answer (try ${tries}):`, (error as Error).message);
        if (tries === 3) return; // The lease runs out and the delivery is sent again.
        await sleep(1_000 * tries);
      }
    }
  }

  private async housekeeping(): Promise<void> {
    const now = Date.now();
    if (now - this.lastHour > 3_600_000) {
      this.lastHour = now;
      await this.pool.query(
        `delete from workspaces where practice and last_seen_at < now() - case
           when (select practice_bytes + practice_events * 4096 > $1 or practice_events > $2 from worker_status)
             then interval '24 hours' else interval '7 days' end`,
        [PRACTICE_CROWDED_BYTES, PRACTICE_CROWDED_EVENTS]);
    }
  }
}
