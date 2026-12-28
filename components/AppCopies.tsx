'use client';

import Link from 'next/link';
import { useRef } from 'react';
import { RECORD_DAYS } from '@/lib/engine/policy';
import { count, nextTryText, statusText } from '@/lib/sentence';
import type { AlertView, AppView } from '@/lib/view';
import styles from './AppCopies.module.css';
import { Button } from './Button';
import { request, useAction } from './live';
import { Mark } from './Mark';
import { useStore } from './Shell';

/**
 * One coloured copy per app, with its state and the one thing you can do about it.
 * `handled` is an app whose button is already at the top of the page.
 */
export function AppCopies({ apps, at, paused, handled, alerts }: {
  apps: AppView[]; at: string; paused: boolean; handled?: string; alerts: Pick<AlertView, 'kind' | 'appId'>[];
}) {
  // One event is enough for these alerts, and not for a hold. The row must not sound better than the headline.
  const stuck = new Set(alerts.filter(({ kind }) => kind === 'refusing' || kind === 'overdue').map(({ appId }) => appId));
  return (
    <section aria-labelledby="apps">
      <h2 id="apps" className="visuallyHidden">
        Your apps
      </h2>
      <ul className={styles.copies}>
        {apps.map((app) => (
          <Copy key={app.id} app={app} at={at} paused={paused} stuck={stuck.has(app.id)} canTry={app.id !== handled} />
        ))}
      </ul>
    </section>
  );
}

type Lane = { app: AppView; at: string; paused: boolean; stuck: boolean };

function Copy({ app, at, paused, stuck, canTry }: Lane & { canTry: boolean }) {
  const { api, token, refresh } = useStore();
  const row = useRef<HTMLHeadingElement>(null);
  const act = useAction(async (action: string) => {
    await request(`${api}/apps/${app.id}/${action}`, { method: 'POST' });
    await refresh();
  }, () => row.current);
  return (
    <li className={styles.copy} data-colour={app.colour}>
      <h3 ref={row} tabIndex={-1}>{app.name}</h3>
      <div className={styles.state}>
        <State app={app} at={at} paused={paused} stuck={stuck} />
        {app.needsYou > 0 && <Mark state="needs_you">Turned down {count(app.needsYou, 'event')}</Mark>}
        {app.extraFailed > 0 && (
          <p className="small">
            <Link href={`/w/${token}/events?app=${app.id}&state=extra_failed`}>
              Turned down {count(app.extraFailed, 'extra copy', 'extra copies')}
            </Link> after accepting the original{app.extraFailed === 1 ? '' : 's'}.
          </p>
        )}
        {app.acceptedLate > 0 && (
          <p className="small">
            <Link href={`/w/${token}/events?app=${app.id}&state=late`}>{count(app.acceptedLate, 'event')}</Link> accepted late in the last {RECORD_DAYS} days
          </p>
        )}
        {act.error && <p role="alert">{act.error}</p>}
      </div>
      <div className={styles.actions}>
        {app.needsYou > 0 && (
          <Link className="button" href={`/w/${token}/events?app=${app.id}&state=needs_you`}>
            See {app.needsYou === 1 ? 'it' : `all ${app.needsYou}`}
          </Link>
        )}
        {app.open > 0 && canTry && (
          <Button disabled={paused || app.rateLimited} busy={act.busy || app.sending > 0} onClick={() => act.run('try-now')}>
            Try now
          </Button>
        )}
      </div>
    </li>
  );
}

function State({ app, at, paused, stuck }: Lane) {
  const next = paused ? 'Saved here until we are sending again.' : nextTryText(app, at);
  if (app.heldSince || (stuck && app.open > 0)) {
    return (
      <>
        <Mark state="held">{app.heldSince ? 'On hold, ' : ''}{count(app.open, 'event')} safe here</Mark>
        <p className="small">
          Last answer: {statusText(app.lastStatus)}. {next}
        </p>
      </>
    );
  }
  if (app.open > 0) {
    return (
      <>
        <Mark state="waiting">{count(app.open, 'event')} {paused ? 'safe here' : 'on the way'}</Mark>
        <p className="small">{next}</p>
      </>
    );
  }
  if (app.needsYou > 0 || app.extraFailed > 0) return null;
  // It may never have taken them, so no mark that says "accepted".
  if (app.dismissed > 0) return <p>Nothing waiting or turned down.</p>;
  return app.lastStatus === null ? <p>Ready. Nothing sent to it yet.</p> : <Mark state="accepted">Nothing waiting or turned down</Mark>;
}
