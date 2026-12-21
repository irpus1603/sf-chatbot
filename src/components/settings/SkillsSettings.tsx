'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { catalogCall, id15, type CatalogView, type SkillRow } from './catalogApi';

const ERRORS = ['UNKNOWN_REPORT', 'LIMIT', 'BAD_REQUEST', 'NOT_FOUND'];
type Msg = { text: string; ok: boolean } | null;
type Form = { slug: string | null; name: string; whenToUse: string; instructions: string; reportIds: string[]; enabled: boolean };
const EMPTY: Form = { slug: null, name: '', whenToUse: '', instructions: '', reportIds: [], enabled: true };

function slugFor(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'skill';
  let slug = base;
  for (let i = 2; taken.has(slug); i++) slug = `${base}-${i}`;
  return slug;
}

/** `children` render at the bottom of the page (the Salesforce agent section). */
export function SkillsSettings({ children }: { children?: React.ReactNode } = {}) {
  const t = useTranslations('settings.skills');
  const [view, setView] = useState<CatalogView | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [form, setForm] = useState<Form>(EMPTY);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/catalog', { cache: 'no-store' });
      if (!res.ok) throw new Error('load');
      setView((await res.json()) as CatalogView);
    } catch { setLoadFailed(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // The agent section (children) does not depend on the catalog: shown while loading and on failure too.
  if (loadFailed) return <div className="s-page"><p className="g-empty" role="alert">{t('loadError')}</p>{children}</div>;
  if (!view) return <div className="s-page"><p className="g-empty">{t('loading')}</p>{children}</div>;

  const usable = view.reports.filter((r) => r.supported);
  const nameOf = (id: string) => view.reports.find((r) => id15(r.id) === id15(id))?.name ?? id;
  const report = async (call: Promise<Awaited<ReturnType<typeof catalogCall>>>, ok: string) => {
    const res = await call;
    if ('view' in res) { setView(res.view); setMsg({ text: ok, ok: true }); } else {
      setMsg({ text: t(ERRORS.includes(res.code) ? `error_${res.code}` : 'error_other'), ok: false });
    }
    return 'view' in res;
  };
  const valid = form.name.trim() && form.whenToUse.trim() && form.instructions.trim() && form.reportIds.length > 0;
  const save = async () => {
    const slug = form.slug ?? slugFor(form.name, new Set(view.skills.map((s) => s.slug)));
    const done = await report(catalogCall('/api/admin/catalog', 'PUT', { skill: {
      slug, name: form.name.trim(), whenToUse: form.whenToUse.trim(), instructions: form.instructions.trim(),
      reportIds: form.reportIds.map(id15), enabled: form.enabled,
    } }), t('saved'));
    if (done) setForm(EMPTY);
  };
  const edit = (s: SkillRow) => setForm({ slug: s.slug, name: s.name, whenToUse: s.whenToUse, instructions: s.instructions, reportIds: s.reportIds.map(id15), enabled: s.enabled });
  const toggleReport = (id: string, on: boolean) =>
    setForm((f) => ({ ...f, reportIds: on ? [...f.reportIds, id] : f.reportIds.filter((x) => x !== id) }));

  return (
    <div className="s-page">
      <h1 className="g-title">{t('title')}</h1>
      <p className="s-hint">{t('intro')}</p>
      {view.skills.length === 0 ? <p className="g-empty">{t('empty')}</p> : (
        <ul className="s-grid" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {view.skills.map((s) => (
            <li key={s.slug} className="g-glass s-card">
              <div className="s-card__head">
                <h3 className="s-card__title">{s.name}</h3>
                {!s.enabled && <span className="g-bo-tag">{t('disabled')}</span>}
              </div>
              <p className="s-hint">{s.whenToUse}</p>
              <p className="s-hint">{t('usesReports', { names: s.reportIds.map(nameOf).join(', ') })}</p>
              {confirming === s.slug ? (
                <div className="s-actions" role="group" aria-label={t('confirmDeleteFor', { name: s.name })}>
                  <span className="s-msg">{t('confirmDelete')}</span>
                  <button type="button" className="g-btn" onClick={() => { setConfirming(null); void report(catalogCall('/api/admin/catalog', 'PUT', { deleteSkill: s.slug }), t('deleted')); }}>{t('confirmYes')}</button>
                  <button type="button" className="g-btn" onClick={() => setConfirming(null)}>{t('cancel')}</button>
                </div>
              ) : (
                <div className="s-actions">
                  <button type="button" className="g-btn" aria-label={t('editFor', { name: s.name })} onClick={() => edit(s)}>{t('edit')}</button>
                  <button type="button" className="g-btn" aria-label={t('deleteFor', { name: s.name })} onClick={() => setConfirming(s.slug)}>{t('delete')}</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <section className="g-glass s-card" aria-labelledby="skill-h">
        <h2 className="s-card__title" id="skill-h">{form.slug ? t('editTitle') : t('newTitle')}</h2>
        <div className="s-field">
          <label htmlFor="sk-name">{t('name')}</label>
          <input id="sk-name" className="s-input" maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>
        <div className="s-field">
          <label htmlFor="sk-when">{t('whenToUse')}</label>
          <textarea id="sk-when" className="s-input" rows={2} maxLength={300} value={form.whenToUse} onChange={(e) => setForm({ ...form, whenToUse: e.target.value })} />
        </div>
        <fieldset className="s-field">
          <legend>{t('reports')}</legend>
          {usable.length === 0 && <span className="s-hint">{t('noReports')}</span>}
          {usable.map((r) => (
            <label key={r.id} className="s-saved">
              <input type="checkbox" checked={form.reportIds.includes(id15(r.id))} disabled={!form.reportIds.includes(id15(r.id)) && form.reportIds.length >= 5} onChange={(e) => toggleReport(id15(r.id), e.target.checked)} />
              {r.name}
            </label>
          ))}
          <span className="s-hint">{t('reportsHint')}</span>
        </fieldset>
        <div className="s-field">
          <label htmlFor="sk-ins">{t('instructions')}</label>
          <textarea id="sk-ins" className="s-input" rows={4} maxLength={2000} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} />
        </div>
        <label className="s-saved">
          <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
          {t('enabled')}
        </label>
        <div className="s-actions">
          <button type="button" className="g-btn g-btn--primary" disabled={!valid} onClick={() => void save()}>{t('save')}</button>
          {form.slug && <button type="button" className="g-btn" onClick={() => setForm(EMPTY)}>{t('cancel')}</button>}
        </div>
        {msg && <p className={msg.ok ? 's-msg' : 's-msg s-msg--bad'} role="status">{msg.text}</p>}
      </section>
      {children}
    </div>
  );
}
