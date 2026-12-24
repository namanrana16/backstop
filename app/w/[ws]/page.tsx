'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/Button';
import { FollowUpList } from '@/components/FollowUpList';
import { clock, request, useAction } from '@/components/live';
import { AppCopies } from '@/components/AppCopies';
import { useStore } from '@/components/Shell';
import { alertMessage, alsoHeld, count, describe, heldDetail, heldText, workerPaused, type Sentence } from '@/lib/sentence';
import type { AlertView, AppView, NowView } from '@/lib/view';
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
  const leadAsks = sentence.tone === 'needs_you' ? sentence.appId : undefined;
  return (
    <div className={styles.now}>
      <Lead now={now} sentence={sentence} />
      {rest.length > 0 && <OtherAlerts alerts={rest} apps={now.apps} />}
      <AlsoHeld apps={alsoHeld(now, sentence)} at={now.at} />
      <AppCopies apps={now.apps} at={now.at} handled={leadAsks} paused={sentence.tone === 'paused'} />
      {now.events > 0 && <FollowUpList followUp={now.followUp} apps={now.apps} />}
    </div>
  );
}

function Lead({ now, sentence }: { now: NowView; sentence: Sentence }) {
  const alert = now.alerts.find((candidate) => candidate.id === sentence.alertId);
  return (
    <section className={`${styles.lead} ${styles[sentence.tone]}`} aria-label="How things are">
      <h1 aria-live="polite">{sentence.text}</h1>
      {alert?.said && (
        <p className={styles.detail}>
          Its answer: <q>{alert.said}</q>
        </p>
      )}
      <p className={styles.detail}>{sentence.detail}</p>
      <LeadAction now={now} sentence={sentence} />
      {alert && <MessageState alert={alert} />}
    </section>
  );
}

function LeadAction({ now, sentence }: { now: NowView; sentence: Sentence }) {
  const { openPanel } = useStore();
  const act = useReported();
  const app = now.apps.find((candidate) => candidate.id === sentence.appId);

  let buttons = null;
  if (sentence.tone === 'empty' && now.practice) {
    buttons = (
      <>
        <Button primary busy={act.busy} onClick={() => act.run('/practice/send', { kind: 'payment' })}>
          {act.busy ? 'Sending' : 'Send a sample payment'}
        </Button>
        <Button onClick={openPanel}>See everything you can try</Button>
      </>
    );
  } else if (sentence.tone === 'empty' && now.apps.length > 0) {
    buttons = <Button onClick={openPanel}>See your receiving addresses</Button>;
  } else if (app && sentence.tone === 'needs_you') {
    const kind = now.alerts.find((alert) => alert.id === sentence.alertId)?.kind ?? 'turned_down';
    buttons = <AppAction kind={kind} app={app} act={act} primary />;
  }
  if (!buttons && !act.report && !act.error) return null;
  return (
    <div className={styles.actions}>
      {buttons}
      <p role="status">{act.report}</p>
      {act.error && <p role="alert">{act.error}</p>}
    </div>
  );
}

type Reported = ReturnType<typeof useReported>;

/** The button that fits an alert: send again what was turned down, or stop waiting for the next try. */
function AppAction({ kind, app, act, primary }: { kind: AlertView['kind']; app: AppView; act: Reported; primary?: boolean }) {
  const { now } = useStore();
  if (!now || workerPaused(now)) return null;
  if (kind === 'turned_down' && app.needsYou > 0) {
    return (
      <Button primary={primary} busy={act.busy} onClick={() => act.run(`/apps/${app.id}/send-all-again`, { version: app.rejectionVersion })}>
        {app.needsYou === 1 ? 'Send it again' : `Send all ${app.needsYou} again`}
      </Button>
    );
  }
  if ((kind === 'refusing' || kind === 'overdue') && app.open > 0) {
    return (
      <Button primary={primary} disabled={app.rateLimited} busy={act.busy || app.sending > 0} onClick={() => act.run(`/apps/${app.id}/try-now`)}>
        Try now
      </Button>
    );
  }
  return null;
}

/** Runs an action and says for a few seconds how many events it put back in line. */
function useReported() {
  const { api, refresh } = useStore();
  const [report, setReport] = useState('');
  useEffect(() => {
    if (!report) return;
    const timer = setTimeout(() => setReport(''), 4_000);
    return () => clearTimeout(timer);
  }, [report]);
  const action = useAction(async (path: string, body?: unknown) => {
    const { sent } = await request<{ sent?: number }>(`${api}${path}`, { method: 'POST', body });
    if (path.endsWith('send-all-again')) setReport(sent ? `${count(sent, 'event')} back in line.` : 'The list changed. Review the latest events before trying again.');
    await refresh();
  });
  return { ...action, report };
}

const MESSAGE: Record<AlertView['message'], string> = {
  sent: 'We sent a message about this.',
  cooldown: 'A similar alert was sent within the last hour. Another message is on hold.',
  stopped: 'Message delivery failed for an hour. Check the alert address.',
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

function OtherAlerts({ alerts, apps }: { alerts: AlertView[]; apps: AppView[] }) {
  return (
    <section>
      <h2>Also needs you</h2>
      <ul className={styles.others}>
        {alerts.map((alert) => (
          <OtherAlert key={alert.id} alert={alert} app={apps.find((app) => app.id === alert.appId)} />
        ))}
      </ul>
    </section>
  );
}

function OtherAlert({ alert, app }: { alert: AlertView; app?: AppView }) {
  const act = useReported();
  return (
    <li>
      <div>
        <p>{alertMessage({ ...alert, last_status: alert.status, closing: false, latest: app?.lastStatus })}</p>
        <MessageState alert={alert} />
        <p role="status">{act.report}</p>
        {act.error && <p role="alert">{act.error}</p>}
      </div>
      {app && <AppAction kind={alert.kind} app={app} act={act} />}
    </li>
  );
}

/** Not "Also needs you": a hold asks nothing of her. But it mustn't hide behind another app's problem. */
function AlsoHeld({ apps, at }: { apps: AppView[]; at: string }) {
  if (!apps.length) return null;
  return (
    <section>
      <h2>Also on hold</h2>
      <ul className={styles.others}>
        {apps.map((app) => (
          <li key={app.id}>
            <div>
              <p>{heldText(app)}</p>
              <p className="quiet small">{heldDetail(app, at)}</p>
            </div>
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
