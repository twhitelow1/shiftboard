// Settings → Scheduling rules (#/settings/scheduling) and the rules part of Draft with AI: plain-language rules, each
// read into a structured rule shown back as "I understood: …" to confirm (unclear ones flagged, never guessed), and the
// drafting settings (rest between shifts, the monthly drafting cap, the weekly auto-draft). core/schedule-plan.js.
import React, { useEffect, useState } from 'react';
import { useApp, Icon, Field } from '../ui.jsx';
import { useT, dowLong } from '../i18n/index.js';
import '../ai-draft.css';

/** The rules list: edit texts, save (the server reads new ones), confirm what was understood. */
export function RulesEditor({ rules: initial, onSaved }) {
  const t = useT();
  const { call, toast } = useApp();
  const [rules, setRules] = useState(initial || []);
  const [busy, setBusy] = useState(false);
  useEffect(() => setRules(initial || []), [initial]);
  const dirty = JSON.stringify(rules.map((r) => [r.id || '', r.text])) !== JSON.stringify((initial || []).map((r) => [r.id || '', r.text]));
  const save = async () => {
    setBusy(true);
    try {
      const r = await call('schedulePlan.rules.save', { rules: rules.filter((x) => x.text.trim()).map((x) => ({ ...(x.id ? { id: x.id } : {}), text: x.text })) });
      setRules(r.rules);
      toast(r.aiUnavailable ? `${t('aiDraft.rulesSaved')} · ${r.aiUnavailable.message}` : t('aiDraft.rulesSaved'));
      onSaved?.(r.rules);
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  const confirm = async (id) => {
    try { const r = await call('schedulePlan.rules.confirm', { id, confirmed: true }); setRules(r.rules); onSaved?.(r.rules); } catch (e) { toast(e.message, 'bad'); }
  };
  return (
    <div className="col" style={{ gap: 8 }}>
      {rules.map((r, i) => (
        <div key={r.id || `new${i}`} className="aid-rule">
          <div className="row" style={{ gap: 6 }}>
            <input className="input" value={r.text} placeholder={t('aiDraft.rulePlaceholder')} aria-label={t('aiDraft.rulesTitle')}
              onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, text: e.target.value, status: x.text === e.target.value ? x.status : 'new' } : x)))} />
            <button type="button" className="btn ghost icon sm" aria-label={t('aiDraft.removeRule')} onClick={() => setRules(rules.filter((_, j) => j !== i))}><Icon name="trash" /></button>
          </div>
          {r.status === 'understood' && (
            <div className="aid-understood">
              <Icon name="check" size={14} /><span>{t('aiDraft.understood', { text: r.understood })}</span>
              {r.confirmed ? <span className="badge ok">{t('aiDraft.confirmed')}</span>
                : <><span className="muted small">{t('aiDraft.notConfirmed')}</span><button type="button" className="btn sm" onClick={() => confirm(r.id)}>{t('aiDraft.confirm')}</button></>}
            </div>
          )}
          {r.status === 'unclear' && (
            <div className="aid-unclear"><Icon name="alert" size={14} /><span>{r.question === 'unparsed' || r.question === 'unclear' ? t('aiDraft.unparsed') : t('aiDraft.unclear', { question: r.question })}</span></div>
          )}
        </div>
      ))}
      <div className="row wrap" style={{ gap: 6 }}>
        <button type="button" className="btn sm ghost" onClick={() => setRules([...rules, { text: '', status: 'new' }])}><Icon name="plus" />{t('aiDraft.addRule')}</button>
        <button type="button" className={`btn sm ${dirty ? 'primary' : ''}`} disabled={busy || !dirty} onClick={save}>{t('aiDraft.saveRules')}</button>
      </div>
    </div>
  );
}

/** Rest between shifts, the monthly drafting cap, the weekly auto-draft. */
export function DraftSettings({ settings: initial }) {
  const t = useT();
  const { call, toast } = useApp();
  const [s, setS] = useState(initial);
  useEffect(() => setS(initial), [initial]);
  if (!s) return null;
  const save = async () => {
    try {
      const r = await call('schedulePlan.settings.save', { minRestHours: Number(s.minRestHours), draftCapUsd: s.draftCapUsd === '' || s.draftCapUsd == null ? null : Number(s.draftCapUsd), auto: s.auto });
      setS(r); toast(t('aiDraft.settingsSaved'));
    } catch (e) { toast(e.message, 'bad'); }
  };
  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="grid2">
        <Field label={t('aiDraft.minRest')}><input className="input" type="number" min="0" max="24" value={s.minRestHours} onChange={(e) => setS({ ...s, minRestHours: e.target.value })} /></Field>
        <Field label={t('aiDraft.draftCap')} help={t('aiDraft.draftCapHelp')}><input className="input" type="number" min="0" step="1" value={s.draftCapUsd ?? ''} onChange={(e) => setS({ ...s, draftCapUsd: e.target.value })} /></Field>
      </div>
      <div className="col" style={{ gap: 6 }}>
        <b>{t('aiDraft.autoTitle')}</b>
        <label className="check"><input type="checkbox" checked={!!s.auto.enabled} onChange={(e) => setS({ ...s, auto: { ...s.auto, enabled: e.target.checked } })} />{t('aiDraft.autoOn')}</label>
        <div className="row wrap" style={{ gap: 8 }}>
          <label className="small">{t('aiDraft.autoDay')}{' '}
            <select className="input sm" value={s.auto.dow} onChange={(e) => setS({ ...s, auto: { ...s.auto, dow: Number(e.target.value) } })}>{[0, 1, 2, 3, 4, 5, 6].map((d) => <option key={d} value={d}>{dowLong(d)}</option>)}</select></label>
          <label className="small">{t('aiDraft.autoTime')}{' '}<input className="input sm" type="time" value={s.auto.time} onChange={(e) => setS({ ...s, auto: { ...s.auto, time: e.target.value } })} /></label>
        </div>
        <div className="help" style={{ margin: 0 }}>{t('aiDraft.autoHelp')}</div>
      </div>
      <div><button type="button" className="btn sm" onClick={save}>{t('aiDraft.saveSettings')}</button></div>
    </div>
  );
}

export function ScheduleRulesCard() {
  const t = useT();
  const { has } = useApp();
  if (!has('scheduleDraft')) return null;
  return (
    <div className="card card-pad col" style={{ gap: 8 }}>
      <h2>{t('aiDraft.rulesTitle')}</h2>
      <div className="help" style={{ margin: 0 }}>{t('aiDraft.rulesCardHelp')}</div>
      <div><a className="btn sm" href="#/settings/scheduling"><Icon name="sparkle" />{t('aiDraft.openRules')}</a></div>
    </div>
  );
}

export default function ScheduleRules() {
  const t = useT();
  const { call, toast } = useApp();
  const [data, setData] = useState(null);
  useEffect(() => { call('schedulePlan.rules.get').then(setData).catch((e) => toast(e.message, 'bad')); }, []);
  if (!data) return <div className="empty">{t('aiDraft.loading')}</div>;
  return (
    <div style={{ maxWidth: 820 }} className="col">
      <div className="card card-pad col" style={{ gap: 10 }}>
        <h2>{t('aiDraft.rulesTitle')}</h2>
        <div className="help" style={{ margin: 0 }}>{t('aiDraft.rulesHelp')}</div>
        <RulesEditor rules={data.rules} />
      </div>
      <div className="card card-pad col" style={{ gap: 10 }}>
        <h2>{t('aiDraft.settingsTitle')}</h2>
        <DraftSettings settings={data.settings} />
      </div>
    </div>
  );
}
