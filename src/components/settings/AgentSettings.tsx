'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';

// Caps mirror the agent's own limits (agent/settings.ts); the agent still validates every save.
const CAPS = { instructions: 4000, rules: 30, ruleName: 80, ruleText: 500, blockedFields: 100 } as const;
const FIELD_RE = /^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*$/;

type Rule = { name: string; text: string };
type Loaded = { version: 1; instructions: string; technicalInstructions?: string; rules: Rule[]; blockedFields: string[] };
type Msg = { text: string; ok: boolean } | null;

const parseFields = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);

export function AgentSettings() {
  const t = useTranslations('settings.agent');
  const [state, setState] = useState<'loading' | 'ready' | 'failed' | 'unavailable' | 'corrupt'>('loading');
  const [instructions, setInstructions] = useState('');
  const [techIns, setTechIns] = useState('');
  const [rules, setRules] = useState<Rule[]>([]);
  const [blocked, setBlocked] = useState('');
  const [msg, setMsg] = useState<Msg>(null);
  const [saving, setSaving] = useState(false);

  const apply = (s: Loaded) => {
    setInstructions(s.instructions); setTechIns(s.technicalInstructions ?? ''); setRules(s.rules); setBlocked(s.blockedFields.join('\n'));
  };
  const fail = (status: number, code?: string): 'unavailable' | 'corrupt' | 'failed' =>
    status === 503 ? 'unavailable' : code === 'SETTINGS_CORRUPT' ? 'corrupt' : 'failed';

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch('/api/admin/agent', { cache: 'no-store' });
        const body = (await res.json().catch(() => null)) as (Loaded & { code?: string }) | null;
        if (!live) return;
        if (res.ok && body) { apply(body); setState('ready'); } else setState(fail(res.status, body?.code));
      } catch { if (live) setState('failed'); }
    })();
    return () => { live = false; };
  }, []);

  if (state === 'loading') return <p className="g-empty">{t('loading')}</p>;
  if (state === 'unavailable') return <p className="g-empty" role="alert">{t('unavailable')}</p>;
  if (state === 'corrupt') return <p className="g-empty" role="alert">{t('corrupt')}</p>;
  if (state === 'failed') return <p className="g-empty" role="alert">{t('loadError')}</p>;

  const fields = parseFields(blocked);
  const badField = fields.some((f) => !FIELD_RE.test(f));
  const left = CAPS.instructions - instructions.length;
  const techLeft = CAPS.instructions - techIns.length;
  const setRule = (i: number, patch: Partial<Rule>) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const valid = !badField && fields.length <= CAPS.blockedFields && rules.every((r) => r.name.trim() && r.text.trim());

  const save = async () => {
    setSaving(true); setMsg(null);
    try {
      const res = await fetch('/api/admin/agent', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ settings: {
          version: 1, instructions: instructions.trim(), technicalInstructions: techIns.trim(),
          rules: rules.map((r) => ({ name: r.name.trim(), text: r.text.trim() })),
          blockedFields: fields,
        } }),
      });
      const body = (await res.json().catch(() => null)) as (Loaded & { code?: string; message?: string }) | null;
      if (res.ok && body) { apply(body); setMsg({ text: t('saved'), ok: true }); }
      else if (res.status === 400 && body?.message) setMsg({ text: body.message, ok: false });
      else if (res.status === 503) setMsg({ text: t('unavailable'), ok: false });
      else if (body?.code === 'SETTINGS_CORRUPT') setMsg({ text: t('corrupt'), ok: false });
      else setMsg({ text: t('error_other'), ok: false });
    } catch {
      setMsg({ text: t('error_other'), ok: false });
    } finally { setSaving(false); }
  };

  return (
    <section className="g-glass s-card" aria-labelledby="agent-h">
      <h2 className="s-card__title" id="agent-h">{t('title')}</h2>
      <p className="s-hint">{t('intro')}</p>

      <div className="s-field">
        <label htmlFor="ag-ins">{t('instructions')}</label>
        <textarea id="ag-ins" className="s-input" rows={5} maxLength={CAPS.instructions} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        <span className="s-hint">{t('instructionsHint')} <span data-testid="ag-counter">{t('counter', { left: left.toLocaleString('en-US') })}</span></span>
      </div>

      <div className="s-field">
        <label htmlFor="ag-tech">{t('technicalInstructions')}</label>
        <textarea id="ag-tech" className="s-input" rows={5} maxLength={CAPS.instructions} value={techIns} onChange={(e) => setTechIns(e.target.value)} />
        <span className="s-hint">{t('technicalInstructionsHint')} <span data-testid="ag-tech-counter">{t('counter', { left: techLeft.toLocaleString('en-US') })}</span></span>
      </div>

      <fieldset className="s-field">
        <legend>{t('rules')}</legend>
        <span className="s-hint">{t('rulesHint')} {t('ruleCaps', { name: CAPS.ruleName, text: CAPS.ruleText })}</span>
        {rules.map((r, i) => (
          <div key={i} className="s-card" role="group" aria-label={`${t('rules')} ${i + 1}`}>
            <input className="s-input" aria-label={`${t('ruleName')} ${i + 1}`} maxLength={CAPS.ruleName} value={r.name} onChange={(e) => setRule(i, { name: e.target.value })} />
            <textarea className="s-input" rows={3} aria-label={`${t('ruleText')} ${i + 1}`} maxLength={CAPS.ruleText} value={r.text} onChange={(e) => setRule(i, { text: e.target.value })} />
            <span className="s-hint">{r.name.length}/{CAPS.ruleName} · {r.text.length}/{CAPS.ruleText}</span>
            <div className="s-actions">
              <button type="button" className="g-btn" onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}>{t('removeRule', { n: i + 1 })}</button>
            </div>
          </div>
        ))}
        <div className="s-actions">
          <button type="button" className="g-btn" disabled={rules.length >= CAPS.rules} onClick={() => setRules((rs) => [...rs, { name: '', text: '' }])}>{t('addRule')}</button>
          <span className="s-hint">{t('rulesCount', { count: rules.length, max: CAPS.rules })}</span>
        </div>
        {rules.length >= CAPS.rules && <span className="s-hint">{t('maxRules', { max: CAPS.rules })}</span>}
      </fieldset>

      <div className="s-field">
        <label htmlFor="ag-blocked">{t('blocked')}</label>
        <textarea id="ag-blocked" className="s-input" rows={4} spellCheck={false} value={blocked} onChange={(e) => setBlocked(e.target.value)} />
        <span className="s-hint">{t('blockedHint')} {t('blockedCount', { count: fields.length, max: CAPS.blockedFields })}</span>
        {badField && <span className="s-msg s-msg--bad" role="alert">{t('error_badField')}</span>}
      </div>

      <div className="s-actions">
        <button type="button" className="g-btn g-btn--primary" disabled={!valid || saving} onClick={() => void save()}>{t('save')}</button>
      </div>
      {msg && <p className={msg.ok ? 's-msg' : 's-msg s-msg--bad'} role="status">{msg.text}</p>}
    </section>
  );
}
