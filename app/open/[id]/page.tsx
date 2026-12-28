import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { database } from '@/lib/db';
import { COOKIE, readOpened, wayTo } from '@/lib/opened';
import AskLink from './AskLink';

export const metadata: Metadata = { title: 'Open your workspace · Backstop', robots: 'noindex' };

/** Where alerts lead. Whoever can read the channel can open this, so it says nothing about the workspace. */
export default async function OpenPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const way = await wayTo(database, id, readOpened((await cookies()).get(COOKIE)?.value), (await headers()).get('sec-fetch-dest'));
  if ('to' in way) redirect(way.to);
  return <AskLink id={id} later={way.ask === 'later'} />;
}
