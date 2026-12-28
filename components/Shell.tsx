'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { PracticeMode } from '@/lib/types';
import type { NowView } from '@/lib/view';
import { Button } from './Button';
import { isTyping, request, useAction, useLive } from './live';
import { Panel } from './Panel';
import { Stale } from './Stale';
import styles from './Shell.module.css';

interface StoreContext {
  token: string;
  api: string;
  now: NowView | undefined;
  refresh: () => Promise<unknown>;
  modes: ReturnType<typeof usePracticeModes>;
  openPanel: () => void;
  /** Opens the panel at the messages, wherever it was. */
  showAlerts: () => void;
}

const Store = createContext<StoreContext | null>(null);

export function useStore(): StoreContext {
  const store = useContext(Store);
  if (!store) throw new Error('useStore needs a Shell around it.');
  return store;
}

/** Keep each app's latest choice and its single in-flight save alive across panel closes. */
function usePracticeModes(api: string, refresh: () => Promise<unknown>) {
  const pending = useRef(new Map<string, PracticeMode>());
  const [apps, setApps] = useState<Record<string, { choice?: PracticeMode; error?: string }>>({});
  const choose = async (id: string, choice: PracticeMode) => {
    const latest = pending.current;
    const saving = latest.has(id);
    latest.set(id, choice);
    setApps((state) => ({ ...state, [id]: { choice } }));
    if (saving) return;

    while (latest.has(id)) {
      const mode = latest.get(id)!;
      let error: string | undefined;
      try {
        await request(`${api}/practice/apps/${id}`, { method: 'PATCH', body: { mode } });
        if (latest.get(id) === mode) await refresh();
      } catch (problem) {
        error = (problem as Error).message;
      }
      if (latest.get(id) !== mode) continue;
      latest.delete(id);
      setApps((state) => ({ ...state, [id]: { error } }));
    }
  };
  return { apps, choose, saving: Object.values(apps).some((app) => app.choice) };
}

/** Everything around a workspace's pages. It also holds the live state, so the panel works on every page. */
export function Shell({ token, children }: { token: string; children: ReactNode }) {
  const api = `/api/w/${token}`;
  const { data: now, error, offline, refresh } = useLive<NowView>(`${api}/now`);
  const modes = usePracticeModes(api, refresh);
  const [panel, setPanel] = useState(false);
  const [opened, setOpened] = useState(false);
  if (panel && !opened) setOpened(true);
  const [alertsAsked, setAlertsAsked] = useState(0);
  const showAlerts = () => {
    setPanel(true);
    setAlertsAsked((times) => times + 1);
  };
  const opener = useRef<HTMLButtonElement>(null);
  const router = useRouter();
  const path = usePathname();
  const onEvents = path.includes('/events');

  const close = useCallback(() => {
    setPanel(false);
    // The button is back only after this render.
    requestAnimationFrame(() => opener.current?.focus());
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && panel) close();
      if (event.key !== '/' || isTyping(event.target as HTMLElement) || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      const search = document.getElementById('search');
      if (search) search.focus();
      else if (!offline) router.push(`/w/${token}/events#search`);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panel, close, router, token, offline]);

  // Offline, a link would end on the browser's own error page, and what is on screen would be gone. The line at the top says so.
  const stay = (event: MouseEvent) => {
    if (offline && (event.target as Element).closest('a')) event.preventDefault();
  };

  // Once for each time the page is opened. It costs the way back and nothing else if it fails, so nothing is said.
  const loaded = Boolean(now);
  useEffect(() => {
    if (loaded) request(`${api}/remember`, { method: 'POST', body: {} }).catch(() => {});
  }, [loaded, api]);

  if (error?.status === 404) return <Missing />;

  return (
    <Store.Provider value={{ token, api, now, refresh, modes, openPanel: () => setPanel(true), showAlerts }}>
      <div className={panel ? `${styles.frame} ${styles.withPanel}` : styles.frame} onClickCapture={stay}>
        <div className={styles.main}>
          <header className={styles.header}>
            <Link href={`/w/${token}`} className={styles.name}>
              Backstop
            </Link>
            <nav aria-label="Pages">
              <Link href={`/w/${token}`} aria-current={onEvents ? undefined : 'page'}>
                Now
              </Link>
              <Link href={`/w/${token}/events`} aria-current={onEvents ? 'page' : undefined}>
                Events
              </Link>
            </nav>
            <button ref={opener} className="button" hidden={panel} onClick={() => setPanel(true)}>
              {now && !now.practice ? 'Connect' : 'Practice'}
            </button>
          </header>
          {now && <Stale at={now.at} offline={offline} error={error} />}
          <main className={styles.content}>
            {error && !now ? <p role="alert">{error.message}</p> : children}
          </main>
        </div>
        {/* Closed, it is only hidden: what it is sending goes on, and it has to say how that ended. */}
        {opened && <div hidden={!panel}><Panel open={panel} onClose={close} alertsAsked={alertsAsked} /></div>}
      </div>
    </Store.Provider>
  );
}

function Missing() {
  const open = useAction(async () => {
    const { token } = await request<{ token: string }>('/api/workspaces', { method: 'POST' });
    window.location.assign(`/w/${token}`);
  });
  return (
    <main className={styles.missing}>
      <h1>This workspace doesn&apos;t exist, or it was cleared.</h1>
      <p>Practice stores are removed 7 days after the last visit, or after one day when there is little room. Check the address if you copied it by hand. A link that got out may have been replaced: ask whoever runs this Backstop.</p>
      <Button primary busy={open.busy} onClick={open.run}>
        Open a new practice store
      </Button>
      {open.error && <p role="alert">{open.error}</p>}
    </main>
  );
}
