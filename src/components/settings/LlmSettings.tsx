'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { ProviderView, SettingsView } from '@/server/llm/settings';
import type { TestResult } from '@/server/llm/testProvider';
import { PROVIDER_IDS, PROVIDER_LABELS, VERTEX_REGION_RE, isCompleteSelection, type ProviderId } from '@/lib/providers';

const TEST_REASONS = ['auth', 'model', 'timeout', 'no_tools', 'unreachable', 'not_saved', 'other'] as const;
type PutBody = { provider: ProviderId; model?: string; baseUrl?: string; region?: string; apiKey?: string; clearKey?: boolean; makeActive?: boolean };

const PLACEHOLDERS: Record<ProviderId, string> = {
  openai: 'gpt-4.1', anthropic: 'claude-sonnet-5-5', gemini: 'gemini-2.5-pro', deepseek: 'deepseek-chat', sahabat: 'sahabat-llm', custom: 'your-model', vertex: 'gemini-2.5-flash',
};
const JSON_HEADERS = { 'content-type': 'application/json' };

async function putSettings(body: PutBody): Promise<SettingsView | { saField: string } | null> {
  try {
    const res = await fetch('/api/admin/llm', { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(body) });
    if (res.ok) return (await res.json()) as SettingsView;
    if (res.status === 400) {
      const e = (await res.json().catch(() => null)) as { code?: string; field?: unknown } | null;
      if (e?.code === 'SA_INVALID' && typeof e.field === 'string') return { saField: e.field };
    }
    return null;
  } catch {
    return null;
  }
}

function Card({ id, saved, active, onView }: { id: ProviderId; saved: ProviderView; active: boolean; onView(v: SettingsView): void }) {
  const t = useTranslations('settings');
  const label = PROVIDER_LABELS[id];
  const [model, setModel] = useState(saved.model);
  const [baseUrl, setBaseUrl] = useState(saved.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [region, setRegion] = useState(saved.region ?? '');
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  const typedKey = apiKey.trim();
  const vertex = id === 'vertex';
  const regionEdited = vertex && region.trim() !== (saved.region ?? '');
  const urlEdited = id === 'custom' && baseUrl.trim() !== (saved.baseUrl ?? '');
  const dirty = model.trim() !== saved.model || urlEdited || regionEdited || typedKey !== '';
  const complete = isCompleteSelection({ provider: id, model: saved.model, apiKey: saved.hasKey ? 'saved' : '', baseUrl: saved.baseUrl, region: saved.region ?? 'global' });
  // What Test would check after the save: a changed Custom URL drops the saved key.
  const testable = isCompleteSelection({
    provider: id, model: model.trim(),
    apiKey: typedKey || (saved.hasKey && !urlEdited ? 'saved' : ''),
    baseUrl: id === 'custom' ? baseUrl.trim() : undefined,
    region: vertex ? region.trim() || 'global' : undefined,
  });
  const showKeyInput = !saved.hasKey || replacing;

  const send = async (body: PutBody, clearInput: boolean): Promise<boolean> => {
    setBusy(true); setMessage(null);
    const next = await putSettings(body);
    setBusy(false);
    if (!next) { setMessage({ text: t('saveError'), ok: false }); return false; }
    if ('saField' in next) { setMessage({ text: t('saInvalid', { field: next.saField }), ok: false }); return false; }
    if (clearInput) { setApiKey(''); setReplacing(false); }
    onView(next as SettingsView);
    return true;
  };
  const base = (): PutBody => {
    const b: PutBody = { provider: id };
    if (model.trim()) b.model = model.trim();
    if (id === 'custom' && baseUrl.trim()) b.baseUrl = baseUrl.trim();
    if (vertex && region.trim()) b.region = region.trim();
    return b;
  };
  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    try { setApiKey(await file.text()); } catch { setMessage({ text: t('saveError'), ok: false }); }
  };
  const save = async () => {
    if (vertex && region.trim() && !VERTEX_REGION_RE.test(region.trim())) { setMessage({ text: t('regionHint'), ok: false }); return false; }
    if (model.includes('://')) { setMessage({ text: t('modelIsUrl'), ok: false }); return false; }
    const b = base();
    if (typedKey) b.apiKey = typedKey;
    return send(b, true);
  };
  const test = async () => {
    // The page saves first and then tests, so Test never approves a key that was not saved.
    if (dirty && !(await save())) return;
    setBusy(true); setMessage(null);
    try {
      const res = await fetch('/api/admin/llm/test', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ provider: id }) });
      const r = (await res.json().catch(() => null)) as TestResult | null;
      if (res.status === 401) setMessage({ text: t('test_session'), ok: false });
      else if (!res.ok || !r) setMessage({ text: t('test_other'), ok: false });
      else if (r.ok) setMessage({ text: t('testOk'), ok: true });
      else setMessage({ text: t((TEST_REASONS as readonly string[]).includes(r.reason) ? `test_${r.reason}` : 'test_other'), ok: false });
    } catch {
      setMessage({ text: t('test_unreachable'), ok: false });
    }
    setBusy(false);
  };

  const fid = `llm-${id}`;
  return (
    <div role="group" aria-label={label} className="g-glass s-card">
      <div className="s-card__head">
        <h2 className="s-card__title">{label}</h2>
        {active && <span className="g-bo-tag">{t('active')}</span>}
      </div>
      <div className="s-field">
        <label htmlFor={`${fid}-model`}>{t('model')}</label>
        <input id={`${fid}-model`} className="s-input" value={model} placeholder={PLACEHOLDERS[id]} autoComplete="off"
          onChange={(e) => setModel(e.target.value)} />
      </div>
      {vertex && (
        <div className="s-field">
          <label htmlFor={`${fid}-region`}>{t('region')}</label>
          <input id={`${fid}-region`} className="s-input" value={region} placeholder="global" autoComplete="off" spellCheck={false}
            onChange={(e) => setRegion(e.target.value)} />
          <span className="s-hint">{t('regionHint')}</span>
        </div>
      )}
      {id === 'custom' && (
        <div className="s-field">
          <label htmlFor={`${fid}-url`}>{t('baseUrl')}</label>
          <input id={`${fid}-url`} className="s-input" value={baseUrl} placeholder="https://" autoComplete="off" inputMode="url"
            onChange={(e) => setBaseUrl(e.target.value)} />
          {urlEdited && saved.hasKey && <span className="s-hint">{t('baseUrlChangeHint')}</span>}
        </div>
      )}
      <div className="s-field">
        {saved.hasKey && (
          <div className="s-saved">
            <span>{saved.keyLast4 ? t(vertex ? 'serviceAccountSaved' : 'saved', { last4: saved.keyLast4 }) : t('savedNoKey')}</span>
            {!replacing && <button type="button" className="g-btn" disabled={busy} onClick={() => setReplacing(true)}>{t('replaceKey')}</button>}
            <button type="button" className="g-btn" disabled={busy}
              onClick={() => { const b = base(); b.clearKey = true; void send(b, true); }}>{t('removeKey')}</button>
          </div>
        )}
        {!saved.hasKey && <span className="s-hint">{t('noKey')}</span>}
        {showKeyInput && (
          <>
            {vertex ? (
              <>
                <label htmlFor={`${fid}-key`}>{t('serviceAccount')}</label>
                <textarea id={`${fid}-key`} className="s-input" rows={4} autoComplete="off" spellCheck={false} value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)} />
                <label htmlFor={`${fid}-file`}>{t('serviceAccountFile')}</label>
                <input id={`${fid}-file`} className="s-input" type="file" accept="application/json,.json"
                  onChange={(e) => { void pickFile(e.target.files?.[0]); e.target.value = ''; }} />
                <span className="s-hint">{t('vertexRoleHint')}</span>
              </>
            ) : (
              <>
                <label htmlFor={`${fid}-key`}>{id === 'custom' ? t('keyOptional') : t('apiKey')}</label>
                <input id={`${fid}-key`} className="s-input" type="password" autoComplete="off" value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)} />
              </>
            )}
          </>
        )}
      </div>
      <div className="s-actions">
        <button type="button" className="g-btn" disabled={busy} onClick={() => void save()}>{busy ? t('saving') : t('save')}</button>
        <button type="button" className="g-btn" disabled={busy || !testable} onClick={() => void test()}>{t('test')}</button>
        <button type="button" className="g-btn g-btn--primary" disabled={busy || !complete || active}
          onClick={() => void send({ provider: id, model: saved.model, makeActive: true }, false)}>{t('useForAll')}</button>
      </div>
      {message && <p className={message.ok ? 's-msg' : 's-msg s-msg--bad'} role="status">{message.text}</p>}
    </div>
  );
}

export function LlmSettings() {
  const t = useTranslations('settings');
  const [view, setView] = useState<SettingsView | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/llm', { cache: 'no-store' });
      if (!res.ok) throw new Error('load');
      setView((await res.json()) as SettingsView);
    } catch {
      setError(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (error) return <p className="g-empty" role="alert">{t('loadError')}</p>;
  if (!view) return <p className="g-empty">{t('loading')}</p>;

  const name = (p: ProviderId | null) => (p ? PROVIDER_LABELS[p] : '');
  let banner: string;
  if (view.source === 'settings' && view.effective) banner = t('bannerSettings', { provider: name(view.effective.provider), model: view.effective.model });
  else if (view.source === 'env') banner = t('bannerEnv');
  else banner = t('bannerNone');

  return (
    <div className="s-page">
      <h1 className="g-title">{t('title')}</h1>
      <p className="s-hint">{t('intro')}</p>
      <p className="g-glass s-banner" role="status">{banner}</p>
      {view.activeProblem && (
        <p className="g-glass s-banner s-banner--warn" role="alert">
          {t(view.activeProblem === 'unreadable' ? 'problemUnreadable' : 'problemIncomplete', { provider: name(view.active) })}
        </p>
      )}
      <div className="s-grid">
        {PROVIDER_IDS.map((id) => (
          <Card key={id} id={id} saved={view.providers[id]} active={view.source === 'settings' && view.effective?.provider === id}
            onView={setView} />
        ))}
      </div>
    </div>
  );
}
