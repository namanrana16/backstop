'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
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
          {Object.entries({ 'webhook-id': event.id, type: event.type, ...event.headers }).map(([name, value]) => (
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
          {delivery.held && 'On hold until the app answers. '}
          {delivery.held ? nextTryText({ nextTry: delivery.nextTry, sending: 0 }, at).replace('Next try', 'Next check') : nextTryText({ nextTry: delivery.nextTry, sending: 0 }, at)}
        </p>
      )}
      <Timeline attempts={delivery.attempts} />
      {delivery.state === 'needs_you' && (
        <button className="button primary" disabled={send.busy} onClick={send.run}>
          Send it again
        </button>
      )}
      {accepted && !asking && (
        <button className="button" disabled={send.busy} onClick={() => setAsking(true)}>
          Send again
        </button>
      )}
      {accepted && asking && (
        <div className={styles.ask} role="group" aria-label="Send again?">
          <p>{delivery.app} already accepted this. It may act on it twice.</p>
          <button className="button primary" autoFocus onClick={send.run}>
            Send it anyway
          </button>
          <button className="button" onClick={() => setAsking(false)}>
            Leave it
          </button>
        </div>
      )}
      {send.error && <p role="alert">{send.error}</p>}
    </section>
  );
}

const SHOWN = 5;

function Timeline({ attempts }: { attempts: AttemptView[] }) {
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(0, attempts.length - SHOWN);
  if (!attempts.length) return <p>Not tried yet.</p>;
  return (
    <ol className={styles.timeline} start={hidden + 1}>
      {hidden > 0 && (
        <li className={styles.hidden}>
          <button className={styles.showAll} onClick={() => setAll(true)}>
            Show {count(hidden, 'earlier try', 'earlier tries')}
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

function Payload({ event }: { event: EventView }) {
  const [wrap, setWrap] = useState(true);
  const [copied, setCopied] = useState(false);
  const copy = useAction(async () => {
    await navigator.clipboard.writeText(event.body).catch(() => {
      throw new Error("Your browser didn't allow copying.");
    });
    setCopied(true);
    setTimeout(() => setCopied(false), 2_000);
  });
  return (
    <details className={styles.details}>
      <summary>What {SOURCE_NAMES[event.source]} sent, {bytes(event.size)}</summary>
      <div className={styles.tools}>
        <button className="button" onClick={copy.run}>{copied ? 'Copied' : 'Copy the original'}</button>
        <label>
          <input type="checkbox" checked={wrap} onChange={() => setWrap(!wrap)} /> Wrap long lines
        </label>
        {copy.error && <p role="alert">{copy.error}</p>}
      </div>
      <pre className={wrap ? styles.wrapped : undefined} tabIndex={0} aria-label="Payload">{pretty(event.body)}</pre>
    </details>
  );
}

function pretty(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body || 'The body was empty.';
  }
}
