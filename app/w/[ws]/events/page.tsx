'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import useSWRInfinite from 'swr/infinite';
import { Button } from '@/components/Button';
import { clock, request, retryOptions, useAction, useOffline } from '@/components/live';
import { Name } from '@/components/Name';
import { useStore } from '@/components/Shell';
import { RECORD_DAYS, RESEND_AT_ONCE } from '@/lib/engine/policy';
import { count, workerPaused } from '@/lib/sentence';
import { fromInput, toInput } from '@/lib/time';
import type { EventRow, TurnedDown } from '@/lib/view';
import { SOURCE_NAMES, typeName } from '@/lib/words';
import { EventCopies, type Column } from './EventCopies';
import styles from './events.module.css';

interface Page {
  events: EventRow[];
  more: boolean;
  turnedDown?: TurnedDown;
  /** The request this answers. */
  path: string;
}

export default function EventsPage() {
  // Reading the address needs a Suspense boundary.
  return (
    <Suspense>
      <Events />
    </Suspense>
  );
}

const number = (value: number) => value.toLocaleString('en');

/**
 * It has to stay the same function. SWR starts its countdown again for a new one, and this page is drawn twice
 * a second, so written in place it never got to zero: the list stood still.
 */
const askAgainAfter = (pages?: Page[]) => ((pages?.length ?? 1) > 1 ? 6_000 : 2_000);

const STATES = [
  ['', 'All'],
  ['open', 'On the way'],
  ['needs_you', 'Needs you'],
  ['accepted', 'Accepted'],
  ['late', 'Accepted late'],
  ['dismissed', 'Handled by you'],
  ['extra_failed', 'Failed extra copies'],
] as const;

function Events() {
  const { api, token, now } = useStore();
  const params = useSearchParams();
  const read = (name: string) => params.get(name) ?? '';
  const filter = { q: read('q'), app: read('app'), state: read('state'), from: read('from'), to: read('to') };
  const backwards = Boolean(filter.from && filter.to) && Date.parse(filter.from) > Date.parse(filter.to);

  // From the address and not from `filter`, which is a moment behind: two quick changes would lose the first.
  const change = (changes: Partial<typeof filter>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    window.history.replaceState(null, '', `/w/${token}/events${next.size ? `?${next}` : ''}`);
  };

  const firstPage = `${api}/events?${new URLSearchParams(Object.entries(filter).filter(([, value]) => value))}`;
  const { data: pages, error, size, setSize, isLoading, isValidating, mutate } = useSWRInfinite<Page, Error>(
    (index: number, previous: Page | null) => {
      if (backwards || (previous && !previous.more)) return null;
      return previous ? `${firstPage}&before=${previous.events.at(-1)!.id}` : firstPage;
    },
    async (path: string) => ({ ...(await request<Omit<Page, 'path'>>(path)), path }),
    // New events push older ones onto the next page, so every page shown is asked for again.
    { refreshInterval: askAgainAfter, revalidateAll: true, keepPreviousData: true, ...retryOptions },
  );
  useEffect(() => {
    document.title = 'Events, Backstop';
  }, []);

  const offline = useOffline();
  // The last answer stays on screen while the next one loads, but not beside times that can't match anything,
  // nor under a filter whose own answer isn't coming.
  const stuck = pages?.[0]?.path !== firstPage && (offline || Boolean(error));
  const data = backwards || stuck ? undefined : pages;
  // Rows of the last filter may stay for a moment. A button that sends must never show the count of another filter.
  const turnedDown = data?.[0]?.path === firstPage ? data[0].turnedDown : undefined;
  const events = data?.flatMap((page) => page.events) ?? [];
  // The Events request can finish before Now learns about a newly connected app.
  const columns = new Map<string, Column>(now?.apps.map((app) => [app.id, app]));
  for (const event of events) {
    for (const { appId, app, colour } of event.deliveries) {
      if (!columns.has(appId)) columns.set(appId, { id: appId, name: app, colour });
    }
  }
  const apps = [...columns.values()];
  const chosen = columns.get(filter.app);
  const more = data?.at(-1)?.more ?? false;
  const list = useRef<HTMLOListElement>(null);
  const older = useRef<HTMLButtonElement>(null);
  // The last row when she asked for older ones. The button moves below the new rows, or is gone after the last of them,
  // and the keyboard focus with it. It goes to the first new row instead, unless she has moved on meanwhile.
  const lastBefore = useRef<string>(null);
  useEffect(() => {
    const next = events.findIndex((event) => event.id === lastBefore.current) + 1;
    if (!next || next >= events.length) return;
    lastBefore.current = null;
    if ([older.current, document.body].includes(document.activeElement as HTMLElement)) {
      list.current?.children[next]?.querySelector('a')?.focus({ preventScroll: true });
    }
  });
  return (
    <div className={styles.page}>
      <h1>Events</h1>
      <div className={styles.filters}>
        <Search value={filter.q} onChange={(q) => change({ q })} />
        <fieldset className={styles.states}>
          <legend className="visuallyHidden">State</legend>
          {/* The last three are rare, so they only take up space when there are some. */}
          {STATES.filter(([value]) => filter.state === value || (value === 'extra_failed' ? now?.apps.some((app) => app.extraFailed)
            : value === 'dismissed' ? now?.apps.some((app) => app.dismissed)
              : value === 'late' ? now?.apps.some((app) => app.acceptedLate) : true)).map(([value, label]) => (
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
        <Times from={filter.from} to={filter.to} onChange={change} />
      </div>

      {backwards && <p role="alert">“From” is later than “To”, so no event can match.</p>}
      {chosen && filter.state === 'needs_you' && (
        <SendThese key={[chosen.id, filter.q, filter.from, filter.to].join()} app={chosen} turnedDown={turnedDown} match={{ q: filter.q, from: filter.from, to: filter.to }} refresh={mutate} />
      )}
      {!filter.app && filter.state === 'needs_you' && events.length > 0 && (
        <p className={`${styles.hint} small`}>Choose an app to send these again, all at once.</p>
      )}
      {filter.state === 'late' && events.length > 0 && (
        <p className={`${styles.hint} small`}>Accepted in the last {RECORD_DAYS} days, but not straight away.</p>
      )}
      {chosen && filter.state === 'accepted' && events.length > 0 && (
        <p className={`${styles.hint} small`}>
          {chosen.name} said yes to these. We can&apos;t tell if it lost one afterwards. If it did, open that event to send it again.
        </p>
      )}

      {stuck && !error && <p role="alert">This list can&apos;t be fetched while you&apos;re offline.</p>}
      {error && <p role="alert">{error.message}</p>}
      {isLoading && !stuck && !data && <div className={styles.blank} aria-busy="true" aria-label="Loading events">{Array.from({ length: 8 }, (_, index) => <span key={index} />)}</div>}
      {data && events.length === 0 && <Nothing search={filter.q} timed={Boolean(filter.from || filter.to)} chosen={Boolean(filter.app || filter.state)} clear={(all) => change({ ...(all && { q: '' }), app: '', state: '', from: '', to: '' })} />}
      {events.length > 0 && (
        <div className={styles.table} data-many={apps.length > 3 || undefined}>
          <div className={`${styles.row} ${styles.names}`} aria-hidden="true">
            <span>Arrived</span>
            <span>Event</span>
            <span>Customer</span>
            <span className={styles.copies}>
              {apps.map((app) => <span key={app.id}>{app.name}</span>)}
            </span>
          </div>
          <ol ref={list} className={styles.list}>
          {events.map((event) => (
            <Row key={event.id} event={event} apps={apps} href={`/w/${token}/events/${event.id}${params.size ? `?${params}` : ''}`} />
          ))}
          </ol>
        </div>
      )}
      {more && (
        <Button
          ref={older}
          busy={isValidating && data?.length !== size}
          onClick={() => {
            lastBefore.current = events.at(-1)?.id ?? null;
            setSize(size + 1);
          }}
        >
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
        maxLength={200}
        type="search"
        value={text}
        autoComplete="off"
        aria-keyshortcuts="/"
        onChange={(event) => setText(event.target.value)}
      />
    </label>
  );
}

/** When the event arrived. She picks in her own time zone, and the address keeps the exact moment. */
function Times({ from, to, onChange }: { from: string; to: string; onChange: (changes: { from?: string; to?: string }) => void }) {
  return (
    <fieldset className={styles.times}>
      <legend>Arrived, in your time zone</legend>
      <Moment label="From" value={from} onChange={(value) => onChange({ from: value })} />
      <Moment label="To" value={to} onChange={(value) => onChange({ to: value })} />
      {(from || to) && <Button onClick={() => onChange({ from: '', to: '' })}>Any time</Button>}
    </fieldset>
  );
}

function Moment({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const shown = useRef('');
  // Not `value` on the input: React would wipe a date while it is half typed. This only writes changes made elsewhere.
  useEffect(() => {
    if (value === shown.current) return;
    shown.current = value;
    input.current!.value = toInput(value);
  }, [value]);
  return (
    <label>
      <span>{label}</span>
      <input
        ref={input}
        type="datetime-local"
        // A year is typed one digit at a time: 0002, 0020, 0202.
        min="2000-01-01T00:00"
        max="2999-12-31T23:59"
        onChange={({ target }) => {
          if (!target.validity.valid) return;
          shown.current = target.value && fromInput(target.value);
          onChange(shown.current);
        }}
        // A date left half typed was never used. Show the one that is.
        onBlur={({ target }) => {
          target.value = toInput(shown.current);
        }}
      />
    </label>
  );
}

interface SendTheseProps {
  app: Column;
  turnedDown?: TurnedDown;
  match: { q: string; from: string; to: string };
  refresh: () => Promise<unknown>;
}

/** Everything the filter matches that this app turned down, on all pages. Nothing it accepted. */
function SendThese({ app, turnedDown, match, refresh }: SendTheseProps) {
  const { api, now, refresh: refreshNow } = useStore();
  const [report, setReport] = useState('');
  const status = useRef<HTMLParagraphElement>(null);
  const act = useAction(async () => {
    const { sent } = await request<{ sent: number }>(`${api}/apps/${app.id}/send-these-again`, {
      method: 'POST', body: { asOf: turnedDown!.asOf, ...match },
    });
    setReport(sent ? `${count(sent, 'event')} back in line for ${app.name}.` : 'These were already sent again, or handled.');
    // The button may be gone in a moment, and the keyboard focus with it.
    status.current?.focus();
    await Promise.all([refresh(), refreshNow()]);
  });
  const waiting = turnedDown?.count ?? 0;
  return (
    <div className={styles.send}>
      {waiting > 0 && now && !workerPaused(now) && (
        <Button primary busy={act.busy} onClick={() => act.run()}>
          {waiting === 1 ? `Send it to ${app.name} again`
            : waiting > RESEND_AT_ONCE ? `Send the oldest ${number(RESEND_AT_ONCE)} of ${number(waiting)} to ${app.name} again`
              : `Send these ${waiting} to ${app.name} again`}
        </Button>
      )}
      <p ref={status} role="status" tabIndex={-1} className="small">{act.error ?? report}</p>
    </div>
  );
}

function Nothing({ search, timed, chosen, clear }: { search: string; timed: boolean; chosen: boolean; clear: (searchToo: boolean) => void }) {
  const { openPanel } = useStore();
  const narrowed = timed || chosen;
  if (!search && !narrowed) {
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
      <p>
        {search && narrowed ? `No event matches “${search}” with these filters. It may be here without them.`
          : search ? `No event matches “${search}”. Search covers customer, order and event id.`
          : timed ? 'Nothing that arrived in that time matches.' : 'No event is in this state.'}
      </p>
      <button className="button" onClick={() => clear(!(search && narrowed))}>
        {search && narrowed ? 'Search all events' : 'Show all events'}
      </button>
    </div>
  );
}

function Row({ event, apps, href }: { event: EventRow; apps: Column[]; href: string }) {
  return (
    <li className={styles.row}>
      <time dateTime={event.receivedAt}>{clock(event.receivedAt, true)}</time>
      <div className={styles.what}>
        <Link href={href}><Name>{typeName(event.type)}</Name></Link>
        <span className="quiet small">{SOURCE_NAMES[event.source]}</span>
      </div>
      <div className={styles.who}>
        {event.customerName ? <Name>{event.customerName}</Name> : event.customerEmail && <span>{event.customerEmail}</span>}
        {event.orderRef && <bdi className="quiet">{event.orderRef}</bdi>}
      </div>
      <EventCopies apps={apps} deliveries={event.deliveries} />
    </li>
  );
}
