'use client';

import Link from 'next/link';
import { useState } from 'react';
import { count } from '@/lib/sentence';
import type { AppView, FollowUp, Person } from '@/lib/view';
import styles from './FollowUpList.module.css';
import { Button } from './Button';
import { clock, request, useAction } from './live';
import { Mark, Stamp } from './Mark';
import { useStore } from './Shell';

/** Section 6 of the spec: customers Riya may need to write to. */
export function FollowUpList({ followUp, apps }: { followUp: FollowUp; apps: AppView[] }) {
  const watched = apps.filter((app) => app.customersNotice).map((app) => app.name);
  const { people, outstanding, late, unnamed } = followUp;
  const lateFor = [...new Set(people.filter((person) => person.state === 'accepted').map((person) => person.app))];
  return (
    <section aria-labelledby="follow-up">
      <div className={styles.head}>
        <div>
          <h2 id="follow-up">{heading(outstanding, late)}</h2>
          {outstanding > 0 && late > 0 && (
            <p>
              For {late.toLocaleString('en')} more, {lateFor.join(' and ') || 'the app'} accepted the event late.
            </p>
          )}
        </div>
        {people.length > 0 && <CopyOutstanding outstanding={outstanding} />}
      </div>

      {people.length > 0 && (
        <table className={styles.ledger}>
          <thead className="visuallyHidden">
            <tr>
              <th scope="col">Customer</th>
              <th scope="col">Order</th>
              <th scope="col">State</th>
            </tr>
          </thead>
          <tbody>
            {people.map((person) => (
              <Line key={person.email} person={person} />
            ))}
          </tbody>
        </table>
      )}
      {outstanding + late > people.length && (
        <p className={styles.more}>Showing {people.length} of {(outstanding + late).toLocaleString('en')}. The copied list has everyone outstanding.</p>
      )}
      {unnamed > 0 && <p className={styles.more}>{count(unnamed, 'delayed event')} with no customer we could read.</p>}
      <p className={`${styles.limits} quiet small`}>
        {watched.length
          ? `Accepted means ${watched.join(' or ')} answered “OK” (a 2xx status). It doesn't prove the order was made. This covers events that reached Backstop.`
          : 'None of your apps is marked as one your customers would notice, so nobody is listed here.'}
      </p>
    </section>
  );
}

function heading(outstanding: number, late: number): string {
  if (outstanding) return `${count(outstanding, 'customer')} ${outstanding === 1 ? 'is' : 'are'} still waiting`;
  if (late) return `Nobody is waiting. ${late === 1 ? "1 customer's" : `${late.toLocaleString('en')} customers'`} events were late`;
  return 'No customer to follow up';
}

function CopyOutstanding({ outstanding }: { outstanding: number }) {
  const { api } = useStore();
  const [copied, setCopied] = useState(false);
  const copy = useAction(async () => {
    const { text } = await request<{ text: string }>(`${api}/follow-up`);
    await navigator.clipboard.writeText(text).catch(() => {
      throw new Error("Your browser didn't allow copying.");
    });
    setCopied(true);
    setTimeout(() => setCopied(false), 3_000);
  });
  return (
    <div className={styles.copy}>
      <Button disabled={!outstanding} busy={copy.busy} onClick={copy.run}>
        {copied ? 'Copied' : outstanding ? 'Copy outstanding' : 'Nobody outstanding'}
      </Button>
      {copy.error && <p role="alert">{copy.error}</p>}
      <span className="visuallyHidden" role="status">{copied ? `${count(outstanding, 'customer')} copied.` : ''}</span>
    </div>
  );
}

/** Breaks before the @ when it doesn't fit, not in the middle of a word. */
function Email({ address }: { address: string }) {
  const at = address.lastIndexOf('@');
  return at < 1 ? address : <>{address.slice(0, at)}<wbr />{address.slice(at)}</>;
}

const ORDERS_SHOWN = 3;

function orders(refs: string[]) {
  if (!refs.length) return <span className="quiet">No order number</span>;
  const more = refs.length - ORDERS_SHOWN;
  return refs.slice(0, ORDERS_SHOWN).join(', ') + (more > 0 ? ` and ${more} more` : '');
}

function Line({ person }: { person: Person }) {
  const { token } = useStore();
  return (
    <tr>
      <th scope="row">
        <Link href={`/w/${token}/events?q=${encodeURIComponent(person.email)}`}>{person.name ?? <Email address={person.email} />}</Link>
        {person.name && <span className="quiet small"><Email address={person.email} /></span>}
      </th>
      <td className={styles.orders}>{orders(person.orders)}</td>
      <td className={styles.state}>
        {person.state === 'accepted' && person.acceptedAt && <Stamp>Accepted {clock(person.acceptedAt)}</Stamp>}
        {person.state === 'trying' && <Mark state="trying" />}
        {person.state === 'needs_you' && <Mark state="needs_you">Turned down{person.status ? `, ${person.status}` : ''}</Mark>}
      </td>
    </tr>
  );
}
