import { SWRConfig } from 'swr';
import { afterEach, expect, test, vi } from 'vitest';
import { request, RequestError, retryOptions } from '@/components/live';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('polling retries transient errors but leaves permanent errors alone', () => {
  const retries = (status: number) => retryOptions.shouldRetryOnError(new RequestError(status, ''));
  for (const status of [0, 408, 425, 429, 500, 503]) expect(retries(status)).toBe(true);
  for (const status of [400, 401, 403, 404, 422]) expect(retries(status)).toBe(false);
});

test('a broken response body is retried instead of replacing live data with null', async () => {
  vi.stubGlobal('fetch', async () => new Response('{"at":'));
  await expect(request('/now')).rejects.toMatchObject({ status: 0 });
});

test('the first transient failure schedules another read within three seconds', () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const options = { retryCount: 1, dedupe: true };
  retryOptions.onErrorRetry(new RequestError(503, ''), '/now', SWRConfig.defaultValue, retry, options);
  expect(retry).not.toHaveBeenCalled();
  vi.advanceTimersByTime(3_000);
  expect(retry).toHaveBeenCalledWith(options);
});

test('after a long outage the page still asks every few seconds', () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  retryOptions.onErrorRetry(new RequestError(0, ''), '/now', SWRConfig.defaultValue, retry, { retryCount: 200, dedupe: true });
  vi.advanceTimersByTime(12_500);
  expect(retry).toHaveBeenCalledOnce();
});

test.each([
  ['12', 12],
  ['Thu, 24 Dec 2026 00:00:09 GMT', 9],
  ['invalid', 30],
] as const)('polling waits for Retry-After %s on a 429', async (header, seconds) => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', async () => new Response(null, {
    status: 429,
    headers: { 'Retry-After': header, Date: 'Thu, 24 Dec 2026 00:00:00 GMT' },
  }));
  const error = await request<never>('/now').catch((error: RequestError) => error);
  const retry = vi.fn();
  const options = { retryCount: 1, dedupe: true };
  retryOptions.onErrorRetry(error, '/now', SWRConfig.defaultValue, retry, options);
  vi.advanceTimersByTime(seconds * 1_000 - 1);
  expect(retry).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(retry).toHaveBeenCalledWith(options);
});

test('an interrupted write is never a success and does not automatically run again', async () => {
  const post = vi.fn(async (_path: string, init: RequestInit) => {
    expect(init.signal).toBeInstanceOf(AbortSignal);
    return new Response('');
  });
  vi.stubGlobal('fetch', post);
  await expect(request('/send', { method: 'POST' })).rejects.toThrow(/Refresh/);
  expect(post).toHaveBeenCalledOnce();
});
