import { cookies } from 'next/headers';
import { nameOf } from '@/lib/api';
import { database } from '@/lib/db';
import { COOKIE, type Offer, offers, readOpened } from '@/lib/opened';
import Front from './Front';

// Check the runtime environment on the server. Never send a connection string to the browser.
export const dynamic = 'force-dynamic';

export default async function Home() {
  const configured = Boolean(process.env.DATABASE_URL);
  const opened = readOpened((await cookies()).get(COOKIE)?.value);
  let back: Offer[] = [];
  // Without the database this page still has to say what Backstop is.
  if (configured && opened.length) back = await offers(database(), opened).catch((error) => (console.error('Could not look up workspaces:', nameOf(error)), []));
  return <Front configured={configured} back={back} remembers={opened.length > 0} />;
}
