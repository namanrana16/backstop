'use client';

import { useEffect, useState } from 'react';
import useSWR from 'swr';

export class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function request<T>(path: string, options?: { method?: string; body?: unknown }): Promise<T> {
  const response = await fetch(path, {
    method: options?.method ?? 'GET',
    ...(options?.body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body) }),
  }).catch(() => {
    throw new RequestError(0, "Can't reach Backstop. Check your connection and try again.");
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new RequestError(response.status, body?.error ?? "Backstop couldn't do that. Try again in a moment.");
  return body as T;
}

/**
 * Asks again every 2 seconds while the tab is visible, and keeps the old answer on screen meanwhile.
 * `at` is the database's time now, so countdowns are right even if this computer's clock is wrong.
 */
export function useLive<T extends { at: string }>(path: string) {
  const { data, error, isLoading, mutate } = useSWR<T, RequestError>(path, (key: string) => request<T>(key), {
    refreshInterval: 2_000,
    keepPreviousData: true,
    shouldRetryOnError: false, // The interval already asks again.
  });
  const at = useServerTime(data?.at, Boolean(error));
  return { data: data && at ? { ...data, at } : data, error, isLoading, refresh: () => mutate() };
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

/** Runs one action at a time, and holds its error until the next try. */
export function useAction<A extends unknown[]>(action: (...args: A) => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (...args: A) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action(...args);
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { run, busy, error };
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** 08:41 today, 23 Dec, 08:41 on any other day. */
export function clock(iso: string, withSeconds = false): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', ...(withSeconds ? { second: '2-digit' } : {}) });
  return sameDay(date, new Date()) ? time : `${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${time}`;
}
