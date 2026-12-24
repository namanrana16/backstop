import { Mark, NEVER_ACCEPTED } from '@/components/Mark';
import type { AppView, EventRow } from '@/lib/view';
import styles from './events.module.css';

export type Column = Pick<AppView, 'id' | 'name' | 'colour'>;

export function ExtraCopy({ state }: { state: EventRow['deliveries'][number]['state'] }) {
  if (state === 'accepted') return null;
  return <Mark state={state}>{state === 'needs_you' ? 'Extra copy turned down' : state === 'waiting' ? 'Extra copy queued' : 'Sending extra copy'}</Mark>;
}

export function EventCopies({ apps, deliveries }: { apps: Column[]; deliveries: EventRow['deliveries'] }) {
  const byApp = new Map(deliveries.map((delivery) => [delivery.appId, delivery]));
  return (
    <ul className={styles.copies}>
      {apps.map((app) => {
        const delivery = byApp.get(app.id);
        return (
          <li key={app.id} data-colour={app.colour}>
            <span className={styles.appName}>{app.name}</span>
            {!delivery ? <span className="quiet">Not connected then</span> : delivery.acceptedAt ? (
              <div>
                <Mark state="accepted" late={delivery.late} />
                <ExtraCopy state={delivery.state} />
              </div>
            ) : <Mark state={delivery.state}>{delivery.removed ? NEVER_ACCEPTED : undefined}</Mark>}
          </li>
        );
      })}
    </ul>
  );
}
