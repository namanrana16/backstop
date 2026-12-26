'use client';

import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import useSWR from 'swr';
import { sampleReport } from '@/lib/words';
import type { SendReport } from '@/lib/practice/practice';
import type { SampleKind } from '@/lib/practice/payloads';
import type { PracticeMode, SourceKind } from '@/lib/types';
import type { AppView } from '@/lib/view';
import { PRACTICE_MODE_MINUTES } from '@/lib/engine/policy';
import { Button } from './Button';
import { clock, request, retryOptions, useAction } from './live';
import styles from './Panel.module.css';
import { Question, useQuestion } from './Question';
import { readAlert } from './links';
import { useStore } from './Shell';

type Tab = 'practice' | 'connect';

/** Beside the page on a laptop, over its lower half on a phone, so the sentence stays in view. */
export function Panel({ open, onClose, alertsAsked }: { open: boolean; onClose: () => void; alertsAsked: number }) {
  const { now } = useStore();
  const practice = now?.practice ?? true;
  const [tab, setTab] = useState<Tab>('practice');
  if (!open && tab !== 'practice') setTab('practice');
  const shown = practice ? tab : 'connect';
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (open) heading.current?.focus(); }, [open]);
  const alerts = useRef<HTMLHeadingElement>(null);
  const [alertsShown, setAlertsShown] = useState(0);
  if (alertsAsked !== alertsShown) {
    setAlertsShown(alertsAsked);
    setTab('practice');
  }
  useEffect(() => {
    if (!alertsAsked) return;
    // After the focus that opening gives to the panel's own heading.
    const frame = requestAnimationFrame(() => alerts.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [alertsAsked]);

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
        <Button onClick={onClose}>Close</Button>
      </div>
      <div className={styles.body}>
        {/* Hidden and not gone, because it may be sending. Connect goes, and a secret on show with it. */}
        {practice && <div className={styles.practice} hidden={shown !== 'practice'}><Practice open={open} alerts={alerts} /></div>}
        {shown === 'connect' && open && <Connect />}
      </div>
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

function Practice({ open, alerts }: { open: boolean; alerts: Ref<HTMLHeadingElement> }) {
  const { api, now, refresh, modes } = useStore();
  const [report, setReport] = useState('');
  // How many events there were when the burst began, so its progress is counted and not guessed.
  const [before, setBefore] = useState(0);
  const [outageReport, setOutageReport] = useState('');
  // Only the latest press has something to say. An old error would hide that the next one worked.
  const [latest, setLatest] = useState<'send' | 'burst' | 'reset'>('send');
  const post = async <T,>(path: typeof latest, body?: unknown) => {
    setReport('');
    setLatest(path);
    const result = await request<T>(`${api}/practice/${path}`, { method: 'POST', body });
    await refresh();
    return result;
  };
  const outage = useAction(async () => {
    const start = setTimeout(refresh, 300);
    setOutageReport('');
    try {
      const result = await request<SendReport>(`${api}/practice/outage`, { method: 'POST' });
      setOutageReport(sampleReport(result));
      await refresh();
    } finally {
      clearTimeout(start);
    }
  });
  const one = useAction(async (kind: SampleKind) => {
    setReport(sampleReport(await post<SendReport>('send', { kind })));
  });
  const burst = useAction(async () => {
    setBefore(now?.events ?? 0);
    const { sent, accepted, saved, refused } = await post<Burst>('burst');
    const others = Object.entries(refused).map(([status, n]) => status === 'no answer' ? `${n} unconfirmed. Check Events before retrying` : `${n} answered ${status}`).join(', ');
    setReport(`${sent} sent, ${accepted} answered 200, ${saved} found in the database, ${accepted - saved} missing.${others ? ` ${others}.` : ''}`);
  });
  const reset = useAction(async () => {
    await post('reset');
    setOutageReport('');
    setReport('Emptied. The addresses are the same.');
  });
  const { asked, ask, leave, opener } = useQuestion<true>();
  // Closing the panel is a no.
  if (asked && !open) leave();
  const sending = modes.saving || burst.busy || one.busy || reset.busy;
  const busy = sending || outage.busy;
  const { error } = { send: one, burst, reset }[latest];

  return (
    <>
      <section>
        <Button primary busy={busy} onClick={outage.run}>
          {outage.busy ? 'Orders app is down' : 'Simulate an outage'}
        </Button>
        <p className="small">
          Orders app goes down for 20 seconds while we send 8 events. Then it comes back on its own.
        </p>
        <p className="small" role="status">{outageReport}</p>
        {outage.error && <p className="small" role="alert">{outage.error}</p>}
      </section>

      <section>
        <h3>Send events</h3>
        <div className={styles.row}>
          {SAMPLES.map(({ kind, label }) => (
            <Button key={kind} busy={sending} onClick={() => one.run(kind)}>
              {label}
            </Button>
          ))}
          <Button busy={busy} onClick={burst.run}>
            {burst.busy ? `Sending 100: ${Math.max(0, (now?.events ?? 0) - before)} saved` : '100 in 10 seconds'}
          </Button>
        </div>
        <p className="small" role="status">{error ? '' : report}</p>
        {error && <p className="small" role="alert">{error}</p>}
      </section>

      {now?.apps.map((app) => <Switch key={app.id} app={app} onChange={() => setReport('')} disabled={reset.busy} />)}

      <section>
        <h3 ref={alerts} tabIndex={-1}>Alerts sent for this store</h3>
        {now?.inbox.length ? (
          <ol className={styles.inbox}>
            {now.inbox.map((message) => (
              <li key={message.id}>
                <span className="quiet small">{clock(message.receivedAt)}</span> <AlertText text={message.text} />
              </li>
            ))}
          </ol>
        ) : (
          <p className="small">None yet. One is sent when something needs you, and one when it no longer does.</p>
        )}
      </section>

      <section>
        {asked ? (
          <Question
            className={styles.ask} label="Start over?" yes="Yes, delete them" no="Keep them" busy={busy} onNo={leave}
            onYes={async () => { if (await reset.run()) leave(); }}
          >
            This deletes every event in this practice store, for everyone who has its link. The addresses stay the same.
          </Question>
        ) : (
          <>
            <Button ref={opener} busy={busy} onClick={() => ask(true)}>Start over</Button>
            <p className="small">Deletes every event in this practice store.</p>
          </>
        )}
      </section>
    </>
  );
}

/** What Slack would show, with the address as words. */
function AlertText({ text }: { text: string }) {
  const { words, id } = readAlert(text);
  return <>{words}{id && <> <a href={`/open/${id}`}>Open this store</a></>}</>;
}

const MODES: { mode: PracticeMode; label: string; next: string }[] = [
  { mode: 'working', label: 'Working', next: '' },
  { mode: 'failing', label: 'Failing (503)', next: `Now send something. We keep trying until you switch it back, or it recovers by itself after ${PRACTICE_MODE_MINUTES} minutes. You’re told if an event has waited 30.` },
  { mode: 'slow', label: 'Slow (8 seconds)', next: 'Now send something. It gets there, and the other app doesn’t wait for it.' },
  { mode: 'timeout', label: 'Times out (12 seconds)', next: 'Send an event. We stop waiting at 10 seconds and retry. The app may still have taken it.' },
  { mode: 'turning_down', label: 'Turning events down (422)', next: 'Now send something. It will need you, and you can send it again. The first message waits 15 seconds, in case more follow.' },
  { mode: 'refusing', label: 'Refusing (401)', next: 'Now send something. You’ll be told in about 10 seconds.' },
];

function Switch({ app, onChange, disabled }: { app: AppView; onChange: () => void; disabled: boolean }) {
  const { modes } = useStore();
  if (!app.practiceMode) return null;
  const { choice: chosen, error } = modes.apps[app.id] ?? {};
  const mode = chosen ?? app.practiceMode;
  return (
    <fieldset className={styles.switch} data-colour={app.colour} disabled={disabled}>
      <legend>{app.name} is</legend>
      {MODES.map((option) => (
        <label key={option.mode}>
          <input
            type="radio"
            name={`mode-${app.id}`}
            checked={mode === option.mode}
            onChange={() => {
              onChange();
              void modes.choose(app.id, option.mode);
            }}
          />
          {option.label}
        </label>
      ))}
      <p className="small" role="status">{chosen ? 'Saving…' : MODES.find((option) => option.mode === mode)?.next}</p>
      {error && <p className="small" role="alert">{error}</p>}
    </fieldset>
  );
}

interface Setup {
  sources: { kind: SourceKind; name: string; address: string; secret: string | null }[];
  apps: { name: string; secret: string | null }[];
}

function Connect() {
  const { api, now } = useStore();
  const { data, error } = useSWR<Setup, Error>(`${api}/setup`, (path: string) => request<Setup>(path), retryOptions);
  if (error) return <p role="alert">{error.message}</p>;
  if (!data) return <p aria-busy="true">Fetching your addresses.</p>;
  if (!data.apps.length) {
    return (
      <section>
        <h3>Add an app first</h3>
        <p>Use the operator command in the README to add an app. Then reopen Connect to get your receiving addresses.</p>
      </section>
    );
  }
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
        <p className="small">
          Anyone who has this workspace&apos;s link can open this page and see its events and receiving addresses. Share the link as you would a password.
          {now?.practice === false && ' Your senders’ own signing secrets aren’t shown. If you lost one, make a new one at the sender.'}
        </p>
        {data.sources.filter((source) => source.kind !== 'custom').map((source) => (
          <div key={source.address} className={styles.pair}>
            <h4>{source.name}</h4>
            <Copyable label={`${source.name} address`} text={source.address} />
            {source.secret && <Secret label={`${source.name} signing secret`} text={source.secret} />}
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
        <SentHeaders />
        {data.apps.map((app) => (
          <div key={app.name} className={styles.pair}>
            <h4>{app.name}</h4>
            {app.secret ? <Secret label={`${app.name} secret`} text={app.secret} /> : <p className="small">Use the signing secret issued when the operator added this app.</p>}
          </div>
        ))}
      </section>
    </>
  );
}

const HEADERS: [name: string, meaning: string][] = [
  ['webhook-id', "The event's id, the same on every try"],
  ['webhook-timestamp', 'When we sent this try, in seconds since 1970'],
  ['webhook-signature', "Signs the two above and the body with the app's secret"],
  ['backstop-type', 'What happened, such as payment_intent.succeeded or orders/create'],
  ['backstop-source', 'Who sent it: stripe, shopify, github or custom'],
  ['backstop-attempt', 'Which try this is, from 1'],
  ['Content-Type', 'The same as the sender gave'],
  ['X-Shopify-Topic', "The sender's own, for events from Shopify"],
  ['X-Shopify-Shop-Domain', 'The same'],
  ['X-Shopify-API-Version', 'The same'],
  ['X-GitHub-Event', "The sender's own, for events from GitHub"],
  ['User-Agent', 'Backstop/1'],
];

export function SentHeaders() {
  return (
    <>
      <p className="small">
        The body is exactly what the sender sent. The sender&apos;s signature isn&apos;t passed on, so a handler that checks{' '}
        <code>Stripe-Signature</code> or the like has to check ours instead. These are all the headers:
      </p>
      <dl className={styles.headers}>
        {HEADERS.map(([name, meaning]) => (
          <div key={name}>
            <dt><code>{name}</code></dt>
            <dd className="small">{meaning}</dd>
          </div>
        ))}
      </dl>
      <p>
        <strong>How to tell a real Stripe payment from a fake one:</strong> check our signature, then <code>backstop-source</code>, and only then
        the type in the body. The address under “Send from your own computer” takes anything, so whoever has it can send a body that looks
        like a payment, and we sign that too. It then says <code>custom</code>. It says <code>stripe</code> only if we checked Stripe&apos;s own signature.
      </p>
      <p className="small">
        Your app&apos;s address has to be https, so nobody between us can change a header. But the signature doesn&apos;t cover <code>backstop-type</code>, <code>backstop-source</code>, <code>backstop-attempt</code>,{' '}
        <code>Content-Type</code> or the sender&apos;s own. If the body says what happened, as Stripe&apos;s <code>type</code> does, read it there.
        Shopify and GitHub leave it out of the body, so for those use <code>backstop-type</code> or the sender&apos;s own header, and only after
        checking the signature, its time and the id.
      </p>
    </>
  );
}

/** Hidden from whoever is looking over her shoulder, and from nobody else: see the note above the first one. */
export function Secret({ label, text }: { label: string; text: string }) {
  const [shown, setShown] = useState(false);
  return (
    <Copyable label={label} text={text} covered={!shown}>
      <Button onClick={() => setShown(!shown)} aria-label={`${shown ? 'Hide' : 'Show'} ${label}`}>
        {shown ? 'Hide' : 'Show'}
      </Button>
    </Copyable>
  );
}

function Copyable({ label, text, covered, children }: { label: string; text: string; covered?: boolean; children?: ReactNode }) {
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
      <code>{covered ? '••••••••' : text}</code>
      <div className={styles.tools}>
        {children}
        <Button onClick={copy.run} aria-label={copied ? `Copied ${label}` : `Copy ${label}`}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      {copy.error && <p className="small" role="alert">{copy.error}</p>}
    </div>
  );
}
