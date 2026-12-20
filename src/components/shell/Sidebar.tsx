'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import type { ChatSummary } from '@/lib/chats';

export type SidebarReport = { id: string; name: string; description: string };
export type SidebarProps = {
  chats: ChatSummary[];
  currentChatId?: string | null;
  onRename?(id: string, title: string): void;
  onDelete?(id: string): void;
  reports: SidebarReport[];
  onAsk(q: string): void;
  onNew(): void;
  user: { displayName: string };
  /** Shows the Settings link (admins only). */
  isAdmin?: boolean;
  /** Reports state from the wrapper; omitted in tests. */
  status?: 'loading' | 'ready' | 'error';
  /** Drawer state under 900px. */
  open?: boolean;
  onClose?: () => void;
};

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('') || '?';

export function Sidebar({ chats, currentChatId = null, onRename, onDelete, reports, onAsk, onNew, user, isAdmin = false, status = 'ready', open = false, onClose }: SidebarProps) {
  const t = useTranslations('sidebar');
  const app = useTranslations('app');
  const [shown, setShown] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const act = (fn: () => void) => () => { fn(); onClose?.(); };

  return (
    <>
      <button type="button" className={`g-backdrop${open ? ' is-open' : ''}`} aria-label={t('close')} tabIndex={open ? 0 : -1} onClick={onClose} />
      <aside className={`g-sidebar g-glass${open ? ' is-open' : ''}`}>
        <div className="g-brand">
          <div className="g-brand-mark" aria-hidden="true">◆</div>
          <div>
            <div className="g-brand-name">{app('name')}</div>
            <span className="g-bo-tag">{app('tag')}</span>
          </div>
        </div>
        <button type="button" className="g-btn g-btn--primary g-newchat" onClick={act(onNew)}>
          <span aria-hidden="true">＋</span> {t('newQuestion')}
        </button>
        <nav className="g-nav" aria-label={app('name')}>
          <span className="g-nav-label">{t('chats')}</span>
          {chats.length === 0 && <p className="g-empty">{t('noChats')}</p>}
          {chats.map((c) => {
            const current = c.id === currentChatId;
            if (editing?.id === c.id) {
              const save = () => { const v = editing.title.trim(); if (v && v !== c.title) onRename?.(c.id, v.slice(0, 80)); setEditing(null); };
              return (
                <form key={c.id} className="g-nav-row" onSubmit={(e) => { e.preventDefault(); save(); }}>
                  <input className="g-nav-input" autoFocus aria-label={t('renameLabel')} maxLength={80} value={editing.title}
                    onChange={(e) => setEditing({ id: c.id, title: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Escape') setEditing(null); }} />
                  <button type="submit" className="g-info-btn" aria-label={t('save')}><span aria-hidden="true">✓</span></button>
                </form>
              );
            }
            if (confirming === c.id) {
              return (
                <div key={c.id} className="g-nav-row" role="group" aria-label={t('deleteConfirm')}>
                  <span className="g-nav-text">{t('deleteConfirm')}</span>
                  <button type="button" className="g-btn" onClick={() => { setConfirming(null); onDelete?.(c.id); }}>{t('delete')}</button>
                  <button type="button" className="g-btn" onClick={() => setConfirming(null)}>{t('cancel')}</button>
                </div>
              );
            }
            return (
              <div key={c.id} onKeyDown={(e) => { if (e.key === 'Escape' && menu === c.id) setMenu(null); }}>
                <div className="g-nav-row">
                  <Link href={`/c/${c.id}`} className={`g-nav-item${current ? ' active' : ''}`} aria-current={current ? 'page' : undefined} onClick={() => onClose?.()}>
                    <span className="g-dot" aria-hidden="true" />
                    <span className="g-nav-text">{c.title}</span>
                  </Link>
                  <button type="button" className="g-info-btn" aria-label={t('chatMenu', { title: c.title })}
                    aria-expanded={menu === c.id} onClick={() => setMenu(menu === c.id ? null : c.id)}>
                    <span aria-hidden="true">⋯</span>
                  </button>
                </div>
                {menu === c.id && (
                  <div className="g-nav-row">
                    <button type="button" className="g-btn" onClick={() => { setMenu(null); setEditing({ id: c.id, title: c.title }); }}>{t('rename')}</button>
                    <button type="button" className="g-btn" onClick={() => { setMenu(null); setConfirming(c.id); }}>{t('delete')}</button>
                  </div>
                )}
              </div>
            );
          })}
          <span className="g-nav-label" id="sidebar-reports" tabIndex={-1}>{t('reports')}</span>
          {status === 'loading' && <p className="g-empty">{t('loadingReports')}</p>}
          {status === 'error' && <p className="g-empty" role="alert">{t('reportsError')}</p>}
          {status === 'ready' && reports.length === 0 && <p className="g-empty">{t('noReports')}</p>}
          {reports.map((r) => {
            const expanded = shown === r.id;
            return (
              <div key={r.id}>
                <div className="g-nav-row">
                  <button type="button" className="g-nav-item" onClick={act(() => onAsk(t('starter', { name: r.name })))}>
                    <span className="g-nav-text">{r.name}</span>
                  </button>
                  <button type="button" className="g-info-btn" aria-label={t('about', { name: r.name })}
                    aria-expanded={expanded} onClick={() => setShown(expanded ? null : r.id)}>
                    <span aria-hidden="true">ⓘ</span>
                  </button>
                </div>
                {expanded && <p className="g-info">{r.description || '—'}</p>}
              </div>
            );
          })}
        </nav>
        {isAdmin && (
          <Link className="g-btn g-settings-link" href="/settings" onClick={() => onClose?.()}>{t('settings')}</Link>
        )}
        <div className="g-side-foot">
          <div className="g-avatar" aria-hidden="true">{initials(user.displayName)}</div>
          <div className="g-who"><b>{user.displayName}</b><span>{t('signedIn')}</span></div>
          {/* An API route (clears the session, then redirects): a plain link. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a className="g-btn" href="/api/auth/logout">{t('signOut')}</a>
        </div>
      </aside>
    </>
  );
}
