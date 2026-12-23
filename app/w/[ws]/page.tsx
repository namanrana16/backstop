'use client';

import { useEffect, useRef } from 'react';
import { FollowUpList } from '@/components/FollowUpList';
import { clock, request, useAction } from '@/components/live';
import { AppCopies } from '@/components/AppCopies';
import { useStore } from '@/components/Shell';
import { alertMessage, count, describe, type Sentence } from '@/lib/sentence';
import type { AlertView, NowView } from '@/lib/view';
import styles from './now.module.css';

export default function NowPage() {
  const { now } = useStore();
  const sentence = now && describe(now, clock);
  const title = sentence?.text;
  useEffect(() => {
    document.title = title ? `${title} Backstop` : 'Backstop';
  }, [title]);

  if (!now || !sentence) return <Loading />;
  const rest = now.alerts.filter((alert) => alert.id !== sentence.alertId);
  return (
    <div className={styles.now}>
      <Lead now={now} sentence={sentence} />
      {rest.length > 0 && <OtherAlerts alerts={rest} />}
      <AppCopies apps={now.apps} at={now.at} />
      {now.events > 0 && <FollowUpList followUp={now.followUp} apps={now.apps} />}
    </div>
  );
}

function Lead({ now, sentence }: { now: NowView; sentence: Sentence }) {
  const alert = now.alerts.find((candidate) => candidate.id === sentence.alertId);
  return (
    <section className={`${styles.lead} ${styles[sentence.tone]}`} aria-label="How things are">
      <h1 aria-live="polite">{sentence.text}</h1>
      <p className={styles.detail}>{sentence.detail}</p>
      <LeadAction now={now} sentence={sentence} />
      {alert && <MessageState alert={alert} />}
    </section>
  );
}

function LeadAction({ now, sentence }: { now: NowView; sentence: Sentence }) {
  const { api, refresh, openPanel } = useStore();
  const report = useRef('');
  const act = useAction(async (path: string, body?: unknown) => {
    const result = await request<{ sent?: number }>(`${api}${path}`, { method: 'POST', body });
    report.current = result.sent === undefined ? '' : `${count(result.sent, 'event')} back in line.`;
    await refresh();
  });
  const app = now.apps.find((candidate) => candidate.id === sentence.appId);

  let button = null;
  if (sentence.tone === 'empty') {
    button = now.practice ? (
      <>
        <button className="button primary" disabled={act.busy} onClick={() => act.run('/practice/send', { kind: 'payment' })}>
          {act.busy ? 'Sending' : 'Send a sample payment'}
        </button>
        <button className="button" onClick={openPanel}>
          See everything you can try
        </button>
      </>
    ) : (
      <button className="button primary" onClick={openPanel}>
        See your receiving addresses
      </button>
    );
  } else if (app?.needsYou && sentence.tone === 'needs_you' && !app.heldSince) {
    button = (
      <button className="button primary" disabled={act.busy} onClick={() => act.run(`/apps/${app.id}/send-all-again`)}>
        {act.busy ? 'Putting them back in line' : app.needsYou === 1 ? 'Send it again' : `Send all ${app.needsYou} again`}
      </button>
    );
  } else if (app && app.open > 0 && sentence.tone !== 'paused') {
    button = (
      <button className="button" disabled={act.busy || app.sending > 0} onClick={() => act.run(`/apps/${app.id}/try-now`)}>
        Try now
      </button>
    );
  }
  return (
    <div className={styles.actions}>
      {button}
      {act.error && <p role="alert">{act.error}</p>}
      <p className="visuallyHidden" role="status">{report.current}</p>
    </div>
  );
}

const MESSAGE: Record<AlertView['message'], string> = {
  sent: 'We sent a message about this.',
  sending: 'Sending a message about this.',
  failing: "We couldn't send a message about this. Trying again.",
  no_address: 'No message address is set, so this is only shown here.',
};

function MessageState({ alert }: { alert: AlertView }) {
  return (
    <p className={`${styles.message} quiet small`}>
      Since {clock(alert.openedAt)}. {MESSAGE[alert.message]}
    </p>
  );
}

function OtherAlerts({ alerts }: { alerts: AlertView[] }) {
  return (
    <section>
      <h2>Also needs you</h2>
      <ul className={styles.others}>
        {alerts.map((alert) => (
          <li key={alert.id}>
            <p>{alertMessage({ ...alert, last_status: alert.status, closing: false })}</p>
            <MessageState alert={alert} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Ruled lines where the words will be, so nothing jumps when they arrive. */
function Loading() {
  return (
    <div className={styles.now} aria-busy="true" aria-label="Loading">
      <div className={`${styles.lead} ${styles.blank}`}>
        <span />
        <span />
      </div>
      <div className={styles.blankCopies}>
        <span />
        <span />
      </div>
    </div>
  );
}
