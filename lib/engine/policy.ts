import type { Result } from '../types';

// Every number and rule from section 5 of the spec. Nothing here touches a database or a clock.

export const MAX_IN_FLIGHT = 5;
export const MAX_STARTS_PER_SECOND = 10;
export const TIMEOUT_MS = 10_000;
/** Longer than the timeout, so a lease only runs out if the worker died. */
export const LEASE_SECONDS = 30;
/** How long one query may take, or the database wait for our next one, before the connection counts as dead. */
export const DATABASE_TIMEOUT_MS = 15_000;
export const FAILURES_TO_HOLD = 3;
export const EVENTS_TO_HOLD = 2;
/** How long a healed outage and the customers it delayed stay on record. A weekend, and then some. */
export const RECORD_DAYS = 7;
export const OVERDUE_SECONDS = 30 * 60;
/** An open alert sends another message once its count is this many times what we last said... */
export const REPEAT_WHEN_TIMES = 2;
/** ...and this long after that. Also the least time between two openings of the same alert. */
export const REPEAT_AFTER_SECONDS = 60 * 60;
/** A bad release turns down one event after another. The message about it waits for the rest, so that it has the number right. */
export const TURNED_DOWN_SETTLES_SECONDS = 15;
/** How long a failing message is tried, counted from its first failure. */
export const MESSAGE_TRIED_FOR_SECONDS = 60 * 60;
/** A shorter hold heals before she could do anything, so no message tells of it. */
export const HOLD_WORTH_TELLING_SECONDS = 5 * 60;
/** How long the message about an ended hold waits for the last events before it says how many are left. */
export const HOLD_SETTLES_SECONDS = 10 * 60;
/** After this it is no news any more. Longer than the hour it may wait for an earlier one, and its hour of tries. */
export const HOLD_IS_NEWS_SECONDS = 3 * 60 * 60;
/** How often a 409 may mean "I'm still working on the copy that timed out" before it means no. */
export const CONFLICTS_TO_RETRY = 3;
/** Older events go first, so this many hold up a new one: for 100 seconds at 10 a second, longer if the app is slow. */
export const RESEND_AT_ONCE = 1_000;

const FIRST_WAITS = [5, 15, 30];
const JITTER = 0.2;
const DEFAULT_SLOW_DOWN = 30;
const LONGEST_SLOW_DOWN = 60 * 60;

/** Answers that mean the app, or whatever stands in its place, is set up wrong. 402 is a host that switched it off. */
const REFUSING = new Set([401, 402, 403, 404, 405, 410, 421]);
/** 4xx answers that say "later" and not "no". 499 is a proxy whose connection closed too soon. */
const TRY_LATER = new Set([408, 423, 425, 499]);

/** What an app's answer means. `null` is no answer at all. */
export function readAnswer(status: number | null): Result {
  if (status === null) return 'trouble';
  if (status >= 200 && status < 300) return 'accepted';
  if (status === 429) return 'slow_down';
  if (REFUSING.has(status) || (status >= 300 && status < 400)) return 'refusing';
  if (status >= 400 && status < 500 && !TRY_LATER.has(status)) return 'turned_down';
  return 'trouble';
}

/**
 * Whether a 409 now probably means the app has, or is still working on, an earlier copy of this event.
 * `earlier` holds the answers before it, latest first; null is a try that got none.
 */
export function mayHaveItAlready(earlier: (number | null)[]): boolean {
  const conflicts = earlier.findIndex((status) => status !== 409);
  return conflicts !== -1 && conflicts < CONFLICTS_TO_RETRY && earlier[conflicts] === null;
}

/** Seconds until the next try. `tries` counts failures so far, including the one just now. */
export function retryWaitSeconds(tries: number, waitedSeconds: number, random = Math.random): number {
  const wait = FIRST_WAITS[tries - 1] ?? (waitedSeconds < OVERDUE_SECONDS ? 60 : 300);
  return wait * (1 + (random() * 2 - 1) * JITTER);
}

/** Seconds between probes of a held app. */
export function probeWaitSeconds(heldSeconds: number): number {
  if (heldSeconds < 60) return 10;
  if (heldSeconds < 300) return 30;
  return 60;
}

/** "Thu, 24 Dec 2026 00:00:09 GMT", or "Thursday, 24-Dec-26 ..." as it once was. JavaScript alone also takes "-5" for a date, in 2001. */
const HTTP_DATE = /^[a-z]{3,9}, \d{1,2}[ -][a-z]{3}[ -](\d{4}|\d\d) \d\d:\d\d:\d\d (GMT|UTC|[+-]\d{4})$/i;

/** Reads `Retry-After`, which may be seconds or a date. */
export function slowDownSeconds(retryAfter: string | null, now: Date): number {
  const text = retryAfter?.trim() ?? '';
  let seconds = NaN;
  if (/^\d+(\.\d+)?$/.test(text)) seconds = Number(text);
  else if (HTTP_DATE.test(text)) seconds = (Date.parse(text) - now.getTime()) / 1000;
  if (Number.isNaN(seconds)) return DEFAULT_SLOW_DOWN;
  return Math.min(LONGEST_SLOW_DOWN, Math.max(1, Math.ceil(seconds)));
}

// Practice stores: section 12 of the spec has the reasons. An operator's workspace has none of these limits.

const MB = 1024 * 1024;
export const PRACTICE_EVENTS = 5_000;
/** One store. 100 sample events take about 0.4 MB, and one event of the largest size still fits. */
export const PRACTICE_BYTES = 5 * MB;
/** All stores together. Leaves room in a 500 MB database to finish what was accepted. */
export const ALL_PRACTICE_BYTES = 300 * MB;
/** Above this, a store nobody has visited for a day makes room for others. Otherwise it stays for a week. */
export const PRACTICE_CROWDED_BYTES = 240 * MB;
/** 80% of the event ceiling in migration 013. Tiny events can fill the slots before the byte limit. */
export const PRACTICE_CROWDED_EVENTS = 40_000;
/**
 * An office shares one address. All their stores together hold at most ten times PRACTICE_BYTES (migration 007), however
 * many there are, so 50 of those 300 MB.
 */
export const STORES_PER_VISITOR_A_DAY = 30;
/** More than any honest use. The window is short because a flood keeps everyone else out until it ends. */
export const STORES_PER_WINDOW = 100;
export const STORES_WINDOW_MINUTES = 10;
/** Tries that the buttons in a store may cause. They take space that the limits above don't count, so times 30 stores it must stay small. */
export const PRACTICE_REPEATS = 1_500;
/** How long Now goes on saying that an event was turned away for lack of room. */
export const TURNED_AWAY_SHOWN_MINUTES = 60;
/** The button that sends 100 at once. */
export const BURST_EVERY_SECONDS = 30;
/** Then a practice app works again by itself. Longer than OVERDUE_SECONDS, or nobody could see that alert. */
export const PRACTICE_MODE_MINUTES = 45;
/** Practice events the worker may be sending at once. It takes about twice this in memory, and has 1 GB. */
export const PRACTICE_BYTES_IN_FLIGHT = 64 * MB;
/** The part of it that large events may use. The rest is for ordinary ones. */
export const LARGE_PRACTICE_BYTES_IN_FLIGHT = 48 * MB;
export const LARGE_EVENT_BYTES = 100 * 1024;
