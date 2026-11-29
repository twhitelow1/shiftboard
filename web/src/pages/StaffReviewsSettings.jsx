// Settings → Staff reviews (#/settings/staff-reviews, managers and admins with the reviewsEdit role feature): the review
// template (sections with their questions in English and Spanish, a weight and a comment box each; add, remove,
// reorder), review cycles (quarterly, mid-season, end-of-season presets from Settings → Seasons, or custom dates, each
// with a due date), sharing by default, and (Admins) "Auto-apply review scores to ratings". The rules: core/perf-reviews.js.
import React, { useEffect, useState } from 'react';
import { useApp, Icon, Field, useAction } from '../ui.jsx';
import { useT, prettyDate } from '../i18n/index.js';
import { pick } from './StaffReviews.jsx';
import '../staff-reviews.css';

let seq = 0;
const newId = (p) => `${p}_n${Date.now().toString(36)}${(seq++).toString(36)}`;
const move = (arr, i, d) => { const j = i + d; if (j < 0 || j >= arr.length) return arr; const a = [...arr]; [a[i], a[j]] = [a[j], a[i]]; return a; };

export function StaffReviewsCard() {
  const t = useT();
  const { has } = useApp();
  if (!has('reviewsView')) return null;
  return (
    <div className="card card-pad col" style={{ gap: 8 }}>
      <h2>{t('staffReviews.settingsTitle')}</h2>
      <div className="help" style={{ margin: 0 }}>{t('staffReviews.cardHelp')}</div>
      <div className="row wrap" style={{ gap: 8 }}>
        <a className="btn" href="#/settings/staff-reviews"><Icon name="settings" />{t('staffReviews.editTemplate')}</a>
        <a className="btn ghost" href="#/staff-reviews"><Icon name="star" />{t('staffReviews.openPage')}</a>
      </div>
    </div>
  );
}

export default function StaffReviewsSettings() {
  const t = useT();
  const { call, version } = useApp();
  const [cfg, setCfg] = useState(null);
  const [sections, setSections] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [run, busy] = useAction();
  useEffect(() => { call('staffReviews.config.get').then((c) => { setCfg(c); if (!dirty) setSections(c.sections); }).catch(() => setCfg(false)); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (cfg === false) return <div className="empty">{t('staffReviews.loadFailed')}</div>;
  if (!cfg || !sections) return <div className="empty">{t('common.loading')}</div>;
  const ro = !cfg.canEdit;
  const upd = (next) => { setSections(next); setDirty(true); };
  const setSec = (i, patch) => upd(sections.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  const setQ = (i, j, patch) => setSec(i, { questions: sections[i].questions.map((q, k) => (k === j ? { ...q, ...patch } : q)) });
  const save = () => run(() => call('staffReviews.config.save', { sections }), t('staffReviews.templateSaved')).then((r) => { if (r) { setSections(r.sections); setDirty(false); } });
  const totalW = sections.reduce((a, s) => a + (Number(s.weight) || 0), 0);
  return (
    <div className="col sr-settings" style={{ gap: 12, maxWidth: 900 }}>
      <div className="row"><a className="btn sm ghost" href="#/settings"><Icon name="left" />{t('main.settings')}</a><span className="spacer" /><a className="btn sm ghost" href="#/staff-reviews"><Icon name="star" />{t('staffReviews.openPage')}</a></div>
      <Cycles cfg={cfg} ro={ro} />
      <div className="card section">
        <div className="card-head row wrap" style={{ gap: 8 }}>
          <h2 style={{ flex: 1 }}>{t('staffReviews.template')}</h2>
          {!ro && <button className="btn sm ghost" disabled={busy} onClick={() => upd(structuredClone(cfg.defaults))}>{t('staffReviews.resetDefaults')}</button>}
          {!ro && <button className="btn sm primary" disabled={busy || !dirty} onClick={save}><Icon name="check" />{t('staffReviews.saveTemplate')}</button>}
        </div>
        <div className="card-pad col" style={{ gap: 10, paddingTop: 0 }}>
          <div className="help" style={{ margin: 0 }}>{t('staffReviews.templateHelp')}</div>
          {sections.map((s, i) => (
            <div key={s.id} className="sr-edit-sec col" style={{ gap: 8 }}>
              <div className="row wrap" style={{ gap: 6 }}>
                <input className="input" style={{ flex: '2 1 180px' }} value={s.title.en} disabled={ro} aria-label={t('staffReviews.sectionNameEn')} placeholder={t('staffReviews.sectionNameEn')} onChange={(e) => setSec(i, { title: { ...s.title, en: e.target.value } })} />
                <input className="input" style={{ flex: '2 1 180px' }} value={s.title.es} disabled={ro} aria-label={t('staffReviews.sectionNameEs')} placeholder={t('staffReviews.sectionNameEs')} lang="es" onChange={(e) => setSec(i, { title: { ...s.title, es: e.target.value } })} />
                <label className="small row" style={{ gap: 4 }}>{t('staffReviews.weight')}
                  <input className="input sm" type="number" min={0} max={10} step={0.5} style={{ width: 70 }} value={s.weight} disabled={ro} onChange={(e) => setSec(i, { weight: e.target.value === '' ? '' : Number(e.target.value) })} /></label>
                <span className="tiny muted">{totalW ? `${Math.round(((Number(s.weight) || 0) / totalW) * 100)}%` : ''}</span>
              </div>
              <div className="row wrap" style={{ gap: 8 }}>
                <label className="check small"><input type="checkbox" checked={s.comments} disabled={ro} onChange={(e) => setSec(i, { comments: e.target.checked })} />{t('staffReviews.commentBox')}</label>
                <select className="input sm" style={{ maxWidth: 220 }} value={s.key} disabled={ro} aria-label={t('staffReviews.dataSource')} onChange={(e) => setSec(i, { key: e.target.value })}>
                  {cfg.sectionKeys.map((k) => <option key={k} value={k}>{t(`staffReviews.key_${k}`)}</option>)}
                </select>
                <span className="spacer" />
                {!ro && <>
                  <button className="btn sm ghost icon" aria-label={t('staffReviews.moveUp')} disabled={i === 0} onClick={() => upd(move(sections, i, -1))}><Icon name="up" /></button>
                  <button className="btn sm ghost icon" aria-label={t('staffReviews.moveDown')} disabled={i === sections.length - 1} onClick={() => upd(move(sections, i, 1))}><Icon name="down" /></button>
                  <button className="btn sm ghost icon danger" aria-label={t('staffReviews.removeSection')} disabled={sections.length <= 1} onClick={() => upd(sections.filter((_, k) => k !== i))}><Icon name="trash" /></button>
                </>}
              </div>
              <div className="col" style={{ gap: 4 }}>
                {s.questions.map((q, j) => (
                  <div key={q.id} className="row wrap sr-edit-q" style={{ gap: 6 }}>
                    <span className="tiny muted" style={{ width: 18 }}>{j + 1}.</span>
                    <input className="input sm" style={{ flex: '2 1 200px' }} value={q.text.en} disabled={ro} aria-label={t('staffReviews.questionEn')} placeholder={t('staffReviews.questionEn')} onChange={(e) => setQ(i, j, { text: { ...q.text, en: e.target.value } })} />
                    <input className="input sm" style={{ flex: '2 1 200px' }} value={q.text.es} disabled={ro} aria-label={t('staffReviews.questionEs')} placeholder={t('staffReviews.questionEs')} lang="es" onChange={(e) => setQ(i, j, { text: { ...q.text, es: e.target.value } })} />
                    {!ro && <>
                      <button className="btn sm ghost icon" aria-label={t('staffReviews.moveUp')} disabled={j === 0} onClick={() => setSec(i, { questions: move(s.questions, j, -1) })}><Icon name="up" /></button>
                      <button className="btn sm ghost icon" aria-label={t('staffReviews.removeQuestion')} disabled={s.questions.length <= 1} onClick={() => setSec(i, { questions: s.questions.filter((_, k) => k !== j) })}><Icon name="x" /></button>
                    </>}
                  </div>
                ))}
                {!ro && s.questions.length < 10 && <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setSec(i, { questions: [...s.questions, { id: newId('q'), text: { en: '', es: '' } }] })}><Icon name="plus" />{t('staffReviews.addQuestion')}</button>}
              </div>
            </div>
          ))}
          {!ro && sections.length < 12 && <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => upd([...sections, { id: newId('sec'), key: 'custom', title: { en: '', es: '' }, weight: 1, comments: true, questions: [{ id: newId('q'), text: { en: '', es: '' } }] }])}><Icon name="plus" />{t('staffReviews.addSection')}</button>}
          <div className="tiny muted">{t('staffReviews.mathHelp')}</div>
        </div>
      </div>
      <Options cfg={cfg} />
    </div>
  );
}

function Options({ cfg }) {
  const t = useT();
  const { call } = useApp();
  const [run, busy] = useAction();
  return (
    <div className="card card-pad col" style={{ gap: 8 }}>
      <h2>{t('staffReviews.options')}</h2>
      <label className="check small"><input type="checkbox" checked={cfg.shareDefault} disabled={!cfg.canEdit || busy} onChange={(e) => run(() => call('staffReviews.config.save', { shareDefault: e.target.checked }), t('staffReviews.saved'))} />{t('staffReviews.shareDefault')}</label>
      <label className="check small"><input type="checkbox" checked={cfg.autoApply} disabled={!cfg.canAdmin || busy} onChange={(e) => run(() => call('staffReviews.config.save', { autoApply: e.target.checked }), t('staffReviews.saved'))} />{t('staffReviews.autoApply')}</label>
      <div className="tiny muted">{t('staffReviews.autoApplyHelp')}{!cfg.canAdmin ? ` ${t('staffReviews.adminsOnly')}` : ''}</div>
    </div>
  );
}

function Cycles({ cfg, ro }) {
  const t = useT();
  const { call, lang } = useApp();
  const [run, busy] = useAction();
  const [preset, setPreset] = useState('');
  const [custom, setCustom] = useState(null);
  const free = cfg.presets.filter((p) => !cfg.cycles.some((c) => c.key === p.key));
  const add = () => { const p = free.find((x) => x.key === (preset || free[0]?.key)); if (p) run(() => call('staffReviews.cycles.save', p), t('staffReviews.cycleAdded')).then(() => setPreset('')); };
  const saveCustom = () => run(() => call('staffReviews.cycles.save', { ...custom, kind: 'custom', label: { en: custom.name, es: custom.name } }), t('staffReviews.cycleAdded')).then((r) => r && setCustom(null));
  return (
    <div className="card card-pad col" style={{ gap: 8 }}>
      <h2>{t('staffReviews.cycles')}</h2>
      <div className="help" style={{ margin: 0 }}>{t('staffReviews.cyclesHelp')}</div>
      {cfg.cycles.map((c) => (
        <div key={c.id} className="list-item">
          <div className="grow"><b className="small">{pick(c.label, lang)}</b><div className="tiny muted">{t(`staffReviews.kind_${c.kind}`)} · {prettyDate(c.start)} – {prettyDate(c.end)} · {t('staffReviews.dueOn', { date: prettyDate(c.due) })}</div></div>
          {!ro && <button className="btn sm ghost icon" aria-label={t('staffReviews.removeCycle')} disabled={busy} onClick={() => run(() => call('staffReviews.cycles.remove', { id: c.id }), t('staffReviews.cycleRemoved'))}><Icon name="trash" /></button>}
        </div>
      ))}
      {!ro && (
        <div className="row wrap" style={{ gap: 6 }}>
          <select className="input sm" style={{ flex: '1 1 260px' }} value={preset || free[0]?.key || ''} onChange={(e) => setPreset(e.target.value)} aria-label={t('staffReviews.addCycle')}>
            {free.map((p) => <option key={p.key} value={p.key}>{pick(p.label, lang)} ({prettyDate(p.start)} – {prettyDate(p.end)})</option>)}
          </select>
          <button className="btn sm primary" disabled={busy || !free.length} onClick={add}><Icon name="plus" />{t('staffReviews.addCycle')}</button>
          <button className="btn sm ghost" onClick={() => setCustom(custom ? null : { name: '', start: '', end: '', due: '' })}>{t('staffReviews.customDates')}</button>
        </div>
      )}
      {custom && (
        <div className="grid2">
          <Field label={t('staffReviews.cycleName')}><input className="input" value={custom.name} onChange={(e) => setCustom({ ...custom, name: e.target.value })} /></Field>
          <Field label={t('staffReviews.due')}><input className="input" type="date" value={custom.due} onChange={(e) => setCustom({ ...custom, due: e.target.value })} /></Field>
          <Field label={t('staffReviews.from')}><input className="input" type="date" value={custom.start} onChange={(e) => setCustom({ ...custom, start: e.target.value })} /></Field>
          <Field label={t('staffReviews.to')}><input className="input" type="date" value={custom.end} onChange={(e) => setCustom({ ...custom, end: e.target.value })} /></Field>
          <div><button className="btn primary" disabled={busy || !custom.name || !custom.start || !custom.end || !custom.due} onClick={saveCustom}><Icon name="check" />{t('staffReviews.addCycle')}</button></div>
        </div>
      )}
    </div>
  );
}
