'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import useSWRInfinite from 'swr/infinite';
import { Button } from '@/components/Button';
import { clock, request, retryOptions } from '@/components/live';
import { useStore } from '@/components/Shell';
import type { EventRow } from '@/lib/view';
import { SOURCE_NAMES, typeName } from '@/lib/words';
import { EventCopies, type Column } from './EventCopies';
import styles from './events.module.css';

interface Page {
  events: EventRow[];
  more: boolean;
}

export default function EventsPage() {
  // Reading the address needs a Suspense boundary.
  return (
    <Suspense>
      <Events />
    </Suspense>
  );
}

const STATES = [
  ['', 'All'],
  ['open', 'On the way'],
  ['needs_you', 'Needs you'],
  ['accepted', 'Accepted'],
  ['dismissed', 'Handled by you'],
  ['extra_failed', 'Failed extra copies'],
] as const;

function Events() {
  const { api, token, now } = useStore();
  const router = useRouter();
  const params = useSearchParams();
  const filter = { q: params.get('q') ?? '', app: params.get('app') ?? '', state: params.get('state') ?? '' };
  const filtered = Boolean(filter.q || filter.app || filter.state);

  const change = (changes: Partial<typeof filter>) => {
    const next = Object.entries({ ...filter, ...changes }).filter(([, value]) => value);
    router.replace(`/w/${token}/events${next.length ? `?${new URLSearchParams(next)}` : ''}`, { scroll: false });
  };

  const { data, error, size, setSize, isLoading, isValidating } = useSWRInfinite<Page, Error>(
    (index: number, previous: Page | null) => {
      if (previous && !previous.more) return null;
      const query = new URLSearchParams(Object.entries(filter).filter(([, value]) => value));
      if (previous) query.set('before', previous.events.at(-1)!.id);
      return `${api}/events?${query}`;
    },
    (path: string) => request<Page>(path),
    // New events push older ones onto the next page, so every page shown is asked for again.
    { refreshInterval: (pages) => ((pages?.length ?? 1) > 1 ? 6_000 : 2_000), revalidateAll: true, keepPreviousData: true, ...retryOptions },
  );
  useEffect(() => {
    document.title = 'Events, Backstop';
  }, []);

  const events = data?.flatMap((page) => page.events) ?? [];
  // The Events request can finish before Now learns about a newly connected app.
  const columns = new Map<string, Column>(now?.apps.map((app) => [app.id, app]));
  for (const event of events) {
    for (const { appId, app, colour } of event.deliveries) {
      if (!columns.has(appId)) columns.set(appId, { id: appId, name: app, colour });
    }
  }
  const apps = [...columns.values()];
  const more = data?.at(-1)?.more ?? false;
  return (
    <div className={styles.page}>
      <h1>Events</h1>
      <div className={styles.filters}>
        <Search value={filter.q} onChange={(q) => change({ q })} />
        <fieldset className={styles.states}>
          <legend className="visuallyHidden">State</legend>
          {/* The last two are rare, so they only take up space when there are some. */}
          {STATES.filter(([value]) => filter.state === value || (value === 'extra_failed' ? now?.apps.some((app) => app.extraFailed)
            : value === 'dismissed' ? now?.apps.some((app) => app.dismissed) : true)).map(([value, label]) => (
            <label key={label}>
              <input type="radio" name="state" checked={filter.state === value} onChange={() => change({ state: value })} />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
        <label className={styles.app}>
          <span className="visuallyHidden">App</span>
          <select value={filter.app} onChange={(event) => change({ app: event.target.value })}>
            <option value="">Every app</option>
            {apps.map((app) => (
              <option key={app.id} value={app.id}>
                {app.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error && <p role="alert">{error.message}</p>}
      {isLoading && !data && <div className={styles.blank} aria-busy="true" aria-label="Loading events">{Array.from({ length: 8 }, (_, index) => <span key={index} />)}</div>}
      {data && events.length === 0 && <Nothing search={filter.q} filtered={filtered} clear={() => router.replace(`/w/${token}/events`)} />}
      {events.length > 0 && (
        <div className={styles.table}>
          <div className={`${styles.row} ${styles.names}`} aria-hidden="true">
            <span>Arrived</span>
            <span>Event</span>
            <span>Customer</span>
            <span className={styles.copies}>
              {apps.map((app) => <span key={app.id}>{app.name}</span>)}
            </span>
          </div>
          <ol className={styles.list}>
          {events.map((event) => (
            <Row key={event.id} event={event} apps={apps} href={`/w/${token}/events/${event.id}`} />
          ))}
          </ol>
        </div>
      )}
      {more && (
        <Button busy={isValidating && data?.length !== size} onClick={() => setSize(size + 1)}>
          {data?.length !== size ? 'Fetching older events' : 'Show 50 older events'}
        </Button>
      )}
    </div>
  );
}

function Search({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  // The address changed some other way, such as the back button.
  if (value !== shown) {
    setShown(value);
    setText(value);
  }
  useEffect(() => {
    if (text === value) return;
    const timer = setTimeout(() => {
      setShown(text);
      onChange(text);
    }, 250);
    return () => clearTimeout(timer);
  });
  // Someone pressed "/" on another page.
  useEffect(() => {
    if (window.location.hash === '#search') input.current?.focus();
  }, []);
  return (
    <label className={styles.search}>
      <span>Search by customer, order or event id</span>
      <input
        ref={input}
        id="search"
        type="search"
        value={text}
        autoComplete="off"
        aria-keyshortcuts="/"
        onChange={(event) => setText(event.target.value)}
      />
    </label>
  );
}

function Nothing({ search, filtered, clear }: { search: string; filtered: boolean; clear: () => void }) {
  const { openPanel } = useStore();
  if (!filtered) {
    return (
      <div className={styles.nothing}>
        <p>Nothing has arrived yet.</p>
        <button className="button primary" onClick={openPanel}>
          Send something
        </button>
      </div>
    );
  }
  return (
    <div className={styles.nothing}>
      <p>{search ? `No event matches “${search}”. Search covers customer, order and event id.` : 'No event is in this state.'}</p>
      <button className="button" onClick={clear}>
        Show all events
      </button>
    </div>
  );
}

function Row({ event, apps, href }: { event: EventRow; apps: Column[]; href: string }) {
  return (
    <li className={styles.row}>
      <time dateTime={event.receivedAt}>{clock(event.receivedAt, true)}</time>
      <div className={styles.what}>
        <Link href={href}>{typeName(event.type)}</Link>
        <span className="quiet small">{SOURCE_NAMES[event.source]}</span>
      </div>
      <div className={styles.who}>
        {event.customerName ?? event.customerEmail}
        {event.orderRef && <span className="quiet"> {event.orderRef}</span>}
      </div>
      <EventCopies apps={apps} deliveries={event.deliveries} />
    </li>
  );
}
