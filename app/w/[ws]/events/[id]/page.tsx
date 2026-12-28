'use client';

import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import useSWR from 'swr';
import { Button } from '@/components/Button';
import { clock, request, requestText, retryOptions, useAction, useLive } from '@/components/live';
import { Mark, NEVER_ACCEPTED, Stamp } from '@/components/Mark';
import { Question } from '@/components/Question';
import { useStore } from '@/components/Shell';
import { count, nextTryText, statusText, workerPaused } from '@/lib/sentence';
import type { AttemptView, DeliveryView, EventView } from '@/lib/view';
import { bytes, milliseconds, SOURCE_NAMES, typeName } from '@/lib/words';
import { ExtraCopy } from '../EventCopies';
import styles from './event.module.css';
import { PayloadPreview } from './PayloadPreview';

export default function EventPage() {
  return <Suspense><EventDetail /></Suspense>;
}

function EventDetail() {
  const filters = useSearchParams().toString();
  const { id } = useParams<{ id: string }>();
  const { api, token } = useStore();
  const { data: event, error, refresh } = useLive<EventView>(`${api}/events/${id}`);
  const title = event && [typeName(event.type), event.customerName && `from ${event.customerName}`].filter(Boolean).join(' ');
  useEffect(() => {
    if (title) document.title = `${title}, Backstop`;
  }, [title]);

  const back = <Link href={`/w/${token}/events${filters ? `?${filters}` : ''}`}>{filters ? 'Back to results' : 'All events'}</Link>;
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
      {error && <p role="alert">{error.message}</p>}
      <header>
        <h1 className="threeLines">
          {typeName(event.type)}{event.customerName && <> from <bdi>{event.customerName}</bdi></>}
        </h1>
        <p className={styles.facts}>
          {event.orderRef && <span>Order <bdi>{event.orderRef}</bdi></span>}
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
          <Copy key={delivery.id} eventId={event.id} delivery={delivery} at={event.at} refresh={refresh} />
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

function Copy({ eventId, delivery, at, refresh }: { eventId: string; delivery: DeliveryView; at: string; refresh: () => Promise<unknown> }) {
  const { api, now, refresh: refreshNow } = useStore();
  const paused = now && workerPaused(now);
  const app = now?.apps.find(({ id }) => id === delivery.appId);
  // Where the keyboard goes when a button has done its work and is gone.
  const head = useRef<HTMLDivElement>(null);
  const resendDisabled = !now || paused;
  // A question is about what she saw. If the delivery moves on, it goes away.
  const seen = delivery.version;
  const [question, setQuestion] = useState<{ about: 'send' | 'dismiss'; seen: string } | null>(null);
  const asking = question?.seen === seen ? question.about : null;
  const openers = { send: useRef<HTMLButtonElement>(null), dismiss: useRef<HTMLButtonElement>(null) };
  const leave = (about: 'send' | 'dismiss') => {
    setQuestion(null);
    // The button is back only after this render.
    requestAnimationFrame(() => openers[about].current?.focus());
  };
  const send = useAction(async (confirmed: boolean) => {
    setQuestion(null);
    const body = { version: seen, ...(confirmed && { confirmDuplicate: true }) };
    const { sent } = await request<{ sent: number }>(`${api}/deliveries/${delivery.id}/send-again`, { method: 'POST', body });
    await refresh();
    if (!sent) throw new Error('This delivery changed. Check the latest try before sending again.');
  }, () => head.current);
  const dismiss = useAction(async () => {
    setQuestion(null);
    const { dismissed } = await request<{ dismissed: number }>(`${api}/deliveries/${delivery.id}/dismiss`, { method: 'POST', body: { version: seen } });
    await refresh();
    if (!dismissed) throw new Error('This delivery changed. Check the latest try before marking it handled.');
  }, () => head.current);
  const tryNow = useAction(async () => {
    await request(`${api}/apps/${delivery.appId}/try-now`, { method: 'POST' });
    await Promise.all([refresh(), refreshNow()]);
  }, () => head.current);
  // A removed app can be sent nothing any more.
  const canResend = !delivery.removed && (delivery.state === 'accepted' || delivery.state === 'needs_you' || delivery.state === 'dismissed');
  const canDismiss = delivery.state === 'needs_you' || delivery.state === 'waiting';
  return (
    <section className={styles.copy} data-colour={delivery.colour} aria-label={delivery.app}>
      <div className={styles.copyHead} ref={head} tabIndex={-1}>
        <h2>{delivery.app}</h2>
        {delivery.acceptedAt ? <Stamp>Accepted {clock(delivery.acceptedAt)}</Stamp> : <Mark state={delivery.state}>{delivery.removed ? NEVER_ACCEPTED : undefined}</Mark>}
      </div>
      {delivery.acceptedAt && <ExtraCopy state={delivery.state} />}
      {delivery.removed && <p>{delivery.app} was removed from this workspace. Nothing more is sent to it.</p>}
      {!delivery.removed && delivery.state === 'dismissed' && delivery.dismissedAt && <p>You said you handled this at {clock(delivery.dismissedAt)}, so we stopped sending it.</p>}
      {delivery.state === 'waiting' && (
        <p>
          {paused ? 'Saved here until we are sending again.' : delivery.held
            ? `${delivery.app} is on hold, so this waits its turn. ${nextTryText({ nextTry: delivery.nextTry, sending: 0, heldSince: 'held' }, at)}`
            : nextTryText({ nextTry: delivery.nextTry, sending: 0, heldSince: null }, at)}
        </p>
      )}
      <Timeline eventId={eventId} delivery={delivery} />
      {canResend && paused && <p>You can send it again once we are sending.</p>}
      {!asking && (canResend || canDismiss) && (
        <div className={styles.ask}>
          {canResend && (
            <Button
              ref={openers.send} primary={delivery.state === 'needs_you' && !delivery.acceptedAt} disabled={resendDisabled} busy={send.busy}
              onClick={() => (delivery.acceptedAt ? setQuestion({ about: 'send', seen }) : send.run(false))}
            >
              {send.busy ? 'Queuing' : 'Send again'}
            </Button>
          )}
          {delivery.state === 'waiting' && app && !paused && (
            <Button disabled={app.rateLimited} busy={tryNow.busy || app.sending > 0} onClick={() => tryNow.run()}>
              Try {app.name} now
            </Button>
          )}
          {canDismiss && (
            <Button ref={openers.dismiss} busy={dismiss.busy} onClick={() => setQuestion({ about: 'dismiss', seen })}>
              {dismiss.busy ? 'Saving' : delivery.acceptedAt ? 'Forget the extra copy' : "I've handled this"}
            </Button>
          )}
        </div>
      )}
      {asking === 'dismiss' && (
        <Question
          className={styles.ask} label="Handled?" busy={dismiss.busy} onYes={dismiss.run} onNo={() => leave('dismiss')}
          yes={delivery.acceptedAt ? 'Forget it' : "Yes, it's handled"} no="Not yet"
        >
          {delivery.acceptedAt
            ? `We'll stop sending the extra copy. ${delivery.app} keeps the one it accepted.`
            : `We'll stop sending this to ${delivery.app} and take it off your lists. Every try stays here, and you can still send it again.`}
        </Question>
      )}
      {asking === 'send' && (
        <Question
          className={styles.ask} label="Send again?" disabled={resendDisabled} busy={send.busy} onYes={() => send.run(true)} onNo={() => leave('send')}
          yes="Send it anyway" no="Leave it"
        >
          {delivery.app} already accepted this. It may act on it twice.
        </Question>
      )}
      {(send.error ?? dismiss.error ?? tryNow.error) && <p role="alert">{send.error ?? dismiss.error ?? tryNow.error}</p>}
    </section>
  );
}

const SHOWN = 5;

/** Older pages stay anchored to a try number even as live attempts arrive. */
function Timeline({ eventId, delivery }: { eventId: string; delivery: DeliveryView }) {
  const { api } = useStore();
  const { attempts, tries: total } = delivery;
  const [expanded, setExpanded] = useState(false);
  const [before, setBefore] = useState<number | null>(null);
  const path = `${api}/events/${eventId}/attempts?delivery=${delivery.id}&before=${before}`;
  const { data, error, isLoading } = useSWR<AttemptView[], Error>(
    before === null ? null : path, (key: string) => request<AttemptView[]>(key), retryOptions,
  );
  if (!attempts.length) return <p>Not tried yet.</p>;
  const page = before === null ? attempts : data;
  const first = page?.[0]?.number;
  const last = page?.at(-1)?.number;
  const hidden = expanded ? 0 : Math.max(0, attempts.length - SHOWN);
  const newer = last && last + attempts.length < total ? last + attempts.length + 1 : null;
  return (
    <ol className={styles.timeline}>
      {hidden > 0 && (
        <li className={styles.hidden}>
          <button className={styles.showAll} onClick={() => setExpanded(true)}>
            Show {count(hidden, 'earlier try', 'earlier tries')} {total > attempts.length && `(${total} total)`}
          </button>
        </li>
      )}
      {expanded && total > attempts.length && (
        <li className={styles.hidden}>
          {isLoading && <p role="status">Fetching tries.</p>}
          {error && <p role="alert">{error.message}</p>}
          {first && last && <p role="status">Showing {first === last ? `try ${first}` : `tries ${first}–${last}`} of {total}.</p>}
          {first && first > 1 && <button className={styles.showAll} onClick={() => setBefore(first)}>Show earlier tries</button>}
          {before !== null && newer && <button className={styles.showAll} onClick={() => setBefore(newer)}>Show newer tries</button>}
          {before !== null && <button className={styles.showAll} onClick={() => setBefore(null)}>Show latest tries</button>}
        </li>
      )}
      {page?.slice(hidden).map((attempt) => (
        <li key={attempt.number}>
          <time dateTime={attempt.startedAt}>{clock(attempt.startedAt, true)}</time>
          <div>
            <p className={styles.result}>{outcome(attempt)}</p>
            <p className="small">{how(attempt)}</p>
            {attempt.response && <div><span className="quiet small">Response · up to 2 KB</span><code className={styles.response}>{attempt.response}</code></div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function outcome({ result, status, error }: AttemptView): string {
  if (result === null) return 'Waiting for an answer';
  if (result === 'unknown') return 'We stopped before hearing back';
  if (status === null) return error ?? 'No answer';
  return statusText(status);
}

const KINDS: Record<AttemptView['kind'], string> = {
  first: 'First try',
  retry: 'Tried again',
  probe: 'Checked whether the app was back',
  resend: 'Sent again by hand',
};

function how({ kind, durationMs, result, status }: AttemptView): string {
  const meaning = result === 'slow_down' ? '. It asked us to wait'
    : result === 'turned_down' ? '. It read the event and said no'
    // The only 409 that counts as trouble follows a try with no answer.
    : result === 'trouble' && status === 409 ? '. It may still be working on the try before, so we ask again' : '';
  return `${KINDS[kind]}${durationMs === null ? '' : `, ${milliseconds(durationMs)}`}${meaning}`;
}

function Payload({ event }: { event: EventView }) {
  const { api } = useStore();
  const [open, setOpen] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [copied, setCopied] = useState(false);
  // Up to 4 MB, and it never changes: fetched once, and only if someone looks.
  const { data: body, error } = useSWR<string, Error>(open ? `${api}/events/${event.id}/body` : null, requestText, {
    ...retryOptions,
    revalidateOnFocus: false,
    revalidateIfStale: false,
  });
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
            <Button onClick={copy.run}>{copied ? 'Copied' : 'Copy as text'}</Button>
            <a href={`${api}/events/${event.id}/body`} download={`${event.id}.bin`}>Download original</a>
            <label>
              <input type="checkbox" checked={wrap} onChange={() => setWrap(!wrap)} /> Wrap long lines
            </label>
            {copy.error && <p role="alert">{copy.error}</p>}
          </div>
          <PayloadPreview body={body} wrap={wrap} />
        </>
      )}
    </details>
  );
}
