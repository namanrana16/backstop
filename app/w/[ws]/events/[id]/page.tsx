'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import useSWR from 'swr';
import { Button } from '@/components/Button';
import { clock, request, useAction, useLive } from '@/components/live';
import { Mark, Stamp } from '@/components/Mark';
import { useStore } from '@/components/Shell';
import { count, nextTryText, statusText } from '@/lib/sentence';
import type { AttemptView, DeliveryView, EventView } from '@/lib/view';
import { bytes, milliseconds, SOURCE_NAMES, typeName } from '@/lib/words';
import styles from './event.module.css';

export default function EventPage() {
  const { id } = useParams<{ id: string }>();
  const { api, token } = useStore();
  const { data: event, error, refresh } = useLive<EventView>(`${api}/events/${id}`);
  const title = event && [typeName(event.type), event.customerName && `from ${event.customerName}`].filter(Boolean).join(' ');
  useEffect(() => {
    if (title) document.title = `${title}, Backstop`;
  }, [title]);

  const back = <Link href={`/w/${token}/events`}>All events</Link>;
  if (error?.status === 404) {
    return (
      <div className={styles.page}>
        {back}
        <h1>There is no such event here.</h1>
        <p>It may have been deleted when the store was emptied.</p>
      </div>
    );
  }
  if (!event) return <div className={styles.page} aria-busy="true">{back}{error && <p role="alert">{error.message}</p>}<div className={styles.blank} /></div>;

  return (
    <div className={styles.page}>
      {back}
      <header>
        <h1>{title}</h1>
        <p className={styles.facts}>
          {event.orderRef && <span>Order {event.orderRef}</span>}
          {event.customerEmail && <span>{event.customerEmail}</span>}
          <span>
            Arrived from {SOURCE_NAMES[event.source]} at {clock(event.receivedAt, true)}
          </span>
        </p>
        {event.repeats > 0 && (
          <p>
            {SOURCE_NAMES[event.source]} sent this {event.repeats === 1 ? 'twice' : `${event.repeats + 1} times`}. We kept one.
          </p>
        )}
      </header>
      {event.deliveries.length === 0 && <p>This event was not sent to any app: there were none when it arrived.</p>}
      <div className={styles.copies}>
        {event.deliveries.map((delivery) => (
          <Copy key={delivery.id} delivery={delivery} at={event.at} refresh={refresh} />
        ))}
      </div>
      <Payload event={event} />
      <details className={styles.details}>
        <summary>Headers and ids</summary>
        <dl className={styles.headers}>
          {Object.entries({ ...event.headers, type: event.type, 'our webhook-id': event.id }).map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}

function Copy({ delivery, at, refresh }: { delivery: DeliveryView; at: string; refresh: () => Promise<unknown> }) {
  const { api } = useStore();
  const [asking, setAsking] = useState(false);
  const send = useAction(async () => {
    setAsking(false);
    await request(`${api}/deliveries/${delivery.id}/send-again`, { method: 'POST', body: { lastTriedAt: delivery.lastTriedAt } });
    await refresh();
  });
  const accepted = delivery.state === 'accepted';
  return (
    <section className={styles.copy} data-colour={delivery.colour} aria-label={delivery.app}>
      <div className={styles.copyHead}>
        <h2>{delivery.app}</h2>
        {accepted && delivery.acceptedAt ? <Stamp>Accepted {clock(delivery.acceptedAt)}</Stamp> : <Mark state={delivery.state} />}
      </div>
      {delivery.state === 'waiting' && (
        <p>
          {delivery.held
            ? `${delivery.app} is on hold, so this waits its turn. ${nextTryText({ nextTry: delivery.nextTry, sending: 0, heldSince: 'held' }, at)}`
            : nextTryText({ nextTry: delivery.nextTry, sending: 0, heldSince: null }, at)}
        </p>
      )}
      <Timeline attempts={delivery.attempts} total={delivery.tries} />
      {delivery.state === 'needs_you' && (
        <Button primary busy={send.busy} onClick={send.run}>
          Send it again
        </Button>
      )}
      {accepted && !asking && (
        <Button busy={send.busy} onClick={() => setAsking(true)}>
          Send again
        </Button>
      )}
      {accepted && asking && (
        <div className={styles.ask} role="group" aria-label="Send again?">
          <p>{delivery.app} already accepted this. It may act on it twice.</p>
          <Button primary autoFocus onClick={send.run}>
            Send it anyway
          </Button>
          <Button onClick={() => setAsking(false)}>Leave it</Button>
        </div>
      )}
      {send.error && <p role="alert">{send.error}</p>}
    </section>
  );
}

const SHOWN = 5;

/** `total` can be more than we fetched: an app that is down for a day is tried over a thousand times. */
function Timeline({ attempts, total }: { attempts: AttemptView[]; total: number }) {
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(0, attempts.length - SHOWN);
  if (!attempts.length) return <p>Not tried yet.</p>;
  return (
    <ol className={styles.timeline}>
      {all && total > attempts.length && (
        <li className={styles.hidden}>Tried {total.toLocaleString('en')} times. These are the last {attempts.length}.</li>
      )}
      {hidden > 0 && (
        <li className={styles.hidden}>
          <button className={styles.showAll} onClick={() => setAll(true)}>
            Show {count(total - SHOWN, 'earlier try', 'earlier tries')}
          </button>
        </li>
      )}
      {attempts.slice(hidden).map((attempt) => (
        <li key={attempt.number}>
          <time dateTime={attempt.startedAt}>{clock(attempt.startedAt, true)}</time>
          <div>
            <p className={styles.result}>{outcome(attempt)}</p>
            <p className="small">{how(attempt)}</p>
            {attempt.response && <code className={styles.response}>{attempt.response}</code>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function outcome({ result, status, error }: AttemptView): string {
  if (result === null) return 'Waiting for an answer';
  if (result === 'unknown') return 'We stopped before hearing back. Sent again';
  if (status === null) return error ?? 'No answer';
  return statusText(status);
}

const KINDS: Record<AttemptView['kind'], string> = {
  first: 'First try',
  retry: 'Tried again',
  probe: 'Checked whether the app was back',
  resend: 'Sent again by hand',
};

function how({ kind, durationMs, result }: AttemptView): string {
  const meaning = result === 'slow_down' ? '. It asked us to wait' : result === 'turned_down' ? '. It read the event and said no' : '';
  return `${KINDS[kind]}${durationMs === null ? '' : `, ${milliseconds(durationMs)}`}${meaning}`;
}

const PRETTY_LIMIT = 300_000;

function Payload({ event }: { event: EventView }) {
  const { api } = useStore();
  const [open, setOpen] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [copied, setCopied] = useState(false);
  // Up to 4 MB, and it never changes: fetched once, and only if someone looks.
  const { data: body, error } = useSWR<string, Error>(open ? `${api}/events/${event.id}/body` : null, fetchText, { revalidateOnFocus: false, revalidateIfStale: false });
  const shown = useMemo(() => (body === undefined ? '' : pretty(body)), [body]);
  const copy = useAction(async () => {
    await navigator.clipboard.writeText(body ?? '').catch(() => {
      throw new Error("Your browser didn't allow copying.");
    });
    setCopied(true);
    setTimeout(() => setCopied(false), 2_000);
  });
  return (
    <details className={styles.details} onToggle={(toggle) => setOpen(toggle.currentTarget.open)}>
      <summary>
        What {SOURCE_NAMES[event.source]} sent, {bytes(event.size)}
      </summary>
      {error && <p role="alert">{error.message}</p>}
      {body === undefined && !error && <p aria-busy="true">Fetching it.</p>}
      {body !== undefined && (
        <>
          <div className={styles.tools}>
            <Button onClick={copy.run}>{copied ? 'Copied' : 'Copy the original'}</Button>
            <label>
              <input type="checkbox" checked={wrap} onChange={() => setWrap(!wrap)} /> Wrap long lines
            </label>
            {copy.error && <p role="alert">{copy.error}</p>}
          </div>
          <pre className={wrap ? styles.wrapped : undefined} tabIndex={0} aria-label="Payload">
            {shown.slice(0, PRETTY_LIMIT)}
          </pre>
          {shown.length > PRETTY_LIMIT && <p>That is the start. &ldquo;Copy the original&rdquo; gives you all of it.</p>}
        </>
      )}
    </details>
  );
}

async function fetchText(path: string): Promise<string> {
  const response = await fetch(path);
  if (!response.ok) throw new Error("We couldn't fetch this. Close it and open it again.");
  return response.text();
}

function pretty(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body || 'The body was empty.';
  }
}
