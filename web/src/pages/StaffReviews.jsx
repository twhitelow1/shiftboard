// Staff performance reviews (core/perf-reviews.js): the Staff reviews page (#/staff-reviews: cycles, who's due or
// overdue, completion, averages by section and position, CSV, and #/staff-reviews/<id>: one review to fill in, finalize
// and print), the Reviews box in Team → person and the schedule's person panel (PersonReviews), My reviews for the
// employee (#/my-reviews: read and sign), and the "Suggested from review" chip next to a rating (ReviewSuggestion).
// Settings → Staff reviews (the template and cycles) is StaffReviewsSettings.jsx. The server decides who sees what;
// employees never get facts, ratings or (unless shared) scores. Section names and questions are the restaurant's, in
// English and Spanish as typed.
import React, { useEffect, useMemo, useState } from 'react';
import { useApp, Icon, Empty, Modal, Field, useAction, JobDot } from '../ui.jsx';
import { useT, prettyDate, stampDay, getLang } from '../i18n/index.js';
import { ApiError } from '../api.js';
import '../staff-reviews.css';

export const pick = (label, lang) => (label ? label[lang] || label.en || '' : '');
const num = (v, d = 2) => (v == null ? '—' : String(Math.round(v * 10 ** d) / 10 ** d));
const STATUS_BADGE = { final: 'ok', draft: 'warn', none: '' };

async function suggestWithAi(id) {
  const res = await fetch('/api/staff-reviews/suggest', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-ShiftBoard-Language': getLang() },
    body: JSON.stringify({ id }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new ApiError(res.status, data.error || `Request failed (${res.status})`), { reason: data.reason || null });
  return data.result?.suggestions || {};
}

// ---------------------------------------------------------------- the page

export default function StaffReviews({ parts = [] }) {
  const { has } = useApp();
  if (!has('reviewsView')) return <MyReviews />;
  if (parts[1]) return <ReviewPage id={decodeURIComponent(parts[1])} />;
  return <Overview />;
}

function Overview() {
  const t = useT();
  const { call, version, jobs, lang } = useApp();
  const [cycleId, setCycleId] = useState('');
  const [jobCodeId, setJob] = useState('');
  const [status, setStatus] = useState('');
  const [data, setData] = useState(null);
  const [run, busy] = useAction();
  useEffect(() => { call('staffReviews.remind').catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { call('staffReviews.overview.get', { cycleId, jobCodeId, status }).then(setData).catch(() => setData(false)); }, [cycleId, jobCodeId, status, version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (data === false) return <Empty icon="alert" title={t('staffReviews.loadFailed')} />;
  if (!data) return <div className="empty">{t('common.loading')}</div>;
  const cyc = data.cycle;
  const start = async (userId) => {
    const r = await run(() => call('staffReviews.start', { userId, cycleId: cyc.id }));
    if (r) location.hash = `#/staff-reviews/${r.id}`;
  };
  const alerts = data.cycles.filter((c) => c.overdue || c.dueSoon);
  const csv = () => {
    const head = [t('common.name'), t('staffReviews.position'), t('staffReviews.status'), t('staffReviews.overall'), t('staffReviews.points'), ...data.sections.map((s) => pick(s.title, lang)), t('staffReviews.reviewer'), t('staffReviews.finalizedOn'), t('staffReviews.signed')];
    const rows = data.rows.map((r) => [r.name, jobs[r.jobCodeId]?.name || '', t(`staffReviews.st_${r.status}`), r.overall ?? '', r.points != null ? `${r.points}/${r.maxPoints}` : '',
      ...data.sections.map((s) => r.sections[s.id] ?? ''), r.reviewer, r.finalizedAt ? r.finalizedAt.slice(0, 10) : '', r.acknowledged ? t('staffReviews.yes') : '']);
    const text = [head, ...rows].map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`﻿${text}`], { type: 'text/csv;charset=utf-8' }));
    a.download = `staff-reviews-${cyc?.key || cyc?.start || 'all'}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <div className="col sr-page" style={{ gap: 12 }}>
      {alerts.map((c) => (
        <div key={c.id} className={`alert ${c.overdue ? 'bad' : 'warn'}`}><Icon name="clock" size={16} />
          <span>{t(c.overdue ? 'staffReviews.bannerOverdue' : 'staffReviews.bannerDue', { cycle: pick(c.label, lang), date: prettyDate(c.due), count: c.people - c.done })}</span></div>
      ))}
      <div className="help" style={{ margin: 0 }}>{t('staffReviews.pageHelp')}</div>
      {!data.cycles.length && !cycleId ? (
        <Empty icon="star" title={t('staffReviews.noCycles')}><a className="btn primary" href="#/settings/staff-reviews"><Icon name="settings" />{t('staffReviews.setUp')}</a></Empty>
      ) : (
        <>
          <div className="sr-cycles">
            {data.cycles.map((c) => (
              <button key={c.id} className={`card card-pad sr-cycle ${cyc?.id === c.id ? 'on' : ''}`} onClick={() => setCycleId(c.id)}>
                <b>{pick(c.label, lang)}</b>
                <span className="tiny muted">{prettyDate(c.start)} – {prettyDate(c.end)}</span>
                <span className="tiny">{t('staffReviews.dueOn', { date: prettyDate(c.due) })}{c.overdue ? <span className="badge bad" style={{ marginLeft: 6 }}>{t('staffReviews.overdue')}</span> : null}</span>
                <div className="sr-bar" aria-label={t('staffReviews.completion', { pct: c.pct })}><i style={{ width: `${c.pct}%` }} /></div>
                <span className="tiny">{t('staffReviews.doneOf', { done: c.done, count: c.people, pct: c.pct })}</span>
              </button>
            ))}
          </div>
          <div className="toolbar" style={{ margin: 0 }}>
            <select className="input" style={{ maxWidth: 200 }} value={jobCodeId} onChange={(e) => setJob(e.target.value)} aria-label={t('staffReviews.position')}>
              <option value="">{t('staffReviews.allPositions')}</option>
              {Object.values(jobs).filter((j) => !j.archived).map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
            </select>
            <select className="input" style={{ maxWidth: 180 }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label={t('staffReviews.status')}>
              <option value="">{t('staffReviews.allStatuses')}</option>
              {['none', 'draft', 'final', 'overdue'].map((s) => <option key={s} value={s}>{t(`staffReviews.st_${s}`)}</option>)}
            </select>
            <span className="spacer" />
            <button className="btn sm" onClick={csv} disabled={!data.rows.length}><Icon name="download" />{t('staffReviews.exportCsv')}</button>
            <a className="btn sm ghost" href="#/settings/staff-reviews"><Icon name="settings" />{t('staffReviews.template')}</a>
          </div>
          <div className="card table-wrap">
            <table className="table sr-table">
              <thead><tr><th>{t('common.name')}</th><th>{t('staffReviews.status')}</th><th /><th style={{ textAlign: 'right' }}>{t('staffReviews.overall')}</th>
                <th style={{ textAlign: 'right' }} className="desktop-only">{t('staffReviews.points')}</th>
                {data.sections.map((s) => <th key={s.id} className="desktop-only" style={{ textAlign: 'right' }}>{pick(s.title, lang)}</th>)}</tr></thead>
              <tbody>
                {!data.rows.length && <tr><td colSpan={5 + data.sections.length} className="muted small">{t('staffReviews.nobody')}</td></tr>}
                {data.rows.map((r) => (
                  <tr key={r.userId}>
                    <td><span className="row" style={{ gap: 6 }}><JobDot job={jobs[r.jobCodeId]} /><span>{r.name}</span></span></td>
                    <td><span className={`badge ${r.overdue ? 'bad' : STATUS_BADGE[r.status]}`}>{t(r.overdue ? 'staffReviews.st_overdue' : `staffReviews.st_${r.status}`)}</span>
                      {r.acknowledged && <span className="badge ok" style={{ marginLeft: 4 }} title={t('staffReviews.signed')}><Icon name="check" size={12} /></span>}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {r.reviewId ? <a className="btn sm" href={`#/staff-reviews/${r.reviewId}`}>{t(r.status === 'final' ? 'staffReviews.open' : 'staffReviews.continue')}</a>
                        : data.canEdit && <button className="btn sm primary" disabled={busy} onClick={() => start(r.userId)}><Icon name="plus" />{t('staffReviews.start')}</button>}
                    </td>
                    <td style={{ textAlign: 'right' }}><b>{num(r.overall)}</b></td>
                    <td style={{ textAlign: 'right' }} className="desktop-only">{r.points != null ? `${num(r.points, 1)}/${num(r.maxPoints, 1)}` : '—'}</td>
                    {data.sections.map((s) => <td key={s.id} className="desktop-only" style={{ textAlign: 'right' }}>{num(r.sections[s.id])}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(data.bySection.length > 0 || data.byPosition.length > 0) && (
            <div className="grid2">
              <div className="card card-pad col" style={{ gap: 6 }}>
                <b>{t('staffReviews.avgBySection')}</b>
                {data.bySection.map((s) => <Meter key={s.id} label={pick(s.title, lang)} value={s.avg} sub={t('staffReviews.reviewsCount', { count: s.count })} />)}
              </div>
              <div className="card card-pad col" style={{ gap: 6 }}>
                <b>{t('staffReviews.avgByPosition')}</b>
                {data.byPosition.map((p) => <Meter key={p.jobCodeId} label={jobs[p.jobCodeId]?.name || '—'} value={p.avg} sub={t('staffReviews.reviewsCount', { count: p.count })} />)}
                {data.overall != null && <div className="small">{t('staffReviews.overallAvg', { avg: num(data.overall) })}</div>}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Meter({ label, value, sub }) {
  return (
    <div className="sr-meter">
      <span className="small" style={{ flex: '1 1 140px' }}>{label}</span>
      <div className="sr-bar" style={{ flex: '2 1 120px' }}><i style={{ width: `${value ? (value / 5) * 100 : 0}%` }} /></div>
      <b className="small" style={{ width: 40, textAlign: 'right' }}>{num(value)}</b>
      {sub && <span className="tiny muted" style={{ width: 80 }}>{sub}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- one review

function ReviewPage({ id }) {
  const t = useT();
  return (
    <div className="col sr-page" style={{ gap: 12 }}>
      <div className="row no-print"><a className="btn sm ghost" href="#/staff-reviews"><Icon name="left" />{t('staffReviews.back')}</a></div>
      <ReviewForm id={id} full />
    </div>
  );
}

/** The form: questions 1–5, section averages and points, comments, the facts, AI suggestions, save, finalize, print. */
export function ReviewForm({ id, full = false, onClose }) {
  const t = useT();
  const { call, version, lang, has } = useApp();
  const [rv, setRv] = useState(null);
  const [answers, setAnswers] = useState({});
  const [comments, setComments] = useState({});
  const [overall, setOverall] = useState('');
  const [dirty, setDirty] = useState(false);
  const [ai, setAi] = useState(null); // { qid: { score, reason } }
  const [aiBusy, setAiBusy] = useState(false);
  const [aiErr, setAiErr] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState(null);
  const [run, busy] = useAction();
  const load = () => call('staffReviews.get', { id }).then((r) => { setRv(r); setAnswers(r.answers); setComments(r.comments); setOverall(r.overallComment); setDirty(false); }).catch(() => setRv(false));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (rv && !dirty) load(); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const score = useMemo(() => (rv ? scoreOf(rv.sections, answers) : null), [rv, answers]);
  if (rv === false) return <Empty icon="alert" title={t('staffReviews.loadFailed')} />;
  if (!rv) return <div className="empty">{t('common.loading')}</div>;
  const locked = rv.status !== 'draft' || !rv.canEdit;
  const setA = (qid, v) => { if (locked) return; setAnswers({ ...answers, [qid]: answers[qid] === v ? null : v }); setDirty(true); };
  const save = (extra = {}) => run(() => call('staffReviews.save', { id, answers, comments, overallComment: overall, ...extra }), extra.silent ? undefined : t('staffReviews.saved'))
    .then((r) => { if (r) { setRv({ ...rv, ...r, facts: rv.facts }); setDirty(false); } return r; });
  const finalize = async () => {
    if (dirty && !(await save({ silent: true }))) return;
    const r = await run(() => call('staffReviews.finalize', { id }), t('staffReviews.finalized'));
    setConfirm(false);
    if (r) { setRv({ ...rv, ...r, facts: rv.facts }); setResult(r.suggested || null); }
  };
  const suggest = async () => {
    setAiBusy(true); setAiErr('');
    try { setAi(await suggestWithAi(id)); } catch (e) { setAiErr(e.reason ? t(`staffReviews.ai_${['no_key', 'off', 'cap', 'plan'].includes(e.reason) ? e.reason : 'other'}`) : e.message); }
    setAiBusy(false);
  };
  const share = (patch) => { setRv((cur) => ({ ...cur, ...patch })); return shareSave(patch); };
  const shareSave = (patch) => (rv.status === 'draft' ? save(patch) : run(() => call('staffReviews.share', { id, ...patch }), t('staffReviews.saved')).then((r) => r && setRv({ ...rv, ...r })));
  const cycleLabel = pick(rv.cycle?.label, lang);
  return (
    <div className={`sr-form ${full ? 'full' : ''}`}>
      <div className="print-only sr-print-head"><h1>{rv.name}</h1><div>{cycleLabel} · {prettyDate(rv.start)} – {prettyDate(rv.end)}</div></div>
      <div className="card card-pad col sr-head" style={{ gap: 6 }}>
        <div className="row wrap" style={{ gap: 8 }}>
          <h2 style={{ flex: 1, margin: 0 }}>{rv.name} · {cycleLabel}</h2>
          <span className={`badge ${STATUS_BADGE[rv.status]}`}>{t(`staffReviews.st_${rv.status}`)}</span>
        </div>
        <div className="small muted">{prettyDate(rv.start)} – {prettyDate(rv.end)} · {t('staffReviews.dueOn', { date: prettyDate(rv.cycle?.due) })}</div>
        {rv.status === 'final' && <div className="small"><Icon name="lock" size={12} /> {t('staffReviews.lockedBy', { name: rv.finalizedBy || rv.reviewer, date: stampDay(rv.finalizedAt) })}</div>}
        {rv.ack && <div className="small"><Icon name="check" size={12} /> {t('staffReviews.signedOn', { date: stampDay(rv.ack.at) })}{rv.ack.comment ? ` · “${rv.ack.comment}”` : ''}</div>}
        <div className="sr-total">
          <div><span className="tiny muted">{t('staffReviews.overall')}</span><b className="sr-big">{num(score.overall)}</b><span className="tiny muted">/ 5</span></div>
          <div><span className="tiny muted">{t('staffReviews.points')}</span><b className="sr-big">{num(score.points, 1)}</b><span className="tiny muted">/ {num(score.maxPoints, 1)}</span></div>
          <div><span className="tiny muted">{t('staffReviews.answered')}</span><b className="sr-big">{score.answered}</b><span className="tiny muted">/ {score.count}</span></div>
        </div>
      </div>
      {result && result.length > 0 && (
        <div className="alert ok"><Icon name="star" size={16} /><span>{result.some((x) => x.applied) ? t('staffReviews.appliedNote', { value: result[0].value }) : t('staffReviews.suggestedNote', { value: result[0].value })}</span></div>
      )}
      <div className="sr-grid">
        <div className="col" style={{ gap: 10 }}>
          {!locked && (
            <div className="card card-pad col no-print" style={{ gap: 6 }}>
              <div className="row wrap" style={{ gap: 8 }}>
                <span className="small" style={{ flex: '1 1 220px' }}>{t('staffReviews.aiHelp')}</span>
                <button className="btn sm" disabled={aiBusy} onClick={suggest}><Icon name="sparkle" />{aiBusy ? t('staffReviews.aiThinking') : t('staffReviews.aiSuggest')}</button>
              </div>
              {aiErr && <div className="small bad-text">{aiErr}</div>}
              {ai && <div className="tiny muted">{t('staffReviews.aiConfirm')}</div>}
            </div>
          )}
          {rv.sections.map((s, i) => {
            const sc = score.sections[i];
            return (
              <section key={s.id} className="card card-pad col sr-section" style={{ gap: 8 }}>
                <div className="row wrap" style={{ gap: 8 }}>
                  <h3 style={{ flex: 1, margin: 0 }}>{pick(s.title, lang)}</h3>
                  <span className="small">{t('staffReviews.sectionAvg', { avg: num(sc.avg) })}</span>
                  <span className="badge">{t('staffReviews.sectionPoints', { points: num(sc.points, 1), max: num(sc.max, 1), weight: s.weight })}</span>
                </div>
                {s.questions.map((q) => (
                  <div key={q.id} className="sr-q">
                    <span className="small sr-qtext">{pick(q.text, lang)}</span>
                    <div className="sr-scale" role="radiogroup" aria-label={pick(q.text, lang)}>
                      {[1, 2, 3, 4, 5].map((v) => (
                        <button key={v} role="radio" aria-checked={answers[q.id] === v} disabled={locked}
                          className={`sr-dot ${answers[q.id] === v ? 'on' : ''} ${ai?.[q.id]?.score === v && answers[q.id] !== v ? 'ai' : ''}`} onClick={() => setA(q.id, v)}>{v}</button>
                      ))}
                    </div>
                    {ai?.[q.id] && !locked && <div className="tiny sr-ai"><Icon name="sparkle" size={11} /> {t('staffReviews.aiSays', { score: ai[q.id].score })} {ai[q.id].reason}</div>}
                  </div>
                ))}
                {s.comments && (locked ? (comments[s.id] ? <div className="small sr-comment">{comments[s.id]}</div> : null)
                  : <textarea className="input" rows={2} maxLength={2000} placeholder={t('staffReviews.commentPlaceholder')} value={comments[s.id] || ''} onChange={(e) => { setComments({ ...comments, [s.id]: e.target.value }); setDirty(true); }} />)}
              </section>
            );
          })}
          <div className="card card-pad col" style={{ gap: 6 }}>
            <b>{t('staffReviews.overallComment')}</b>
            {locked ? <div className="small sr-comment">{overall || '—'}</div>
              : <textarea className="input" rows={3} maxLength={2000} value={overall} onChange={(e) => { setOverall(e.target.value); setDirty(true); }} />}
          </div>
          {rv.canEdit && (
            <div className="card card-pad col no-print" style={{ gap: 6 }}>
              <label className="check small"><input type="checkbox" checked={rv.share} onChange={(e) => share({ share: e.target.checked })} />{t('staffReviews.shareWith')}</label>
              <label className="check small"><input type="checkbox" checked={rv.shareScores} disabled={!rv.share} onChange={(e) => share({ shareScores: e.target.checked })} />{t('staffReviews.shareScores')}</label>
              <div className="tiny muted">{t('staffReviews.shareHelp')}</div>
            </div>
          )}
          <div className="row wrap no-print" style={{ gap: 8 }}>
            {!locked && <button className="btn" disabled={busy} onClick={() => save()}><Icon name="check" />{t('staffReviews.saveDraft')}</button>}
            {!locked && <button className="btn primary" disabled={busy || !score.complete} title={score.complete ? '' : t('staffReviews.answerAll')} onClick={() => setConfirm(true)}><Icon name="lock" />{t('staffReviews.finalize')}</button>}
            {!locked && !score.complete && <span className="tiny muted">{t('staffReviews.answerAll')}</span>}
            <span className="spacer" />
            {full ? <button className="btn ghost" onClick={() => window.print()}><Icon name="print" />{t('staffReviews.print')}</button>
              : <a className="btn ghost" href={`#/staff-reviews/${id}`} onClick={onClose}><Icon name="export" />{t('staffReviews.openFull')}</a>}
          </div>
        </div>
        <Facts facts={rv.facts} />
      </div>
      {confirm && (
        <Modal title={t('staffReviews.finalizeTitle')} onClose={() => setConfirm(false)}
          footer={<><span className="spacer" /><button className="btn" onClick={() => setConfirm(false)}>{t('common.cancel')}</button><button className="btn primary" disabled={busy} onClick={finalize}><Icon name="lock" />{t('staffReviews.finalize')}</button></>}>
          <div className="col" style={{ gap: 8 }}>
            <div>{t('staffReviews.finalizeHelp', { overall: num(score.overall) })}</div>
            {rv.share && <div className="small muted">{t(rv.shareScores ? 'staffReviews.finalizeShareScores' : 'staffReviews.finalizeShare')}</div>}
          </div>
        </Modal>
      )}
    </div>
  );
}

/** The same math as core/perf-reviews.js scoreReview, for the live totals while typing (the server's is the record). */
function scoreOf(sections, answers) {
  let points = 0, maxPoints = 0, weights = 0, answered = 0, count = 0;
  const r2 = (n) => Math.round(n * 100) / 100;
  const rows = sections.map((s) => {
    const vals = s.questions.map((q) => answers[q.id]).filter((v) => Number.isInteger(v) && v >= 1 && v <= 5);
    const avg = vals.length ? r2(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
    const w = Number(s.weight) || 0;
    answered += vals.length; count += s.questions.length;
    if (avg != null) { points += avg * w; maxPoints += 5 * w; weights += w; }
    return { avg, points: avg == null ? null : r2(avg * w), max: 5 * w };
  });
  return { sections: rows, points: r2(points), maxPoints: r2(maxPoints), overall: weights ? r2(points / weights) : null, answered, count, complete: count > 0 && answered === count };
}

/** The data sidebar: what the app knows about the period. */
function Facts({ facts }) {
  const t = useT();
  if (!facts) return null;
  const a = facts.attendance, rv = facts.raves, m = facts.menu, tw = facts.teamwork;
  const Row = ({ k, v, warn }) => <div className="sr-fact"><span>{k}</span><b className={warn ? 'bad-text' : ''}>{v}</b></div>;
  return (
    <aside className="col sr-facts" style={{ gap: 10 }}>
      <div className="tiny muted">{t('staffReviews.factsHelp', { from: prettyDate(facts.start), to: prettyDate(facts.to) })}</div>
      {facts.future ? <div className="card card-pad small muted">{t('staffReviews.factsFuture')}</div> : (
        <>
          <div className="card card-pad col" style={{ gap: 4 }}>
            <b className="small"><Icon name="clock" size={13} /> {t('staffReviews.f_attendance')}</b>
            <Row k={t('staffReviews.f_shifts')} v={a.shifts} />
            {a.hasClock ? (
              <>
                <Row k={t('staffReviews.f_late')} v={a.lateIn ? `${a.lateIn}${a.avgLateMinutes ? ` · ${t('staffReviews.f_avgMin', { min: a.avgLateMinutes })}` : ''}` : 0} warn={a.lateIn > 0} />
                <Row k={t('staffReviews.f_earlyOut')} v={a.earlyOut} warn={a.earlyOut > 0} />
                <Row k={t('staffReviews.f_noShow')} v={a.noShow} warn={a.noShow > 0} />
                <Row k={t('staffReviews.f_unscheduled')} v={a.unscheduled} />
                <Row k={t('staffReviews.f_hours')} v={`${a.actualHours} / ${a.schedHours} (${a.diffHours > 0 ? '+' : ''}${a.diffHours})`} />
                {a.noClockData > 0 && <div className="tiny muted">{t('staffReviews.f_noClockSome', { count: a.noClockData })}</div>}
              </>
            ) : <div className="tiny muted">{t('staffReviews.f_noClock')}</div>}
          </div>
          <div className="card card-pad col" style={{ gap: 4 }}>
            <b className="small"><Icon name="star" size={13} /> {t('staffReviews.f_raves')}</b>
            <Row k={t('staffReviews.f_kudos')} v={rv.kudos} />
            <Row k={t('staffReviews.f_mentions')} v={`${rv.mentions}${rv.fiveStar ? ` · ${t('staffReviews.f_fiveStar', { count: rv.fiveStar })}` : ''}`} />
            <Row k={t('staffReviews.f_requests')} v={rv.requests} />
            {rv.snippets.map((s, i) => <div key={i} className="tiny sr-snip">“{s.text}”<span className="muted"> · {s.stars ? `${s.stars}★ · ` : ''}{prettyDate(s.date)}</span></div>)}
          </div>
          <div className="card card-pad col" style={{ gap: 4 }}>
            <b className="small"><Icon name="book" size={13} /> {t('staffReviews.f_menu')}</b>
            <Row k={t('staffReviews.f_quizzes')} v={m.attempts ? `${m.attempts} · ${m.avgPct}%` : 0} />
            <Row k={t('staffReviews.f_passed')} v={m.passed} />
            <Row k={t('staffReviews.f_mastered')} v={m.mastered} />
          </div>
          <div className="card card-pad col" style={{ gap: 4 }}>
            <b className="small"><Icon name="users" size={13} /> {t('staffReviews.f_teamwork')}</b>
            <Row k={t('staffReviews.f_pickups')} v={tw.pickups} />
            <Row k={t('staffReviews.f_drops')} v={tw.drops} />
            <Row k={t('staffReviews.f_swaps')} v={tw.swaps} />
          </div>
          <div className="tiny muted">{t('staffReviews.f_uniformNote')}</div>
        </>
      )}
    </aside>
  );
}

// ---------------------------------------------------------------- a person's reviews (Team, person panel)

export function PersonReviews({ person, inPanel = false, onClose }) {
  const t = useT();
  const { call, version, has, me, lang } = useApp();
  const [list, setList] = useState(null);
  const [cycles, setCycles] = useState([]);
  const [canEdit, setCanEdit] = useState(false);
  const [cycleId, setCycleId] = useState('');
  const [open, setOpen] = useState(null);
  const [run, busy] = useAction();
  const ok = has('reviewsView') && person?.id && person.id !== me.id;
  useEffect(() => {
    if (!ok) return;
    call('staffReviews.list', { userId: person.id }).then(setList).catch(() => setList([]));
    call('staffReviews.config.get').then((c) => { setCycles(c.cycles); setCanEdit(c.canEdit || false); }).catch(() => {});
  }, [person?.id, version, ok]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ok || !list) return null;
  const free = cycles.filter((c) => !list.some((r) => r.cycle?.id === c.id));
  const start = async () => {
    const r = await run(() => call('staffReviews.start', { userId: person.id, cycleId: cycleId || free[0]?.id }));
    if (r) { if (inPanel) setOpen(r.id); else location.hash = `#/staff-reviews/${r.id}`; }
  };
  if (open) return (
    <div className="col" style={{ gap: 8 }}>
      <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(null)}><Icon name="left" />{t('staffReviews.allReviews')}</button>
      <ReviewForm id={open} onClose={onClose} />
    </div>
  );
  return (
    <div className={inPanel ? 'col' : 'card card-pad col'} style={{ gap: 8 }}>
      {!inPanel && <div className="row"><b style={{ flex: 1 }}><Icon name="star" size={14} /> {t('staffReviews.title')}</b><span className="badge"><Icon name="lock" size={12} /></span></div>}
      {canEdit && (cycles.length ? (free.length ? (
        <div className="row wrap" style={{ gap: 6 }}>
          <select className="input sm" style={{ flex: '1 1 180px' }} value={cycleId || free[0]?.id || ''} onChange={(e) => setCycleId(e.target.value)} aria-label={t('staffReviews.cycle')}>
            {free.map((c) => <option key={c.id} value={c.id}>{pick(c.label, lang)}</option>)}
          </select>
          <button className="btn sm primary" disabled={busy} onClick={start}><Icon name="plus" />{t('staffReviews.newReview')}</button>
        </div>
      ) : null) : <a className="small" href="#/settings/staff-reviews">{t('staffReviews.addCycleFirst')}</a>)}
      {!list.length && <div className="small muted">{t('staffReviews.noneYet')}</div>}
      {list.map((r) => (
        <div key={r.id} className="list-item sr-li">
          <div className="grow">
            <b className="small">{pick(r.cycle?.label, lang)}</b>
            <div className="tiny muted">{r.status === 'final' ? t('staffReviews.lockedBy', { name: r.reviewer, date: stampDay(r.finalizedAt) }) : t('staffReviews.draftBy', { name: r.reviewer })}{r.ack ? ` · ${t('staffReviews.signed')}` : ''}</div>
          </div>
          <span className="small"><b>{num(r.overall)}</b>/5</span>
          <span className={`badge ${STATUS_BADGE[r.status]}`}>{t(`staffReviews.st_${r.status}`)}</span>
          {inPanel ? <button className="btn sm" onClick={() => setOpen(r.id)}>{t('staffReviews.open')}</button> : <a className="btn sm" href={`#/staff-reviews/${r.id}`}>{t('staffReviews.open')}</a>}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- the employee's own

export function MyReviews() {
  const t = useT();
  const { call, version, lang } = useApp();
  const [list, setList] = useState(null);
  const [notes, setNotes] = useState({});
  const [run, busy] = useAction();
  useEffect(() => { call('staffReviews.mine.get').then(setList).catch(() => setList([])); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!list) return <div className="empty">{t('common.loading')}</div>;
  if (!list.length) return <Empty icon="star" title={t('staffReviews.myNone')}>{t('staffReviews.myNoneHelp')}</Empty>;
  return (
    <div className="col sr-page" style={{ gap: 12, maxWidth: 820 }}>
      {list.map((r) => (
        <div key={r.id} className="card card-pad col sr-mine" style={{ gap: 8 }}>
          <div className="row wrap" style={{ gap: 8 }}>
            <h2 style={{ flex: 1, margin: 0 }}>{pick(r.cycle?.label, lang)}</h2>
            {r.showScores && r.overall != null && <span className="badge ok">{t('staffReviews.overall')}: {num(r.overall)}/5</span>}
          </div>
          <div className="small muted">{t('staffReviews.byOn', { name: r.reviewer, date: stampDay(r.finalizedAt) })}</div>
          {r.sections.map((s) => (
            <div key={s.id} className="col sr-mine-sec" style={{ gap: 4 }}>
              <div className="row" style={{ gap: 8 }}><b className="small" style={{ flex: 1 }}>{pick(s.title, lang)}</b>{r.showScores && <span className="small">{t('staffReviews.sectionAvg', { avg: num(s.avg) })}</span>}</div>
              {r.showScores && s.questions.map((q) => <div key={q.id} className="tiny row" style={{ gap: 6 }}><span style={{ flex: 1 }}>{pick(q.text, lang)}</span><b>{q.score ?? '—'}</b></div>)}
              {s.comment && <div className="small sr-comment">{s.comment}</div>}
            </div>
          ))}
          {r.overallComment && <div className="col" style={{ gap: 4 }}><b className="small">{t('staffReviews.overallComment')}</b><div className="small sr-comment">{r.overallComment}</div></div>}
          {!r.showScores && <div className="tiny muted">{t('staffReviews.scoresPrivate')}</div>}
          {r.ack ? <div className="alert ok"><Icon name="check" size={16} /><span>{t('staffReviews.youSigned', { date: stampDay(r.ack.at) })}{r.ack.comment ? ` · “${r.ack.comment}”` : ''}</span></div> : (
            <div className="col" style={{ gap: 6 }}>
              <Field label={t('staffReviews.yourComment')}><textarea className="input" rows={2} maxLength={2000} value={notes[r.id] || ''} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} /></Field>
              <div className="row"><span className="tiny muted" style={{ flex: 1 }}>{t('staffReviews.signHelp')}</span>
                <button className="btn primary" disabled={busy} onClick={() => run(() => call('staffReviews.acknowledge', { id: r.id, comment: notes[r.id] || '' }), t('staffReviews.signedToast'))}><Icon name="edit" />{t('staffReviews.sign')}</button></div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- ratings: the suggestion from a review

/** The suggested ratings from reviews, for the ratings grid: { userId: { jobCodeId: { value, label, applied } } }. */
export function useReviewSuggestions() {
  const { call, version, has } = useApp();
  const [s, setS] = useState({});
  useEffect(() => { if (has('ratingsView')) call('staffReviews.suggestions.get').then(setS).catch(() => setS({})); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  return s;
}

/** "Suggested from review: 4 (Q4 2026 review) · Use this", next to a rating when it differs. */
export function ReviewSuggestion({ suggested, value, canEdit, onUse, compact = false }) {
  const t = useT();
  const { lang } = useApp();
  if (!suggested || suggested.source && suggested.source !== 'review' || suggested.value == null || suggested.value === value) return null;
  const label = pick(suggested.label, lang);
  if (compact) return (
    <button className="sr-sug-chip" disabled={!canEdit} title={t('staffReviews.suggestedFrom', { value: suggested.value, label })} onClick={() => onUse(suggested.value)}>
      <Icon name="sparkle" size={10} />{suggested.value}
    </button>
  );
  return (
    <div className="small sr-sug">
      <Icon name="star" size={12} /> {t('staffReviews.suggestedFrom', { value: suggested.value, label })}
      {canEdit && <button className="btn sm" style={{ marginLeft: 8 }} onClick={() => onUse(suggested.value)}>{t('staffReviews.useThis')}</button>}
    </div>
  );
}
