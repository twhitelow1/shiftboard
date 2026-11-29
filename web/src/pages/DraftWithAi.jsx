// Draft with AI (#/draft-ai/<weekStart>/<runId?>): the week's inputs (pars per room × position × day × daypart, notes,
// forecast, events, scheduling rules), generating a draft (AI, or rule-based), and its preview: people × days with
// each shift's reason on hover, gaps, what the checks removed, projected hours and cost vs the labor target, and
// Apply as drafts / Discard / Regenerate. core/schedule-plan.js and server/schedule-ai/ do the work.
import React, { useEffect, useMemo, useState } from 'react';
import { useApp, Icon, Modal, Field, money } from '../ui.jsx';
import { useT, prettyDate, fmtTime, dowShort, stamp, num, getLang } from '../i18n/index.js';
import { addDays, weekStart, range, dow } from '../../../core/time.js';
import { IS_DEMO } from '../api.js';
import { RulesEditor } from './ScheduleRules.jsx';
import '../ai-draft.css';

const go = (ws, runId) => { location.hash = `#/draft-ai/${ws}${runId ? `/${runId}` : ''}`; };
/** Dollars with cents (an AI run costs cents). */
const usd = (v) => new Intl.NumberFormat(getLang() === 'es' ? 'es-US' : 'en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(v) || 0);
const setWeekForSchedule = (ws) => { try { sessionStorage.setItem('sb_week', ws); } catch { /* ignore */ } };

/** The pars table: rows (room · position · daypart, or an event line) × days; edits are this week's overrides. */
function ParsTable({ data, onSaved }) {
  const t = useT();
  const { call, toast } = useApp();
  const [edits, setEdits] = useState({});
  const [notes, setNotes] = useState(data.notes || '');
  const [asDefault, setAsDefault] = useState(false);
  const [adding, setAdding] = useState(null);
  const [extraRows, setExtraRows] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setEdits({}); setNotes(data.notes || ''); setExtraRows([]); }, [data]);
  const jobs = Object.fromEntries(data.positions.map((p) => [p.id, p]));
  const rows = useMemo(() => {
    const m = new Map();
    for (const s of data.slots) {
      const rk = s.eventId ? `${s.key}` : `${s.room}|${s.jobCodeId}|${s.daypart}`;
      const r = m.get(rk) || { rk, room: s.room, jobCodeId: s.jobCodeId, daypart: s.daypart, eventId: s.eventId, event: s.sources.find((x) => x.kind === 'event')?.name || '', cells: {} };
      r.cells[s.date] = s;
      m.set(rk, r);
    }
    for (const x of extraRows) if (!m.has(`${x.room}|${x.jobCodeId}|${x.daypart}`)) m.set(`${x.room}|${x.jobCodeId}|${x.daypart}`, { rk: `${x.room}|${x.jobCodeId}|${x.daypart}`, ...x, eventId: null, cells: {} });
    return [...m.values()];
  }, [data, extraRows]);
  const closed = (d) => (data.closedDays || []).includes(dow(d));
  const keyFor = (r, d) => r.cells[d]?.key || [d, r.room, r.jobCodeId, r.daypart].join('|');
  const valueOf = (r, d) => { const k = keyFor(r, d); return k in edits ? edits[k] : r.cells[d] ? r.cells[d].count : ''; };
  const sourceText = (s) => [
    ...s.sources.map((x) => (x.kind === 'programming' ? t('aiDraft.fromProgramming', { name: x.name }) : x.kind === 'event' ? t('aiDraft.fromEvent', { name: x.name }) : t('aiDraft.fromRule'))),
    s.forecast != null ? t('aiDraft.forecastSays', { count: s.forecast }) : '', s.default != null ? t('aiDraft.fromDefault') : '', s.override != null ? t('aiDraft.edited') : '',
    s.filled ? t('aiDraft.scheduled', { count: s.filled }) : '',
  ].filter(Boolean).join('\n');
  const hasForecast = data.slots.some((s) => s.forecast != null && s.forecast !== s.count);
  const useForecast = () => { const e = { ...edits }; for (const s of data.slots) if (s.forecast != null) e[s.key] = s.forecast; setEdits(e); };
  const dirty = Object.keys(edits).length > 0 || notes !== (data.notes || '') || asDefault;
  const save = async () => {
    const overrides = {};
    for (const [k, v] of Object.entries(edits)) if (v !== '' && v != null) overrides[k] = { count: Math.max(0, Math.min(99, Math.round(Number(v) || 0))) };
    setBusy(true);
    try {
      const r = await call('schedulePlan.inputs.save', { weekStart: data.weekStart, overrides, notes, saveAsDefault: asDefault });
      toast(t('aiDraft.parsSaved'));
      setAsDefault(false);
      onSaved(r);
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <div className="card card-pad col" style={{ gap: 10 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <h2 style={{ margin: 0 }}>{t('aiDraft.parsTitle')}</h2>
        <span className="spacer" />
        {hasForecast && <button type="button" className="btn sm ghost" onClick={useForecast}><Icon name="chart" />{t('aiDraft.useForecast')}</button>}
        <button type="button" className="btn sm ghost" onClick={() => setAdding({ room: data.rooms[0] || '', jobCodeId: data.positions[0]?.id || '', daypart: data.dayparts[0]?.name || '' })}><Icon name="plus" />{t('aiDraft.addRow')}</button>
      </div>
      <div className="help" style={{ margin: 0 }}>{t('aiDraft.parsHelp')}</div>
      {!rows.length ? <div className="empty small">{t('aiDraft.noSlots')}</div> : (
        <div className="aid-scroll">
          <table className="aid-pars">
            <thead><tr><th>{t('aiDraft.roomPosition')}</th><th>{t('aiDraft.daypart')}</th>{data.days.map((d) => <th key={d} className={closed(d) ? 'closed' : ''}>{dowShort(dow(d))}<div className="tiny muted">{prettyDate(d, { dow: false })}</div></th>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.rk} className={r.eventId ? 'event' : ''}>
                  <th scope="row"><span className="aid-dot" style={{ background: jobs[r.jobCodeId]?.color || '#888' }} />{r.room ? `${r.room} · ` : ''}{jobs[r.jobCodeId]?.name || ''}{r.eventId && <div className="tiny muted">{t('aiDraft.eventRow')}: {r.event}</div>}</th>
                  <td className="muted small">{r.daypart}</td>
                  {data.days.map((d) => {
                    const s = r.cells[d];
                    if (r.eventId && !s) return <td key={d} />;
                    const k = keyFor(r, d);
                    const changed = k in edits;
                    return (
                      <td key={d} className={`${changed || s?.override != null ? 'edited' : ''} ${closed(d) && !s ? 'closed' : ''}`} title={s ? sourceText(s) : ''}>
                        <input className="aid-num" type="number" min="0" max="99" inputMode="numeric" value={valueOf(r, d)} placeholder="–" aria-label={`${jobs[r.jobCodeId]?.name || ''} ${r.room} ${r.daypart} ${prettyDate(d)}`}
                          onChange={(e) => setEdits({ ...edits, [k]: e.target.value === '' ? '' : Number(e.target.value) })} />
                        {s?.forecast != null && s.forecast !== Number(valueOf(r, d)) && <div className="aid-hint">≈{s.forecast}</div>}
                        {s?.filled > 0 && <div className="aid-hint ok">✓{s.filled}</div>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Field label={t('aiDraft.notesTitle')} help={t('aiDraft.notesHelp')}>
        <textarea className="input" rows={2} value={notes} placeholder={t('aiDraft.notesPlaceholder')} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
      </Field>
      <div className="row wrap" style={{ gap: 10 }}>
        <label className="check small"><input type="checkbox" checked={asDefault} onChange={(e) => setAsDefault(e.target.checked)} />{t('aiDraft.saveDefault')}</label>
        <span className="spacer" />
        <button type="button" className={`btn sm ${dirty ? 'primary' : ''}`} disabled={busy || !dirty} onClick={save}>{t('aiDraft.savePars')}</button>
      </div>
      {adding && (
        <Modal title={t('aiDraft.addRowTitle')} onClose={() => setAdding(null)} footer={<button className="btn primary" onClick={() => { setExtraRows([...extraRows, adding]); setAdding(null); }}>{t('aiDraft.add')}</button>}>
          <div className="col" style={{ gap: 10 }}>
            <Field label={t('aiDraft.room')}><select className="input" value={adding.room} onChange={(e) => setAdding({ ...adding, room: e.target.value })}>{data.rooms.map((r) => <option key={r} value={r}>{r}</option>)}</select></Field>
            <Field label={t('aiDraft.position')}><select className="input" value={adding.jobCodeId} onChange={(e) => setAdding({ ...adding, jobCodeId: e.target.value })}>{data.positions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
            <Field label={t('aiDraft.daypart')}><select className="input" value={adding.daypart} onChange={(e) => setAdding({ ...adding, daypart: e.target.value })}>{data.dayparts.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}</select></Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

function WeekFacts({ data }) {
  const t = useT();
  const jobs = Object.fromEntries(data.positions.map((p) => [p.id, p]));
  return (
    <div className="aid-two">
      {data.forecast && (
        <div className="card card-pad col" style={{ gap: 8 }}>
          <div className="row"><h2 style={{ margin: 0 }}>{t('aiDraft.forecastTitle')}</h2><span className="spacer" /><span className="badge">{t('aiDraft.laborTarget', { pct: data.forecast.targetLaborPct })}</span></div>
          <table className="aid-fc"><thead><tr><th />{data.forecast.days.map((d) => <th key={d.date}>{dowShort(dow(d.date))}</th>)}</tr></thead>
            <tbody>
              <tr><th scope="row">{t('aiDraft.covers')}</th>{data.forecast.days.map((d) => <td key={d.date} className="num">{d.closed ? '—' : num(d.covers)}</td>)}</tr>
              <tr><th scope="row">{t('aiDraft.sales')}</th>{data.forecast.days.map((d) => <td key={d.date} className="num">{d.closed ? '—' : money(d.sales)}</td>)}</tr>
            </tbody></table>
        </div>
      )}
      <div className="card card-pad col" style={{ gap: 8 }}>
        <h2 style={{ margin: 0 }}>{t('aiDraft.eventsTitle')}</h2>
        {!data.events.length ? <div className="muted small">{t('aiDraft.noEvents')}</div> : data.events.map((e) => (
          <div key={e.id} className="aid-event">
            <b>{e.name}</b> <span className="muted small">{prettyDate(e.date)}{e.start ? ` · ${fmtTime(e.start)}` : ''}{e.room ? ` · ${e.room}` : ''}{e.guests ? ` · ${t('aiDraft.guests', { count: e.guests })}` : ''}</span>
            {e.staffing.length > 0 && <div className="small">{t('aiDraft.needs', { list: e.staffing.map((x) => `${jobs[x.jobCodeId]?.name || ''} ${x.count}${x.start ? ` @ ${fmtTime(x.start)}` : ''}`).join(', ') })}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Estimate, instruction, keep/replace, Generate / Rule-based. */
function Generate({ ws, run, onRun }) {
  const t = useT();
  const { call, toast } = useApp();
  const [est, setEst] = useState(null);
  const [instruction, setInstruction] = useState('');
  const [drafts, setDrafts] = useState('keep');
  const [busy, setBusy] = useState('');
  const [off, setOff] = useState(null);
  useEffect(() => {
    setEst(null); setOff(null);
    if (IS_DEMO) return;
    call('schedulePlan.estimate', { weekStart: ws }).then(setEst).catch(() => setEst(null));
  }, [ws]);
  const draft = async (mode, fallback = false) => {
    setBusy(mode); setOff(null);
    try {
      const r = await call('schedulePlan.draft', { weekStart: ws, mode: IS_DEMO ? 'rules' : mode, instruction, drafts, fallback });
      if (r.preview) { onRun(r.preview); if (r.aiUnavailable) toast(t('aiDraft.fallbackNote', { message: r.aiUnavailable.message })); }
      else if (r.aiUnavailable) setOff(r.aiUnavailable);
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(''); }
  };
  const ai = est?.ai;
  const aiOk = !IS_DEMO && ai?.available;
  return (
    <div className="card card-pad col" style={{ gap: 10 }}>
      <h2 style={{ margin: 0 }}>{run ? t('aiDraft.regenerate') : t('aiDraft.generateTitle')}</h2>
      <Field label={t('aiDraft.instruction')}><input className="input" value={instruction} maxLength={500} placeholder={t('aiDraft.instructionPlaceholder')} onChange={(e) => setInstruction(e.target.value)} /></Field>
      <div className="row wrap" style={{ gap: 14 }}>
        <label className="check small"><input type="radio" name="aid-drafts" checked={drafts === 'keep'} onChange={() => setDrafts('keep')} />{t('aiDraft.keepDrafts')}</label>
        <label className="check small"><input type="radio" name="aid-drafts" checked={drafts === 'replace'} onChange={() => setDrafts('replace')} />{t('aiDraft.replaceDrafts')}</label>
      </div>
      {est && (
        <div className="small muted">
          {t('aiDraft.estimate', { usd: usd(est.usd) })}
          {ai && <> · {t('aiDraft.usage', { used: usd(ai.draftUsedUsd), cap: ai.draftCapUsd != null ? t('aiDraft.capOf', { cap: usd(ai.draftCapUsd) }) : '' })}</>}
        </div>
      )}
      {(off || (ai && !ai.available)) && (
        <div className="alert warn"><Icon name="alert" size={16} /><span>{(off || ai).message || t('aiDraft.aiOff')}</span></div>
      )}
      <div className="row wrap" style={{ gap: 8 }}>
        <button type="button" className="btn primary" disabled={!!busy || !aiOk} onClick={() => draft('ai')}><Icon name="sparkle" />{run ? t('aiDraft.regenerate') : t('aiDraft.generate')}</button>
        <button type="button" className={`btn ${aiOk ? 'ghost' : ''}`} disabled={!!busy} onClick={() => draft('rules')} title={t('aiDraft.rulesOnlyTitle')}>{off || (ai && !ai.available) || IS_DEMO ? t('aiDraft.offerRules') : t('aiDraft.rulesOnly')}</button>
        {busy && <span className="small muted">{t('aiDraft.working')}</span>}
      </div>
    </div>
  );
}

/** The preview: people × days, reasons on hover, gaps, removed, totals; Apply / Discard. */
function Preview({ p, onChange }) {
  const t = useT();
  const { call, toast, jobs } = useApp();
  const [drafts, setDrafts] = useState(p.drafts || 'keep');
  const [busy, setBusy] = useState(false);
  const codeText = (c) => (c.startsWith('rule:') ? `${t('aiDraft.code.rule')}: ${p.rules[c.slice(5)] || ''}` : t(`aiDraft.code.${c}`));
  const apply = async () => {
    setBusy(true);
    try {
      const r = await call('schedulePlan.apply', { runId: p.id, drafts });
      toast(t('aiDraft.applied', { count: r.created }));
      onChange(r.preview);
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  const discard = async () => {
    setBusy(true);
    try { await call('schedulePlan.discard', { runId: p.id }); toast(t('aiDraft.discarded')); onChange({ ...p, status: 'discarded' }); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  const T = p.totals;
  return (
    <div className="card card-pad col aid-preview" style={{ gap: 12 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <h2 style={{ margin: 0 }}>{t('aiDraft.previewTitle')}</h2>
        <span className={`badge ${p.mode === 'ai' ? 'brand' : ''}`}>{p.mode === 'ai' ? t('aiDraft.previewAi') : t('aiDraft.previewRules')}{p.auto ? ` · ${t('aiDraft.previewAuto')}` : ''}</span>
        <span className={`badge ${p.status === 'preview' ? 'warn' : p.status === 'applied' ? 'ok' : ''}`}>{t(`aiDraft.status_${p.status}`)}</span>
        <span className="spacer" />
        <span className="small muted">{t('aiDraft.madeBy', { at: stamp(p.createdAt), name: p.by })}</span>
      </div>
      {p.fallbackReason && <div className="alert warn small"><Icon name="alert" size={14} /><span>{t('aiDraft.fallbackNote', { message: t('aiDraft.aiOff') })}</span></div>}
      {p.summary && <div className="small">{p.summary}</div>}
      <div className="aid-stats">
        <span><b>{t('aiDraft.shifts', { count: T.shifts })}</b></span>
        <span>{t('aiDraft.hours', { hours: num(T.proposedHours) })} <span className="muted">{t('aiDraft.keptHours', { hours: num(T.keptHours) })}</span></span>
        {p.canSeeCost && T.proposedCost != null && <span>{t('aiDraft.cost', { cost: money(T.proposedCost + T.keptCost) })}</span>}
        {p.canSeeCost && T.laborPct != null && <span className={`badge ${T.laborPct > T.targetLaborPct ? 'bad' : 'ok'}`}>{t('aiDraft.laborPct', { pct: T.laborPct, target: T.targetLaborPct })}</span>}
        <span className={`badge ${T.gaps ? 'warn' : 'ok'}`}>{T.gaps ? t('aiDraft.gapsCount', { count: T.gaps }) : t('aiDraft.noGaps')}</span>
        {p.skillMix.swaps > 0 && <span className="badge">{t('aiDraft.skillSwaps', { count: p.skillMix.swaps })}</span>}
        {p.skillMix.failing.length > 0 && <span className="badge warn">{t('aiDraft.skillFailing', { count: p.skillMix.failing.length })}</span>}
      </div>
      <div className="aid-scroll">
        <table className="aid-grid">
          <thead><tr><th>{t('aiDraft.person')}</th>{p.days.map((d) => <th key={d}>{dowShort(dow(d))} <span className="tiny muted">{prettyDate(d, { dow: false })}</span></th>)}<th>{t('aiDraft.total')}</th></tr></thead>
          <tbody>
            {Object.keys(p.dayNotes || {}).length > 0 && (
              <tr className="aid-notes"><th scope="row">{t('aiDraft.dayNotes')}</th>{p.days.map((d) => <td key={d} className="tiny">{p.dayNotes[d] || ''}</td>)}<td /></tr>
            )}
            {p.people.map((x) => (
              <tr key={x.userId}>
                <th scope="row">{x.name}</th>
                {p.days.map((d) => (
                  <td key={d}>
                    {x.shifts.filter((s) => s.date === d).map((s, i) => (
                      <div key={i} className={`aid-chip ${s.by}`} style={{ '--jc': jobs[s.jobCodeId]?.color || '#888' }}
                        title={[s.reason, t(`aiDraft.reasonBy.${s.by}`), s.event, ...s.soft.map(codeText)].filter(Boolean).join('\n')}>
                        <span className="aid-t">{fmtTime(s.start)}{s.end ? `–${fmtTime(s.end)}` : ''}</span>
                        <span className="aid-sub">{s.position}{s.room ? ` · ${s.room}` : ''}</span>
                        {s.soft.length > 0 && <span className="aid-warn">!</span>}
                      </div>
                    ))}
                  </td>
                ))}
                <td className="num small">{num(x.hours)}{x.keptHours ? <span className="muted"> +{num(x.keptHours)}</span> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="aid-two">
        <div className="col" style={{ gap: 4 }}>
          <b>{t('aiDraft.gapsTitle')}</b>
          {!p.gaps.length ? <div className="small muted">{t('aiDraft.noGaps')}</div> : p.gaps.map((g) => (
            <div key={g.slotKey} className="small"><Icon name="alert" size={12} /> {prettyDate(g.date)} · {t('aiDraft.gapLine', { position: g.position, room: g.room || '—', daypart: g.daypart, count: g.missing })}{g.why ? <span className="muted"> — {g.why}</span> : null}</div>
          ))}
        </div>
        <div className="col" style={{ gap: 4 }}>
          <b>{t('aiDraft.droppedTitle')}</b>
          <div className="tiny muted">{t('aiDraft.droppedHelp')}</div>
          {p.dropped.slice(0, 30).map((d, i) => (
            <div key={i} className="small">{d.name || '—'} · {d.date ? prettyDate(d.date) : ''} {d.position ? `· ${d.position}` : ''}: <span className="muted">{d.codes.map(codeText).join(', ')}</span></div>
          ))}
          {p.bent.length > 0 && <><b style={{ marginTop: 6 }}>{t('aiDraft.bentTitle')}</b>{p.bent.slice(0, 20).map((b, i) => <div key={i} className="small">{b.name} · {prettyDate(b.date)}: <span className="muted">{b.codes.map(codeText).join(', ')}</span></div>)}</>}
        </div>
      </div>
      {p.status === 'preview' && (
        <div className="col" style={{ gap: 8 }}>
          <div className="row wrap" style={{ gap: 14 }}>
            <label className="check small"><input type="radio" name="aid-apply" checked={drafts === 'keep'} onChange={() => setDrafts('keep')} />{t('aiDraft.keepDrafts')}</label>
            <label className="check small"><input type="radio" name="aid-apply" checked={drafts === 'replace'} onChange={() => setDrafts('replace')} />{t('aiDraft.replaceDrafts')}</label>
          </div>
          <div className="row wrap" style={{ gap: 8 }}>
            <button type="button" className="btn primary" disabled={busy || !T.shifts} onClick={apply}><Icon name="check" />{t('aiDraft.apply')}</button>
            <button type="button" className="btn ghost" disabled={busy} onClick={discard}><Icon name="x" />{t('aiDraft.discard')}</button>
          </div>
          <div className="tiny muted">{t('aiDraft.applyHelp')}</div>
        </div>
      )}
      {p.applied && (
        <div className="row wrap" style={{ gap: 8 }}>
          <span className="small">{t('aiDraft.appliedLine', { at: stamp(p.applied.at), name: p.applied.by, count: p.applied.stillDraft, published: p.applied.published })}</span>
          <a className="btn sm" href="#/schedule" onClick={() => setWeekForSchedule(p.weekStart)}><Icon name="grid" />{t('aiDraft.toSchedule')}</a>
        </div>
      )}
    </div>
  );
}

export default function DraftWithAi({ parts = [] }) {
  const t = useT();
  const { call, toast, today, settings, has, isMgr } = useApp();
  const ws = /^\d{4}-\d{2}-\d{2}$/.test(parts[1] || '') ? weekStart(parts[1], settings.weekStartDow) : weekStart(addDays(today, 7), settings.weekStartDow);
  const runId = parts[2] || '';
  const [data, setData] = useState(null);
  const [run, setRun] = useState(null);
  useEffect(() => { setData(null); call('schedulePlan.inputs.get', { weekStart: ws }).then(setData).catch((e) => toast(e.message, 'bad')); }, [ws]);
  useEffect(() => { setRun(null); if (runId) call('schedulePlan.preview.get', { runId }).then(setRun).catch((e) => toast(e.message, 'bad')); }, [runId]);
  if (!isMgr || !has('scheduleDraft')) return <div className="empty">{t('aiDraft.aiOff')}</div>;
  const showRun = (p) => { setRun(p); if (p.id !== runId) go(ws, p.id); };
  return (
    <div className="col aid-page" style={{ gap: 14 }}>
      <div className="toolbar">
        <div className="weeknav row" style={{ gap: 6 }}>
          <button className="btn icon sm" onClick={() => go(addDays(ws, -7))} aria-label={t('aiDraft.prevWeek')}><Icon name="left" /></button>
          <div className="label"><b>{t('aiDraft.week', { date: prettyDate(ws) })}</b></div>
          <button className="btn icon sm" onClick={() => go(addDays(ws, 7))} aria-label={t('aiDraft.nextWeek')}><Icon name="right" /></button>
        </div>
        <span className="spacer" />
        <a className="btn sm ghost" href="#/schedule" onClick={() => setWeekForSchedule(ws)}><Icon name="grid" />{t('aiDraft.toSchedule')}</a>
      </div>
      <div className="help" style={{ margin: 0 }}>{t('aiDraft.intro')}</div>
      {run && <Preview key={run.id + run.status} p={run} onChange={setRun} />}
      {!data ? <div className="empty">{t('aiDraft.loading')}</div> : (
        <>
          <Generate ws={ws} run={run} onRun={showRun} />
          <ParsTable data={data} onSaved={setData} />
          <WeekFacts data={data} />
          <div className="card card-pad col" style={{ gap: 10 }}>
            <h2 style={{ margin: 0 }}>{t('aiDraft.rulesTitle')}</h2>
            <div className="help" style={{ margin: 0 }}>{t('aiDraft.rulesHelp')}</div>
            <RulesEditor rules={data.rules} onSaved={(rules) => setData({ ...data, rules })} />
          </div>
          {data.runs.length > 0 && (
            <div className="card card-pad col" style={{ gap: 6 }}>
              <h2 style={{ margin: 0 }}>{t('aiDraft.runsTitle')}</h2>
              {data.runs.map((r) => (
                <div key={r.id} className="row small" style={{ gap: 8 }}>
                  <span>{stamp(r.createdAt)} · {r.by} · {r.mode === 'ai' ? t('aiDraft.previewAi') : t('aiDraft.previewRules')} · {t('aiDraft.shifts', { count: r.shifts })}</span>
                  <span className="badge">{t(`aiDraft.status_${r.status}`)}</span>
                  <a className="link" href={`#/draft-ai/${ws}/${r.id}`}>{t('aiDraft.open')}</a>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
