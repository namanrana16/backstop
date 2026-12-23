import type pg from 'pg';
import { sweepAlerts } from '../lib/engine/alerts';
import { appsWithWork, claim, finish, type Answer, type Claimed } from '../lib/engine/lane';
import { sendMessages } from '../lib/engine/messages';
import { MAX_STARTS_PER_SECOND } from '../lib/engine/policy';
import { send } from '../lib/engine/send';

const TICK_MS = 1_000;
const LONGEST_PAUSE_MS = 30_000;
/** Longer than a request may take, shorter than Railway waits before killing us. */
const STOP_WITHIN_MS = 12_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Section 13 of the spec: one loop, once a second. */
export class Worker {
  private stopping = false;
  private readonly turns = new Map<string, Promise<void>>();
  private messages: Promise<void> | null = null;
  private lastMinute = 0;
  private lastHour = 0;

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
        console.error('The worker could not reach the database:', (error as Error).message);
        pause = Math.min(pause * 2, LONGEST_PAUSE_MS);
      }
      await sleep(pause);
    }
  }

  /** Takes nothing new, and gives requests already sent a chance to be recorded. */
  async stop(): Promise<void> {
    this.stopping = true;
    await Promise.race([Promise.all([...this.turns.values(), this.messages]), sleep(STOP_WITHIN_MS)]);
  }

  async tick(): Promise<void> {
    await this.pool.query(
      `insert into worker_status (seen_at) values (now()) on conflict (only_row) do update set seen_at = now()`);
    for (const appId of await appsWithWork(this.pool)) this.startTurn(appId);
    await sweepAlerts(this.pool);
    this.messages ??= sendMessages(this.pool, this.publicUrl)
      .catch((error: Error) => console.error('Messages could not be sent:', error.message))
      .finally(() => (this.messages = null));
    await this.housekeeping();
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
      const claimed = allowed > 0 ? await claim(this.pool, appId, allowed) : [];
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

  private async deliver(delivery: Claimed): Promise<void> {
    await this.record(delivery, await send(delivery, this.publicUrl));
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
    if (now - this.lastMinute > 60_000) {
      this.lastMinute = now;
      await this.pool.query(
        `update worker_status set practice_bytes = (select coalesce(sum(used_bytes), 0) from workspaces where practice)`);
    }
    if (now - this.lastHour > 3_600_000) {
      this.lastHour = now;
      await this.pool.query(`delete from workspaces where practice and last_seen_at < now() - interval '7 days'`);
    }
  }
}
