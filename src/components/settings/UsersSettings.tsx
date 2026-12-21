'use client';

import { useCallback, useEffect, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';

type Role = 'superadmin' | 'technical' | 'user';
type UserRow = { userId: string; username: string; displayName: string; role: Role; effectiveRole: Role; lockedBySetting: boolean; lastSeen: number };
const ERROR_CODES = ['LOCKED', 'LAST_SUPERADMIN', 'NOT_FOUND'];

export function UsersSettings() {
  const t = useTranslations('settings.users');
  const format = useFormatter();
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [status, setStatus] = useState<{ userId: string; text: string; ok: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/users', { cache: 'no-store' });
      if (!res.ok) throw new Error('load');
      setUsers(((await res.json()) as { users: UserRow[] }).users);
    } catch {
      setLoadFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const change = async (userId: string, role: Role) => {
    setBusyId(userId); setStatus(null);
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role }),
      });
      if (res.ok) {
        setUsers(((await res.json()) as { users: UserRow[] }).users);
        setStatus({ userId, text: t('saved'), ok: true });
      } else {
        const code = ((await res.json().catch(() => null)) as { code?: string } | null)?.code ?? '';
        setStatus({ userId, text: t(ERROR_CODES.includes(code) ? `error_${code}` : 'error_other'), ok: false });
      }
    } catch {
      setStatus({ userId, text: t('error_other'), ok: false });
    }
    setBusyId(null);
  };

  if (loadFailed) return <p className="g-empty" role="alert">{t('loadError')}</p>;
  if (!users) return <p className="g-empty">{t('loading')}</p>;

  return (
    <div className="s-page">
      <h1 className="g-title">{t('title')}</h1>
      <p className="s-hint">{t('intro')}</p>
      {users.length === 0 ? <p className="g-empty">{t('empty')}</p> : (
        <table className="g-glass s-users">
          <thead>
            <tr><th scope="col">{t('colName')}</th><th scope="col">{t('colRole')}</th><th scope="col">{t('colLastSeen')}</th></tr>
          </thead>
          <tbody>
            {users.map((u) => {
              const name = u.displayName || u.username || u.userId;
              const mine = status?.userId === u.userId ? status : null;
              return (
                <tr key={u.userId}>
                  <td><strong>{name}</strong>{u.username && u.username !== name && <div className="s-hint">{u.username}</div>}</td>
                  <td>
                    <select className="s-input" aria-label={t('roleFor', { name })} value={u.effectiveRole}
                      disabled={u.lockedBySetting || busyId === u.userId}
                      onChange={(e) => void change(u.userId, e.target.value as Role)}>
                      <option value="user">{t('user')}</option>
                      <option value="technical">{t('technical')}</option>
                      <option value="superadmin">{t('superadmin')}</option>
                    </select>
                    {u.lockedBySetting && <div className="s-hint">{t('locked')}</div>}
                    {mine && <div className={mine.ok ? 's-msg' : 's-msg s-msg--bad'} role={mine.ok ? 'status' : 'alert'}>{mine.text}</div>}
                  </td>
                  <td>{format.dateTime(new Date(u.lastSeen), { dateStyle: 'medium', timeStyle: 'short' })}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
