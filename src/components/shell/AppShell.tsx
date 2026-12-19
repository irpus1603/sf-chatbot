'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { parseRecent, RECENT_KEY } from '@/lib/recent';
import { readStored, subscribeStored } from '@/lib/storage';
import { Ambient } from './Ambient';
import { Sidebar, type SidebarReport } from './Sidebar';
import { TopBar } from './TopBar';

/* What the chat screen (Task 12) reads from the shell: the text the sidebar put in the
   box, and a counter that changes on "New question" so the screen can clear itself. */
type ShellState = { draft: string; draftId: number; newId: number };
const ShellContext = createContext<ShellState>({ draft: '', draftId: 0, newId: 0 });
export const useShell = () => useContext(ShellContext);

function useReports() {
  const router = useRouter();
  const [reports, setReports] = useState<SidebarReport[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    let live = true;
    fetch('/api/reports', { cache: 'no-store' })
      .then(async (res) => {
        if (res.status === 401) { router.replace('/login'); return; }
        if (!res.ok) throw new Error('reports');
        const body = (await res.json()) as { reports: SidebarReport[] };
        if (live) { setReports(body.reports); setStatus('ready'); }
      })
      .catch(() => { if (live) setStatus('error'); });
    return () => { live = false; };
  }, [router]);
  return { reports, status };
}

export function AppShell({ displayName, children }: { displayName: string; children: React.ReactNode }) {
  const t = useTranslations('app');
  const { reports, status } = useReports();
  const rawRecent = useSyncExternalStore(subscribeStored, () => readStored(RECENT_KEY), () => null);
  const recent = useMemo(() => parseRecent(rawRecent), [rawRecent]);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<ShellState>({ draft: '', draftId: 0, newId: 0 });
  const onAsk = useCallback((q: string) => setState((s) => ({ ...s, draft: q, draftId: s.draftId + 1 })), []);
  const onNew = useCallback(() => setState((s) => ({ draft: '', draftId: s.draftId + 1, newId: s.newId + 1 })), []);

  return (
    <div className="app-glass shell">
      <Ambient />
      <div className="g-app">
        <Sidebar recent={recent} reports={reports} status={status} onAsk={onAsk} onNew={onNew}
          user={{ displayName }} open={open} onClose={() => setOpen(false)} />
        <section className="g-main">
          <TopBar title={t('title')} menuOpen={open} onMenu={() => setOpen((o) => !o)} />
          <div className="g-content">
            <ShellContext.Provider value={state}>{children}</ShellContext.Provider>
          </div>
        </section>
      </div>
    </div>
  );
}
