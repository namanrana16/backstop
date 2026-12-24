import { describe, expect, test } from 'vitest';
import { probeWaitSeconds, readAnswer, retryWaitSeconds, slowDownSeconds } from '@/lib/engine/policy';

describe('reading an answer', () => {
  test.each([200, 201, 202, 204, 299])('%i means accepted', (status) => {
    expect(readAnswer(status)).toBe('accepted');
  });
  test('429 means slow down', () => {
    expect(readAnswer(429)).toBe('slow_down');
  });
  test.each([400, 409, 413, 415, 422, 406, 411, 418, 451])('%i means turned down', (status) => {
    expect(readAnswer(status)).toBe('turned_down');
  });
  test.each([401, 402, 403, 404, 405, 410, 421, 300, 301, 302, 303, 304, 307, 308])('%i means refusing', (status) => {
    expect(readAnswer(status)).toBe('refusing');
  });
  test.each([500, 501, 502, 503, 504, 599, 408, 423, 425, 499])('%i means trouble', (status) => {
    expect(readAnswer(status)).toBe('trouble');
  });
  test('no answer at all means trouble', () => {
    expect(readAnswer(null)).toBe('trouble');
  });
});

describe('waiting before trying again', () => {
  const middle = () => 0.5;

  test.each([[1, 5], [2, 15], [3, 30], [4, 60], [5, 60], [500, 60]])('after failure %i it waits %i s', (tries, wait) => {
    expect(retryWaitSeconds(tries, 100, middle)).toBeCloseTo(wait);
  });

  // SPEC: only later tries are checked around 30 minutes. The spec does not say whether an old event
  // whose tries went back to 0 starts again at 5 s or waits 5 minutes.
  test('it waits 60 s until the event has waited 30 minutes, then 5 minutes', () => {
    expect(retryWaitSeconds(10, 1799, middle)).toBeCloseTo(60);
    expect(retryWaitSeconds(10, 1801, middle)).toBeCloseTo(300);
  });

  test('there is no last try', () => {
    expect(retryWaitSeconds(100_000, 30 * 86_400, middle)).toBeCloseTo(300);
  });

  test.each([[1, 0, 5], [4, 100, 60], [20, 4000, 300]])('each wait moves by up to 20%% either way (try %i)', (tries, waited, base) => {
    expect(retryWaitSeconds(tries, waited, () => 0)).toBeCloseTo(base * 0.8, 1);
    expect(retryWaitSeconds(tries, waited, () => 0.999999)).toBeCloseTo(base * 1.2, 1);
  });

  test('left to itself the wait is random but stays within 20%', () => {
    const waits = Array.from({ length: 200 }, () => retryWaitSeconds(4, 100));
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(48);
    expect(Math.max(...waits)).toBeLessThanOrEqual(72);
    expect(new Set(waits).size).toBeGreaterThan(1);
  });
});

describe('waiting between probes', () => {
  // SPEC: exactly 60 s and 300 s are left open; only either side of them is checked.
  test.each([[0, 10], [59, 10], [61, 30], [299, 30], [301, 60], [86_400, 60]])('held for %i s, the next probe is in %i s', (held, wait) => {
    expect(probeWaitSeconds(held)).toBe(wait);
  });
});

describe('being told to slow down', () => {
  const now = new Date('2026-03-10T12:00:00Z');
  const later = (seconds: number) => new Date(now.getTime() + seconds * 1000).toUTCString();

  test('without Retry-After it waits 30 s', () => {
    expect(slowDownSeconds(null, now)).toBe(30);
  });
  test('it obeys a number of seconds', () => {
    expect(slowDownSeconds('7', now)).toBe(7);
    expect(slowDownSeconds('120', now)).toBe(120);
  });
  test('it obeys a date', () => {
    expect(slowDownSeconds(later(90), now)).toBe(90);
  });
  test.each([['1.5', 2], ['120.5', 121], ['0.2', 1], ['0', 1], [' 30 ', 30]])('it rounds %j up to %i s', (header, seconds) => {
    expect(slowDownSeconds(header, now)).toBe(seconds);
  });
  // JavaScript reads each of these as a date long ago, which would mean 1 s.
  test.each(['-5', '-1.5', '+5', '1,5', '1.2.3', '5 6', '2001-01-05', 'Mon -5', 'Sun, 5', 'monday 1', 'satisfy 3', 'Tue Mar 10 12:02:00 2026'])('%j is neither seconds nor a date, so 30 s', (header) => {
    expect(slowDownSeconds(header, now)).toBe(30);
  });
  test('the old way HTTP wrote a date is read too', () => {
    for (const date of ['Tue, 10 Mar 2026 12:01:30 GMT', 'Tuesday, 10-Mar-26 12:01:30 GMT']) expect(slowDownSeconds(date, now)).toBe(90);
  });
  test('it never waits more than an hour', () => {
    expect(slowDownSeconds('3599', now)).toBe(3599);
    expect(slowDownSeconds('3601', now)).toBe(3600);
    expect(slowDownSeconds('86400', now)).toBe(3600);
    expect(slowDownSeconds(later(86_400), now)).toBe(3600);
  });
  // SPEC: an unreadable value counts as no Retry-After; a date already past may give anything from 0 to 30.
  test('an unreadable or past Retry-After does not give a strange wait', () => {
    expect(slowDownSeconds('soon', now)).toBe(30);
    const past = slowDownSeconds(later(-600), now);
    expect(past).toBeGreaterThanOrEqual(0);
    expect(past).toBeLessThanOrEqual(30);
  });
});
