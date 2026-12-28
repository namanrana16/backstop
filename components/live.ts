'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import useSWR, { type SWRConfiguration } from 'swr';
import { slowDownSeconds } from '@/lib/engine/policy';

export class RequestError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfterMs?: number) {
    super(message);
  }
}

type RequestOptions = { method?: string; body?: unknown };

async function fetchResponse(path: string, options?: RequestOptions): Promise<Response> {
  const response = await fetch(path, {
    signal: AbortSignal.timeout((options?.method ?? 'GET') === 'GET' ? 15_000 : 65_000),
    method: options?.method ?? 'GET',
    ...(options?.body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body) }),
  }).catch(() => {
    if (options?.method && options.method !== 'GET') throw new RequestError(0, 'No answer. Refresh to check what happened before trying again.');
    throw new RequestError(0, "Can't reach Backstop. Check your connection and try again.");
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const delay = response.status === 429
      ? 1_000 * slowDownSeconds(response.headers.get('retry-after'), new Date(response.headers.get('date') ?? Date.now()))
      : undefined;
    throw new RequestError(response.status, body?.error ?? "Backstop couldn't do that. Try again in a moment.", delay);
  }
  return response;
}

export async function requestText(path: string): Promise<string> {
  const response = await fetchResponse(path);
  return response.text().catch(() => {
    throw new RequestError(0, "Couldn't read Backstop's answer. Try again in a moment.");
  });
}

export async function request<T>(path: string, options?: RequestOptions): Promise<T> {
  const response = await fetchResponse(path, options);
  const body = await response.json().catch(() => null);
  if (body === null) {
    if (options?.method && options.method !== 'GET') throw new RequestError(0, 'Answer incomplete. Refresh to check what happened before trying again.');
    throw new RequestError(0, "Couldn't read Backstop's answer. Try again in a moment.");
  }
  return body as T;
}

// SWR skips interval refresh while an error is cached, so the retry has to restart polling. Its own
// waits double up to six minutes: too long for a page someone leaves open to see when things are back.
export const retryOptions = {
  shouldRetryOnError: (error: Error) =>
    error instanceof RequestError && ([0, 408, 425, 429].includes(error.status) || error.status >= 500),
  onErrorRetry(error: Error, _key, _config, revalidate, options) {
    const asked = error instanceof RequestError ? error.retryAfterMs : undefined;
    const wait = Math.min(10_000, 1_500 * 2 ** Math.min(options.retryCount - 1, 3));
    setTimeout(revalidate, asked ?? wait * (0.75 + Math.random() / 2), options);
  },
} satisfies SWRConfiguration;

function onConnectionChange(changed: () => void) {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
}

/**
 * SWR stops asking while the browser is offline, so no request fails and no error says that the page is old.
 * The server doesn't know, and says no. React then asks again in the browser, after the first render matched.
 */
export const useOffline = () => useSyncExternalStore(onConnectionChange, () => !navigator.onLine, () => false);

/** Whether a key pressed here belongs to a field, not to our shortcuts. */
export const isTyping = (target: HTMLElement | null) =>
  target !== null && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);

/**
 * Asks again every 2 seconds while the tab is visible, and keeps the old answer on screen meanwhile.
 * `at` is the database's time now, so countdowns are right even if this computer's clock is wrong.
 */
export function useLive<T extends { at: string }>(path: string) {
  const { data, error, isLoading, mutate } = useSWR<T, RequestError>(path, (key: string) => request<T>(key), {
    refreshInterval: 2_000,
    keepPreviousData: true,
    ...retryOptions,
  });
  const offline = useOffline();
  const at = useServerTime(data?.at, offline || Boolean(error));
  return { data: data && at ? { ...data, at } : data, error, offline, isLoading, refresh: () => mutate() };
}

const LONGEST_GUESS_MS = 5_000;

/**
 * Moves forward between answers, but never far. In a hidden tab, or when the server is out of reach,
 * we don't know what happened since, and must not claim that anything is late.
 */
function useServerTime(at: string | undefined, frozen: boolean): string | undefined {
  const [received, setReceived] = useState({ at, when: 0 });
  const [now, setNow] = useState(0);
  if (at !== received.at) setReceived({ at, when: performance.now() });
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), 500);
    return () => clearInterval(timer);
  }, []);
  if (!at || frozen) return at;
  return new Date(Date.parse(at) + Math.min(LONGEST_GUESS_MS, Math.max(0, now - received.when))).toISOString();
}

/**
 * The button may stay until the worker has sent something and we asked again, so this looks for up to 15 seconds.
 * It stops as soon as the focus goes anywhere else.
 */
function followFocus(pressed: Element, changed: () => HTMLElement | null, looks = 150) {
  setTimeout(() => {
    if (pressed.isConnected) {
      if (looks > 0 && document.activeElement === pressed) followFocus(pressed, changed, looks - 1);
    } else if (document.activeElement === document.body) changed()?.focus();
  }, 100);
}

/**
 * Runs one action at a time, and holds its error until the next try. `run` answers whether it worked.
 * The button may be gone afterwards, and the keyboard focus with it. Then `changed` gets the focus: what the action changed.
 */
export function useAction<A extends unknown[]>(action: (...args: A) => Promise<unknown>, changed?: () => HTMLElement | null) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Error | null>(null);
  // "Check your connection" is old news once it is back. What the server said still holds.
  useEffect(() => {
    const forget = () => setProblem((last) => (last instanceof RequestError && last.status === 0 ? null : last));
    window.addEventListener('online', forget);
    return () => window.removeEventListener('online', forget);
  }, []);
  const run = async (...args: A): Promise<boolean> => {
    if (busy) return false;
    const pressed = document.activeElement;
    setBusy(true);
    setProblem(null);
    try {
      await action(...args);
      return true;
    } catch (failure) {
      setProblem(failure as Error);
      return false;
    } finally {
      setBusy(false);
      if (pressed && changed) followFocus(pressed, changed);
    }
  };
  return { run, busy, error: problem?.message ?? null };
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** 08:41 today, 23 Dec, 08:41 on any other day. */
export function clock(iso: string, withSeconds = false): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', ...(withSeconds ? { second: '2-digit' } : {}) });
  return sameDay(date, new Date()) ? time : `${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${time}`;
}
