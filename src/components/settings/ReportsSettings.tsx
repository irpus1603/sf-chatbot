'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { catalogCall, type CatalogResult, type CatalogView, type ReportRow } from './catalogApi';

const MAX_OBJECTS = 10;
const MAX_FIELDS = 30;
const ERRORS = ['BAD_LINK', 'NOT_FOUND', 'LIMIT', 'BAD_REQUEST'];
type Msg = { text: string; ok: boolean } | null;
type Obj = { name: string; label: string };
type Fld = { name: string; label: string; type: string };

function ReportItem({ r, onChange }: { r: ReportRow; onChange: (call: Promise<CatalogResult>) => Promise<CatalogResult> }) {
  const t = useTranslations('settings.reports');
  const [notes, setNotes] = useState(r.notes);
  const [rowMsg, setRowMsg] = useState<Msg>(null);
  const finish = async (call: Promise<CatalogResult>, showOk: boolean) => {
    const res = await onChange(call);
    if ('view' in res) setRowMsg(showOk ? { text: t('saved'), ok: true } : null);
    else setRowMsg({ text: t(ERRORS.includes(res.code) ? `error_${res.code}` : 'error_other'), ok: false });
  };
  const put = (report: Record<string, unknown>, showOk = false) =>
    finish(catalogCall('/api/admin/catalog', 'PUT', { report: { id: r.id, ...report } }), showOk);
  return (
    <li className="g-glass s-card">
      <div className="s-card__head">
        <div>
          <h3 className="s-card__title">{r.name}</h3>
          <p className="s-hint">{r.folder || t('addedFolder')} · {r.format}</p>
        </div>
        {r.supported ? (
          <label className="s-saved">
            <input type="checkbox" role="switch" checked={r.enabled} aria-label={t('enabledFor', { name: r.name })}
              onChange={(e) => void put({ enabled: e.target.checked })} />
            {r.enabled ? t('on') : t('off')}
          </label>
        ) : <span className="g-bo-tag">{t('unsupported')}</span>}
      </div>
      <div className="s-field">
        <label htmlFor={`n-${r.id}`}>{t('notes')}</label>
        <textarea id={`n-${r.id}`} className="s-input" rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      <div className="s-actions">
        <button type="button" className="g-btn" disabled={notes === r.notes} aria-label={t('saveNotesFor', { name: r.name })}
          onClick={() => void put({ notes }, true)}>{t('saveNotes')}</button>
        {r.added && (
          <button type="button" className="g-btn" aria-label={t('removeFor', { name: r.name })}
            onClick={() => void finish(catalogCall(`/api/admin/catalog/reports?id=${encodeURIComponent(r.id)}`, 'DELETE'), false)}>{t('remove')}</button>
        )}
      </div>
      {rowMsg && <p className={rowMsg.ok ? 's-msg' : 's-msg s-msg--bad'} role={rowMsg.ok ? 'status' : 'alert'}>{rowMsg.text}</p>}
    </li>
  );
}

function RecordsBlock({ view, apply }: { view: CatalogView; apply: (r: CatalogResult) => void }) {
  const t = useTranslations('settings.reports');
  const [chosen, setChosen] = useState<Record<string, string[]>>(() =>
    Object.fromEntries(Object.entries(view.records.objects).map(([k, v]) => [k, v.fields])));
  const [objects, setObjects] = useState<Obj[]>([]);
  const [fields, setFields] = useState<Record<string, Fld[]>>({});
  const [pick, setPick] = useState('');
  const [msg, setMsg] = useState<Msg>(null);

  useEffect(() => {
    void fetch('/api/admin/catalog/objects', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null)).then((b: { objects?: Obj[] } | null) => setObjects(b?.objects ?? [])).catch(() => {});
  }, []);
  const names = Object.keys(chosen);
  const need = names.filter((n) => !fields[n]);
  useEffect(() => {
    for (const n of need) {
      void fetch(`/api/admin/catalog/objects?name=${encodeURIComponent(n)}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null)).then((b: { fields?: Fld[] } | null) => setFields((f) => ({ ...f, [n]: b?.fields ?? [] }))).catch(() => setFields((f) => ({ ...f, [n]: [] })));
    }
  }, [need.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    const res = await catalogCall('/api/admin/catalog', 'PUT', { records: Object.fromEntries(Object.entries(chosen).map(([k, f]) => [k, { fields: f }])) });
    setMsg('view' in res ? { text: t('saved'), ok: true } : { text: t(ERRORS.includes(res.code) ? `error_${res.code}` : 'error_other'), ok: false });
    apply(res);
  };
  const toggle = (obj: string, f: string, on: boolean) =>
    setChosen((c) => ({ ...c, [obj]: on ? [...c[obj], f] : c[obj].filter((x) => x !== f) }));

  return (
    <section className="g-glass s-card" aria-labelledby="rec-h">
      <h2 className="s-card__title" id="rec-h">{t('recordsTitle')}</h2>
      <p className="s-hint">{t('recordsIntro')}</p>
      {names.map((n) => (
        <fieldset key={n} className="s-field">
          <legend><strong>{objects.find((o) => o.name === n)?.label ?? n}</strong></legend>
          {chosen[n].length >= MAX_FIELDS && <span className="s-hint">{t('maxFields')}</span>}
          {(fields[n] ?? []).map((f) => (
            <label key={f.name} className="s-saved">
              <input type="checkbox" checked={chosen[n].includes(f.name)} disabled={!chosen[n].includes(f.name) && chosen[n].length >= MAX_FIELDS} onChange={(e) => toggle(n, f.name, e.target.checked)} />
              {f.label} <span className="s-hint">{f.name}</span>
            </label>
          ))}
          <div className="s-actions">
            <button type="button" className="g-btn" aria-label={t('removeObjectFor', { name: n })}
              onClick={() => setChosen((c) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== n)))}>{t('removeObject')}</button>
          </div>
        </fieldset>
      ))}
      {names.length >= MAX_OBJECTS && <p className="s-hint">{t('maxObjects')}</p>}
      <div className="s-actions">
        <select className="s-input" aria-label={t('objectPick')} value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">{t('objectPlaceholder')}</option>
          {objects.filter((o) => !(o.name in chosen)).map((o) => <option key={o.name} value={o.name}>{o.label} ({o.name})</option>)}
        </select>
        <button type="button" className="g-btn" disabled={!pick || names.length >= MAX_OBJECTS} onClick={() => { setChosen((c) => ({ ...c, [pick]: [] })); setPick(''); }}>{t('addObject')}</button>
        <button type="button" className="g-btn g-btn--primary" onClick={() => void save()}>{t('saveRecords')}</button>
      </div>
      {msg && <p className={msg.ok ? 's-msg' : 's-msg s-msg--bad'} role="status">{msg.text}</p>}
    </section>
  );
}

export function ReportsSettings() {
  const t = useTranslations('settings.reports');
  const [view, setView] = useState<CatalogView | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [link, setLink] = useState('');
  const [msg, setMsg] = useState<Msg>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/catalog', { cache: 'no-store' });
      if (!res.ok) throw new Error('load');
      setView((await res.json()) as CatalogView);
    } catch { setLoadFailed(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const apply = (res: CatalogResult) => { if ('view' in res) setView(res.view); };
  const run = async (call: Promise<CatalogResult>) => {
    const res = await call;
    apply(res);
    return res;
  };
  const add = async () => {
    const res = await catalogCall('/api/admin/catalog/reports', 'POST', { link });
    if ('view' in res) setLink('');
    setMsg('view' in res ? { text: t('added'), ok: true } : { text: t(ERRORS.includes(res.code) ? `error_${res.code}` : 'error_other'), ok: false });
    apply(res);
  };

  if (loadFailed) return <p className="g-empty" role="alert">{t('loadError')}</p>;
  if (!view) return <p className="g-empty">{t('loading')}</p>;

  return (
    <div className="s-page">
      <h1 className="g-title">{t('title')}</h1>
      <p className="s-hint">{t('intro')}</p>
      {view.reports.length === 0 ? <p className="g-empty">{t('empty')}</p> : (
        <ul className="s-grid" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {view.reports.map((r) => <ReportItem key={r.id} r={r} onChange={run} />)}
        </ul>
      )}
      <p className="s-hint">{t('accessNote')}</p>
      <div className="g-glass s-card">
        <div className="s-field">
          <label htmlFor="add-link">{t('addLabel')}</label>
          <input id="add-link" className="s-input" value={link} placeholder="https://" autoComplete="off" onChange={(e) => setLink(e.target.value)} />
        </div>
        <div className="s-actions">
          <button type="button" className="g-btn" disabled={!link.trim()} onClick={() => void add()}>{t('add')}</button>
        </div>
        {msg && <p className={msg.ok ? 's-msg' : 's-msg s-msg--bad'} role="status">{msg.text}</p>}
      </div>
      <RecordsBlock view={view} apply={apply} />
    </div>
  );
}
