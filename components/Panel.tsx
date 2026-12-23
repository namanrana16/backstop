'use client';

import { useEffect, useRef, useState } from 'react';
import useSWR from 'swr';
import type { SampleKind } from '@/lib/practice/payloads';
import type { PracticeMode, SourceKind } from '@/lib/types';
import type { AppView } from '@/lib/view';
import { clock, request, useAction } from './live';
import styles from './Panel.module.css';
import { useStore } from './Shell';

type Tab = 'practice' | 'connect';

/** Beside the page on a laptop, over its lower half on a phone, so the sentence stays in view. */
export function Panel({ onClose }: { onClose: () => void }) {
  const { now } = useStore();
  const practice = now?.practice ?? true;
  const [tab, setTab] = useState<Tab>('practice');
  const shown = practice ? tab : 'connect';
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <aside className={styles.panel} aria-labelledby="panel-heading">
      <div className={styles.head}>
        <h2 id="panel-heading" ref={heading} tabIndex={-1}>
          {shown === 'practice' ? 'Practice' : 'Connect'}
        </h2>
        {practice && (
          <button className={styles.link} onClick={() => setTab(shown === 'practice' ? 'connect' : 'practice')}>
            {shown === 'practice' ? 'Use your own script' : 'Back to practice'}
          </button>
        )}
        <button className="button" onClick={onClose}>
          Close
        </button>
      </div>
      <div className={styles.body}>{shown === 'practice' ? <Practice /> : <Connect />}</div>
    </aside>
  );
}

const SAMPLES: { kind: SampleKind; label: string }[] = [
  { kind: 'payment', label: 'Payment' },
  { kind: 'checkout', label: 'Checkout' },
  { kind: 'order', label: 'Order update' },
  { kind: 'push', label: 'Code push' },
  { kind: 'big_push', label: 'Big push, 40 KB' },
];

interface Burst {
  sent: number;
  accepted: number;
  saved: number;
  refused: Record<string, number>;
}

function Practice() {
  const { api, now, refresh } = useStore();
  const [report, setReport] = useState('');
  const post = async <T,>(path: string, body?: unknown) => {
    setReport('');
    const result = await request<T>(`${api}/practice/${path}`, { method: 'POST', body });
    await refresh();
    return result;
  };
  const outage = useAction(async () => {
    const start = setTimeout(refresh, 300);
    await post('outage').finally(() => clearTimeout(start));
  });
  const one = useAction(async (kind: SampleKind) => {
    const { accepted } = await post<{ accepted: string[] }>('send', { kind });
    setReport(accepted.length ? 'Sent. We saved it.' : "It wasn't accepted. If the store is full, start over.");
  });
  const burst = useAction(async () => {
    const { sent, accepted, saved, refused } = await post<Burst>('burst');
    const others = Object.entries(refused).map(([status, n]) => `${n} answered ${status}`).join(', ');
    setReport(`${sent} sent, ${accepted} accepted, ${saved} found in the database, ${accepted - saved} missing.${others ? ` ${others}.` : ''}`);
  });
  const reset = useAction(async () => {
    await post('reset');
    setReport('Emptied. The addresses are the same.');
  });
  const elapsed = useSeconds(outage.busy || burst.busy);
  const busy = outage.busy || burst.busy || one.busy || reset.busy;
  const error = outage.error ?? burst.error ?? one.error ?? reset.error;

  return (
    <>
      <section>
        <button className="button primary" disabled={busy} onClick={outage.run}>
          {outage.busy ? 'Orders app is down' : 'Simulate an outage'}
        </button>
        <p className="small">
          Orders app goes down for 20 seconds while 8 events arrive. Then it comes back, and you do nothing.
        </p>
      </section>

      <section>
        <h3>Send events</h3>
        <div className={styles.row}>
          {SAMPLES.map(({ kind, label }) => (
            <button key={kind} className="button" disabled={busy} onClick={() => one.run(kind)}>
              {label}
            </button>
          ))}
          <button className="button" disabled={busy} onClick={burst.run}>
            {burst.busy ? `Sending 100: ${Math.min(100, elapsed * 10)} so far` : '100 in 10 seconds'}
          </button>
        </div>
        <p className="small" role="status">{error ? '' : report}</p>
        {error && <p className="small" role="alert">{error}</p>}
      </section>

      {now?.apps.map((app) => <Switch key={app.id} app={app} onChange={() => setReport('')} />)}

      <section>
        <h3>Messages Riya would get</h3>
        {now?.inbox.length ? (
          <ol className={styles.inbox}>
            {now.inbox.map((message) => (
              <li key={message.id}>
                <span className="quiet small">{clock(message.receivedAt)}</span> {withoutLink(message.text)}
              </li>
            ))}
          </ol>
        ) : (
          <p className="small">None yet. One is sent when something needs her, and one when it no longer does.</p>
        )}
      </section>

      <section>
        <button className="button" disabled={busy} onClick={reset.run}>
          Start over
        </button>
        <p className="small">Deletes every event in this practice store.</p>
      </section>
    </>
  );
}

/** The link is for Slack. Here it would only lead to the page you're on. */
const withoutLink = (text: string) => text.replace(/\s*https?:\/\/\S+\/w\/\S+$/, '');

function useSeconds(running: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 500);
    return () => {
      clearInterval(timer);
      setSeconds(0);
    };
  }, [running]);
  return seconds;
}

const MODES: { mode: PracticeMode; label: string; next: string }[] = [
  { mode: 'working', label: 'Working', next: '' },
  { mode: 'failing', label: 'Failing (503)', next: 'Now send something. We keep trying until you switch it back.' },
  { mode: 'slow', label: 'Slow (8 seconds)', next: 'Now send something. It gets there, and the other app doesn’t wait for it.' },
  { mode: 'turning_down', label: 'Turning events down (422)', next: 'Now send something. It will need you, and you can send it again.' },
  { mode: 'refusing', label: 'Refusing (401)', next: 'Now send something. You’ll be told in about 10 seconds.' },
];

function Switch({ app, onChange }: { app: AppView; onChange: () => void }) {
  const { api, refresh } = useStore();
  // Shown at once, while the server hears about it.
  const [chosen, setChosen] = useState<PracticeMode | null>(null);
  const change = useAction(async (mode: PracticeMode) => {
    onChange();
    setChosen(mode);
    try {
      await request(`${api}/practice/apps/${app.id}`, { method: 'PATCH', body: { mode } });
      await refresh();
    } finally {
      setChosen(null);
    }
  });
  if (!app.practiceMode) return null;
  const mode = chosen ?? app.practiceMode;
  return (
    <fieldset className={styles.switch} data-colour={app.colour}>
      <legend>{app.name} is</legend>
      {MODES.map((option) => (
        <label key={option.mode}>
          <input
            type="radio"
            name={`mode-${app.id}`}
            checked={mode === option.mode}
            disabled={change.busy}
            onChange={() => change.run(option.mode)}
          />
          {option.label}
        </label>
      ))}
      <p className="small" role="status">{MODES.find((option) => option.mode === mode)?.next}</p>
      {change.error && <p className="small" role="alert">{change.error}</p>}
    </fieldset>
  );
}

interface Setup {
  sources: { kind: SourceKind; name: string; address: string; secret: string | null }[];
  apps: { name: string; secret: string }[];
}

function Connect() {
  const { api } = useStore();
  const { data, error } = useSWR<Setup, Error>(`${api}/setup`, (path: string) => request<Setup>(path));
  if (error) return <p role="alert">{error.message}</p>;
  if (!data) return <p aria-busy="true">Fetching your addresses.</p>;
  const custom = data.sources.find((source) => source.kind === 'custom');
  return (
    <>
      {custom && (
        <section>
          <h3>Send from your own computer</h3>
          <p className="small">This address takes any JSON, without a signature. Anyone who has it can post to it.</p>
          <Copyable label="command" text={`curl -X POST ${custom.address} -H "content-type: application/json" -d '{"type":"test","hello":"Riya"}'`} />
          <p className="small">
            Add an <code>Idempotency-Key</code> header if you may send the same event twice. Without one, every request is a new event.
          </p>
        </section>
      )}
      <section>
        <h3>Where senders should post</h3>
        {data.sources.filter((source) => source.kind !== 'custom').map((source) => (
          <div key={source.address} className={styles.pair}>
            <h4>{source.name}</h4>
            <Copyable label={`${source.name} address`} text={source.address} />
            {source.secret && <Copyable label={`${source.name} signing secret`} text={source.secret} hidden />}
          </div>
        ))}
      </section>
      <section>
        <h3>What your apps should do</h3>
        <p className="small">
          Every request is signed in the <a href="https://www.standardwebhooks.com/">Standard Webhooks</a> format. Check the
          signature with one of its libraries, answer 2xx within 10 seconds, and do slow work afterwards.
        </p>
        <p className="small">
          An event can arrive twice, and in any order. Save <code>webhook-id</code> in a unique column in the same transaction as your
          own work, and ignore ids you already have.
        </p>
        {data.apps.map((app) => (
          <div key={app.name} className={styles.pair}>
            <h4>{app.name}</h4>
            <Copyable label={`${app.name} secret`} text={app.secret} hidden />
          </div>
        ))}
      </section>
    </>
  );
}

function Copyable({ label, text, hidden }: { label: string; text: string; hidden?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = useAction(async () => {
    await navigator.clipboard.writeText(text).catch(() => {
      throw new Error("Your browser didn't allow copying.");
    });
    setCopied(true);
    setTimeout(() => setCopied(false), 2_000);
  });
  return (
    <div className={styles.copyable}>
      <code>{hidden ? `${text.slice(0, 9)}…` : text}</code>
      <button className="button" onClick={copy.run} aria-label={`Copy ${label}`}>
        {copied ? 'Copied' : 'Copy'}
      </button>
      {copy.error && <p className="small" role="alert">{copy.error}</p>}
    </div>
  );
}
