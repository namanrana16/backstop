'use client';

import Link from 'next/link';
import { Fragment, useState } from 'react';
import { count } from '@/lib/sentence';
import type { AppView, FollowUp, Person } from '@/lib/view';
import { OTHER_ORDER } from '@/lib/words';
import styles from './FollowUpList.module.css';
import { Button } from './Button';
import { clock, request, useAction } from './live';
import { Mark, Stamp } from './Mark';
import { Name } from './Name';
import { useStore } from './Shell';

/** Section 6 of the spec: customers Riya may need to write to. */
export function FollowUpList({ followUp, apps }: { followUp: FollowUp; apps: AppView[] }) {
  const watched = [...new Set([...apps.filter((app) => app.customersNotice).map((app) => app.name), ...followUp.people.map((person) => person.app)])];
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
        {people.length > 0 && <CopyList people={outstanding + late} mixed={outstanding > 0 && late > 0} />}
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
              <Line key={person.key} person={person} />
            ))}
          </tbody>
        </table>
      )}
      {outstanding + late > people.length && (
        <p className={styles.more}>Showing {people.length} of {(outstanding + late).toLocaleString('en')}. The copied list has everyone.</p>
      )}
      {unnamed > 0 && <p className={styles.more}>{count(unnamed, 'delayed event')} with no customer we could read.</p>}
      <p className={`${styles.limits} quiet small`}>
        {watched.length
          ? `Accepted means ${watched.join(' or ')} answered “OK” (a 2xx status). It doesn't prove the order was made. This covers events that reached Backstop, and we read customers only from Stripe payments and checkouts, and Shopify orders.`
          : 'None of your apps is marked as one your customers would notice, so nobody is listed here.'}
        {people.length > 0 && ' We group by email. Without one we use the sender and order number, or list events separately. Check for duplicates before writing.'}
      </p>
    </section>
  );
}

function heading(outstanding: number, late: number): string {
  if (outstanding) return `${count(outstanding, 'customer')} ${outstanding === 1 ? 'is' : 'are'} still waiting`;
  // Not "nobody is waiting": a new event may be on its way, and it only counts here once it is late.
  if (late) return `${late === 1 ? "1 customer's" : `${late.toLocaleString('en')} customers'`} events were accepted late`;
  return 'No customer to follow up';
}

function CopyList({ people, mixed }: { people: number; mixed: boolean }) {
  const { api } = useStore();
  const [copied, setCopied] = useState(false);
  /** The text, if the browser wouldn't take it. Some only allow copying in the very moment of the click. */
  const [byHand, setByHand] = useState<string | null>(null);
  const copy = useAction(async () => {
    setByHand(null);
    const zone = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const { text } = await request<{ text: string }>(`${api}/follow-up?tz=${zone}`);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      setByHand(text);
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 3_000);
  });
  return (
    <div className={styles.copy}>
      <Button busy={copy.busy} onClick={copy.run}>
        {/* Some of them may need nothing any more. The list says which. */}
        {copied ? 'Copied' : mixed ? `Copy all ${people.toLocaleString('en')}, each with its state` : `Copy ${count(people, 'customer')}`}
      </Button>
      {copy.error && <p role="alert">{copy.error}</p>}
      {byHand !== null && (
        <label className={styles.byHand}>
          <span role="alert">Your browser didn&apos;t allow copying. Copy it from here:</span>
          <textarea readOnly autoFocus rows={5} value={byHand} onFocus={(event) => event.currentTarget.select()} />
        </label>
      )}
      <span className="visuallyHidden" role="status">{copied ? `${count(people, 'customer')} copied.` : ''}</span>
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
  return (
    <>
      {refs.slice(0, ORDERS_SHOWN).map((ref, index) => <Fragment key={ref}>{index > 0 && ', '}<bdi>{ref}</bdi></Fragment>)}
      {more > 0 && ` and ${more} more`}
    </>
  );
}

function Line({ person }: { person: Person }) {
  const { token } = useStore();
  const { name, email } = person;
  const order = person.orders[0] ?? person.others[0]?.order;
  return (
    <tr>
      <th scope="row">
        <Link href={`/w/${token}/events?q=${encodeURIComponent((email ?? name ?? order ?? '').slice(0, 200).replace(/[\uD800-\uDBFF]$/, ''))}`}>
          {name ? <Name>{name}</Name> : email ? <Email address={email} /> : <>Order <bdi>{order}</bdi></>}
        </Link>
        {name && email && <span className="quiet small"><Email address={email} /></span>}
        {!email && <span className="quiet small">No email in the event</span>}
      </th>
      <td className={styles.orders}>
        {!person.orders.length && person.others.length > 0 ? 'An event with no order number' : orders(person.orders)}
        {person.others.slice(0, ORDERS_SHOWN).map(({ order, state }) => (
          <span key={order} className="quiet small"><bdi>{order}</bdi> {OTHER_ORDER[state]}</span>
        ))}
      </td>
      <td className={styles.state}>
        {person.state === 'accepted' && person.acceptedAt && <Stamp>Accepted {clock(person.acceptedAt)}</Stamp>}
        {person.state === 'trying' && <Mark state={person.tried ? 'trying' : 'waiting'} />}
        {person.state === 'needs_you' && <Mark state="needs_you">Turned down{person.status ? `, ${person.status}` : ''}</Mark>}
      </td>
    </tr>
  );
}
