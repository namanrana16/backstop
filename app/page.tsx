import Front from './Front';

// Check the runtime environment on the server. Never send a connection string to the browser.
export const dynamic = 'force-dynamic';

export default function Home() {
  return <Front configured={Boolean(process.env.DATABASE_URL)} />;
}
