// Reports → Scheduled vs. actual (#/reports/hours, or #/reports/hours/<start>/<end>), managers and up: every published
// shift in a range (up to 62 days) against the time clock (ADP, Toast, or both with ADP winning), with late clock-ins,
// early clock-outs, stayed late, no-shows and clock-ins without a shift. One RPC (reports.hoursVariance, core/hours-variance-api.js)
// does the work; the CSV files are built here in the reader's language (core/exports.js). Labor review (Forecast & Labor)
// links here for any date range, and this page links back to it for one week.
import React, { useEffect, useMemo, useState } from 'react';
import { useApp, Icon, money, JobDot, Empty } from '../../ui.jsx';
import { useT, prettyDate, fmtTime, num, stamp } from '../../i18n/index.js';
import { IS_DEMO } from '../../api.js';
import { addDays, daysBetween, weekStart as weekStartOf } from '../../../../core/time.js';
import { toCsv, hoursVarianceShiftCsvRows, hoursVariancePeopleCsvRows, HV_CSV_LABELS } from '../../../../core/exports.js';
import { sourceName } from '../LaborReview.jsx';
import { ClockSetupButton } from '../AdpSettings.jsx';
import '../../labor.css';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KEY = 'sb_hours_variance';
const MAX_DAYS = 62;
const FLAG_TONE = { late_in: 'bad', early_out: 'warn', stayed_late: 'info', early_in: 'info', no_clock_in: 'bad', no_clock_out: 'warn', unscheduled: 'warn' };
const h = (n) => (n == null ? '—' : num(Math.round(n * 10) / 10, { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const hm = (s) => (s ? fmtTime(s.slice(11, 16)) : '');
const read = () => { try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { return null; } };
const write = (v) => { try { sessionStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private window */ } };

/** Save a CSV made in the browser (with a BOM so Excel reads accents). */
function download(name, rows) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([`﻿${toCsv(rows)}`], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

/** The range for a preset; payPeriod comes from the last answer (ADP's pay period), else the last 14 days. */
export function presetRange(preset, { today, weekStartDow = 1, payPeriod = null }) {
  const ws = weekStartOf(today, weekStartDow);
  if (preset === 'thisWeek') return { start: ws, end: addDays(ws, 6) };
  if (preset === 'lastWeek') return { start: addDays(ws, -7), end: addDays(ws, -1) };
  if (preset === 'payPeriod' && payPeriod) return { start: payPeriod.start, end: payPeriod.end };
  if (preset === 'payPeriod' || preset === 'last14') return { start: addDays(today, -14), end: addDays(today, -1) };
  if (preset === 'thisMonth') return { start: `${today.slice(0, 8)}01`, end: today };
  return null;
}

function Diff({ v, money: isMoney }) {
  if (v == null) return <span className="faint">—</span>;
  if (Math.abs(v) < (isMoney ? 1 : 0.05)) return <span className="faint">0</span>;
  return <span className={`lr-diff ${v > 0 ? 'over' : 'under'}`}>{v > 0 ? '+' : '−'}{isMoney ? money(Math.abs(v)) : h(Math.abs(v))}</span>;
}

function FlagChip({ f, t }) {
  return (
    <span className={`hv-flag ${FLAG_TONE[f.code] || ''}`}>
      {t(`reports.hv.flag_${f.code}`)}{f.minutes != null ? ` ${t('reports.hv.min', { n: f.minutes })}` : ''}
    </span>
  );
}

export default function HoursVariance({ parts = [] }) {
  const t = useT();
  const { call, version, today, settings, jobs, employees, isMgr, has } = useApp();
  const initial = () => {
    if (DAY.test(parts[2] || '') && DAY.test(parts[3] || '')) return { preset: 'custom', start: parts[2], end: parts[3] };
    const s = read();
    if (s?.preset && s.preset !== 'custom') return { ...s, ...presetRange(s.preset, { today, weekStartDow: settings.weekStartDow }) };
    if (s?.start && s?.end) return s;
    return { preset: 'lastWeek', ...presetRange('lastWeek', { today, weekStartDow: settings.weekStartDow }) };
  };
  const [range, setRangeState] = useState(initial);
  const setRange = (v) => { setRangeState(v); write(v); };
  const [filter, setFilter] = useState({ roomId: '', jobCodeId: '', userId: '' });
  const [r, setR] = useState(null);
  const [err, setErr] = useState('');
  const [focus, setFocus] = useState(''); // a person's key: their shift rows
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [sort, setSort] = useState({ key: 'actual', dir: -1 });
  const [payPeriod, setPayPeriod] = useState(null);

  const span = daysBetween(range.start, range.end) + 1;
  const tooLong = span > MAX_DAYS;
  useEffect(() => {
    if (tooLong || range.end < range.start) return;
    let live = true;
    setErr('');
    call('reports.hoursVariance', { start: range.start, end: range.end, ...filter })
      .then((x) => { if (!live) return; setR(x); if (x.payPeriod) setPayPeriod(x.payPeriod); }, (e) => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [range.start, range.end, filter.roomId, filter.jobCodeId, filter.userId, version]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (preset) => {
    if (preset === 'custom') { setRange({ ...range, preset }); return; }
    setRange({ preset, ...presetRange(preset, { today, weekStartDow: settings.weekStartDow, payPeriod }) });
  };
  const csvLabel = (k) => (HV_CSV_LABELS[k] !== undefined ? t(`reports.hv.csv.${k}`) : k);
  const jobList = Object.values(jobs).filter((j) => !j.archived).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const people = (employees || []).filter((e) => e.active !== false).sort((a, b) => a.name.localeCompare(b.name));

  const sortVal = {
    name: (p) => p.name.toLowerCase(), sched: (p) => p.sched.hours, actual: (p) => p.actual.hours, diff: (p) => p.diffHours,
    ot: (p) => p.actual.ot, late: (p) => p.counts.lateIn, earlyOut: (p) => p.counts.earlyOut, stayed: (p) => p.counts.stayedLate,
    noShow: (p) => p.counts.noShow, unsched: (p) => p.counts.unscheduled, avgLate: (p) => p.avgLateMinutes ?? -1,
  };
  const peopleRows = useMemo(() => (r ? [...r.people].sort((a, b) => {
    const x = sortVal[sort.key](a), y = sortVal[sort.key](b);
    return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || a.name.localeCompare(b.name);
  }) : []), [r, sort]); // eslint-disable-line react-hooks/exhaustive-deps
  const focused = r?.people.find((p) => p.key === focus);
  const shiftRows = r ? r.rows.filter((x) => (!focus || (x.userId || x.key) === focus) && (!flaggedOnly || x.flags.length)) : [];

  const sortBy = (key) => setSort((s) => (s.key === key ? { key, dir: -s.dir } : { key, dir: key === 'name' ? 1 : -1 }));
  const th = (key, label, cls = 'num') => (
    <th className={cls} aria-sort={sort.key === key ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
      <button type="button" className="hv-sort" onClick={() => sortBy(key)}>{label}{sort.key === key && <Icon name={sort.dir > 0 ? 'up' : 'down'} size={12} />}</button>
    </th>
  );
  const fileBase = r ? `scheduled-vs-actual-${r.start}_${r.end}` : '';
  const laborWeek = () => { try { sessionStorage.setItem('sb_labor_week', weekStartOf(range.start, settings.weekStartDow)); } catch { /* ignore */ } location.hash = '#/forecast/labor'; };
  const presets = [['thisWeek', t('reports.hv.thisWeek')], ['lastWeek', t('reports.hv.lastWeek')], ['payPeriod', payPeriod ? t('reports.hv.payPeriod') : t('reports.hv.last14')], ['thisMonth', t('reports.hv.thisMonth')], ['custom', t('reports.hv.custom')]];
  const tot = r?.totals;
  const source = r?.clock?.source || 'toast';
  const adpWhen = r?.adp?.lastSync?.at || r?.adp?.lastImport?.at;

  return (
    <div className="rp hv">
      <a className="rp-back no-print" href="#/reports"><Icon name="left" size={16} />{t('reports.back')}</a>
      <h2 className="rp-title">{t('reports.hv.title')}</h2>
      <div className="print-title">{t('reports.hv.title')} · {prettyDate(range.start, { dow: false })} – {prettyDate(range.end, { dow: false })}</div>

      <div className="card card-pad section no-print hv-controls">
        <div className="seg hv-presets" role="group" aria-label={t('reports.hv.range')}>
          {presets.map(([k, label]) => <button key={k} type="button" className={range.preset === k ? 'on' : ''} onClick={() => pick(k)}>{label}</button>)}
        </div>
        <div className="hv-row">
          <label className="hv-ctl"><span>{t('reports.hv.from')}</span>
            <input className="input sm" type="date" value={range.start} max={range.end} onChange={(e) => DAY.test(e.target.value) && setRange({ ...range, preset: 'custom', start: e.target.value })} /></label>
          <label className="hv-ctl"><span>{t('reports.hv.to')}</span>
            <input className="input sm" type="date" value={range.end} min={range.start} onChange={(e) => DAY.test(e.target.value) && setRange({ ...range, preset: 'custom', end: e.target.value })} /></label>
          <span className="small muted">{t('reports.hv.days', { count: Math.max(0, span) })}</span>
        </div>
        <div className="hv-row">
          <select className="input sm" aria-label={t('reports.hv.room')} value={filter.roomId} onChange={(e) => setFilter({ ...filter, roomId: e.target.value })}>
            <option value="">{t('reports.hv.allRooms')}</option>
            {[...new Set([...(r?.rooms || []), filter.roomId].filter(Boolean))].map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
          <select className="input sm" aria-label={t('common.position')} value={filter.jobCodeId} onChange={(e) => setFilter({ ...filter, jobCodeId: e.target.value })}>
            <option value="">{t('reports.hv.allPositions')}</option>
            {jobList.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
          </select>
          <select className="input sm" aria-label={t('reports.hv.person')} value={filter.userId} onChange={(e) => { setFocus(''); setFilter({ ...filter, userId: e.target.value }); }}>
            <option value="">{t('reports.hv.everyone')}</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        {isMgr && <GraceSetting r={r} />}
      </div>

      {tooLong && <div className="alert warn section">{t('reports.hv.tooLong', { max: MAX_DAYS })}</div>}
      {err && <div className="alert bad section">{err}</div>}
      {!r && !err && !tooLong && <div className="empty">{t('common.loading')}</div>}
      {r && !tooLong && (
        <>
          <div className="small muted lr-source">
            {IS_DEMO ? t('laborReview.sampleClockInsDemoData') : t(`laborReview.clockInsFrom_${source === 'adp+toast' ? 'both' : source}`)}
            {!IS_DEMO && source !== 'toast' && adpWhen ? ` ${t('laborReview.adpUpdated', { when: stamp(adpWhen) })}` : ''}
            {!IS_DEMO && r.toast?.lastSync ? ` ${t('laborReview.toastSynced', { when: stamp(r.toast.lastSync.at) })}` : ''}
            {' '}{t('reports.hv.graceLine', { grace: r.grace, early: r.earlyGrace })}
            {' '}<button type="button" className="hv-link no-print" onClick={laborWeek}>{t('reports.hv.weekView')}</button>
          </div>
          {!r.anyEntries ? (
            <div className="card section"><Empty icon="clock" title={t('reports.hv.noClockTitle')}>
              <div className="small muted">{t('reports.hv.noClockHelp')}</div>
              {isMgr && (!has || has('adp') || has('toast')) && <div style={{ marginTop: 10 }}><ClockSetupButton /></div>}
            </Empty></div>
          ) : (
            <>
              {r.noClockDays.length > 0 && <div className="help section">{t('reports.hv.noClockDays', { count: r.noClockDays.length })}</div>}
              <div className="kpis hv-kpis">
                <Kpi l={t('reports.hv.scheduled')} v={`${h(tot.sched.hours)} h`} s={r.canSeeCost ? money(tot.sched.cost) : null} />
                <Kpi l={t('reports.hv.actual')} v={`${h(tot.actual.hours)} h`} s={r.canSeeCost ? money(tot.actual.cost) : null} />
                <Kpi l={t('reports.hv.difference')} v={<Diff v={tot.diffHours} />} s={r.canSeeCost ? <Diff v={tot.diffCost} money /> : t('reports.hv.onClockDays')} />
                <Kpi l={t('reports.hv.lateIns')} v={num(tot.counts.lateIn)} s={tot.avgLateMinutes != null ? t('reports.hv.avgLate', { n: h(tot.avgLateMinutes) }) : null} tone={tot.counts.lateIn ? 'bad' : ''} />
                <Kpi l={t('reports.hv.earlyOuts')} v={num(tot.counts.earlyOut)} s={t('reports.hv.stayedLateN', { count: tot.counts.stayedLate })} tone={tot.counts.earlyOut ? 'warn' : ''} />
                <Kpi l={t('reports.hv.noShows')} v={num(tot.counts.noShow)} tone={tot.counts.noShow ? 'bad' : ''} />
                <Kpi l={t('reports.hv.unscheduled')} v={num(tot.counts.unscheduled)} tone={tot.counts.unscheduled ? 'warn' : ''} />
              </div>

              <div className="card section">
                <div className="card-head row wrap">
                  <h2 style={{ flex: 1 }}>{t('laborReview.byPerson')}</h2>
                  <button className="btn sm ghost no-print" onClick={() => download(`${fileBase}-people.csv`, hoursVariancePeopleCsvRows(r, { label: csvLabel, jobName: (id) => jobs[id]?.name }))}><Icon name="download" />{t('reports.hv.csvPeople')}</button>
                  <button className="btn sm ghost no-print" onClick={() => window.print()}><Icon name="print" />{t('reports.hv.print')}</button>
                </div>
                {!peopleRows.length ? <Empty icon="users" title={t('laborReview.nobodyScheduledOrClockedIn')} /> : (
                  <div className="table-wrap">
                    <table className="table lr-table hv-table">
                      <thead><tr>
                        {th('name', t('common.name'), '')}{th('sched', t('reports.hv.schedH'))}{th('actual', t('reports.hv.actualH'))}{th('diff', '+/−')}
                        {th('ot', t('laborReview.otHrs'))}{th('late', t('reports.hv.lateIns'))}{th('avgLate', t('reports.hv.avgLateCol'))}{th('earlyOut', t('reports.hv.earlyOuts'))}
                        {th('stayed', t('reports.hv.stayedLate'))}{th('noShow', t('reports.hv.noShows'))}{th('unsched', t('reports.hv.unscheduled'))}
                      </tr></thead>
                      <tbody>
                        {peopleRows.map((p) => (
                          <tr key={p.key} className={focus === p.key ? 'hv-on' : ''}>
                            <td className="lr-stick">
                              <button type="button" className="hv-person" onClick={() => { setFocus(focus === p.key ? '' : p.key); setTimeout(() => document.getElementById('hv-shifts')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0); }}>
                                <b>{p.name}</b>{!p.matched && <span className="badge warn" style={{ marginLeft: 6 }}>{t('laborReview.notMatched')}</span>}
                              </button>
                              <div className="tiny faint">{[p.jobs.map((id) => jobs[id]?.name).filter(Boolean).join(', '), sourceName(p.source)].filter(Boolean).join(' · ')}</div>
                            </td>
                            <td className="num">{h(p.sched.hours)}{r.canSeeCost && <div className="tiny faint">{money(p.sched.cost)}</div>}</td>
                            <td className="num">{h(p.actual.hours)}{r.canSeeCost && <div className="tiny faint">{money(p.actual.cost)}</div>}</td>
                            <td className="num"><Diff v={p.diffHours} /></td>
                            <td className="num">{p.actual.ot > 0 || p.sched.ot > 0 ? <span title={t('reports.hv.otTitle', { sched: h(p.sched.ot), actual: h(p.actual.ot) })}><b className={p.actual.ot > 0 ? 'lr-diff over' : ''}>{h(p.actual.ot)}</b><span className="tiny faint"> / {h(p.sched.ot)}</span></span> : <span className="faint">—</span>}</td>
                            <Count n={p.counts.lateIn} tone="bad" />
                            <td className="num">{p.avgLateMinutes != null ? t('reports.hv.min', { n: h(p.avgLateMinutes) }) : <span className="faint">—</span>}</td>
                            <Count n={p.counts.earlyOut} tone="warn" />
                            <Count n={p.counts.stayedLate} tone="info" />
                            <Count n={p.counts.noShow} tone="bad" />
                            <Count n={p.counts.unscheduled} tone="warn" />
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {r.positions.length > 1 && (
                <div className="card section">
                  <div className="card-head"><h2>{t('laborReview.byPosition')}</h2></div>
                  <div className="table-wrap">
                    <table className="table lr-table">
                      <thead><tr><th>{t('common.position')}</th><th className="num">{t('reports.hv.schedH')}</th><th className="num">{t('reports.hv.actualH')}</th><th className="num">+/−</th>{r.canSeeCost && <th className="num">{t('laborReview.actual')}</th>}<th className="num">{t('reports.hv.lateIns')}</th><th className="num">{t('reports.hv.noShows')}</th></tr></thead>
                      <tbody>{r.positions.map((p) => (
                        <tr key={p.key}>
                          <td className="lr-stick"><span className="row" style={{ gap: 6 }}>{p.jobCodeId ? <JobDot job={jobs[p.jobCodeId]} /> : null}<b>{p.name || t('laborReview.noPosition')}</b></span></td>
                          <td className="num">{h(p.sched.hours)}</td><td className="num">{h(p.actual.hours)}</td><td className="num"><Diff v={p.diffHours} /></td>
                          {r.canSeeCost && <td className="num">{money(p.actual.cost)}</td>}
                          <Count n={p.counts.lateIn} tone="bad" /><Count n={p.counts.noShow} tone="bad" />
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="card section" id="hv-shifts">
                <div className="card-head row wrap">
                  <h2 style={{ flex: 1 }}>{focused ? t('reports.hv.shiftsOf', { name: focused.name }) : t('reports.hv.shifts')}</h2>
                  {focused && <button className="btn sm ghost no-print" onClick={() => setFocus('')}><Icon name="x" />{t('reports.hv.showEveryone')}</button>}
                  <label className="row small no-print" style={{ gap: 6 }}><input type="checkbox" checked={flaggedOnly} onChange={(e) => setFlaggedOnly(e.target.checked)} />{t('reports.hv.flaggedOnly')}</label>
                  <button className="btn sm ghost no-print" onClick={() => download(`${fileBase}-shifts.csv`, hoursVarianceShiftCsvRows({ ...r, rows: shiftRows }, { label: csvLabel }))}><Icon name="download" />{t('reports.hv.csvShifts')}</button>
                </div>
                {!shiftRows.length ? <Empty icon="check" title={flaggedOnly ? t('reports.hv.nothingFlagged') : t('laborReview.nobodyScheduledOrClockedIn')} /> : (
                  <div className="table-wrap">
                    <table className="table lr-table hv-table">
                      <thead><tr><th>{t('common.day')}</th><th>{t('common.name')}</th><th>{t('reports.hv.scheduledCol')}</th><th>{t('reports.hv.actualCol')}</th><th className="num">{t('reports.hv.schedH')}</th><th className="num">{t('reports.hv.actualH')}</th><th className="num">+/−</th><th>{t('reports.hv.flags')}</th></tr></thead>
                      <tbody>{shiftRows.map((x) => (
                        <tr key={x.id} className={x.status === 'no_clock_data' ? 'hv-nodata' : ''}>
                          <td className="lr-stick"><b>{prettyDate(x.date, { year: false })}</b></td>
                          <td><b>{x.name}</b><div className="tiny faint">{[x.job, x.room].filter(Boolean).join(' · ')}</div></td>
                          <td>{x.start ? <>{fmtTime(x.start)}–{x.estimatedEnd ? <span title={t('reports.hv.untilCloseTitle', { time: fmtTime(x.end) })}>{t('laborReview.cl')} <span className="tiny faint">~{fmtTime(x.end)}</span></span> : fmtTime(x.end)}</> : <span className="faint">{t('reports.hv.noShift')}</span>}</td>
                          <td>{x.status === 'no_clock_data' ? <span className="faint">{t('reports.hv.noClockData')}</span>
                            : x.entries.length ? x.entries.map((e) => <div key={e.id}>{hm(e.inLocal) || '?'}–{e.outLocal && !e.autoClockedOut ? hm(e.outLocal) : '?'}{x.entries.length > 1 && <span className="tiny faint"> ({h(e.hours)} h)</span>}</div>)
                              : <span className="faint">—</span>}
                            {x.source && <div className="tiny faint">{sourceName(x.source)}</div>}</td>
                          <td className="num">{x.kind === 'shift' ? h(x.schedHours) : <span className="faint">—</span>}</td>
                          <td className="num">{x.actualHours == null ? <span className="faint">—</span> : h(x.actualHours)}</td>
                          <td className="num"><Diff v={x.varianceHours} /></td>
                          <td><div className="hv-flags">{x.flags.map((f) => <FlagChip key={f.code} f={f} t={t} />)}{!x.flags.length && x.status === 'ok' && <span className="faint tiny">{t('reports.hv.onTime')}</span>}</div></td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                )}
                <div className="card-pad help" style={{ paddingTop: 8 }}>{t('reports.hv.help', { grace: r.grace, early: r.earlyGrace, otAfter: r.otAfter })}</div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function Kpi({ l, v, s, tone = '' }) {
  return <div className={`card kpi ${tone ? `hv-${tone}` : ''}`}><div className="l">{l}</div><div className="v">{v}</div>{s != null && <div className="s">{s}</div>}</div>;
}
const Count = ({ n, tone }) => <td className="num">{n ? <span className={`hv-count ${tone}`}>{n}</span> : <span className="faint">—</span>}</td>;

/** The grace windows (managers): minutes either side of the shift before a clock-in or out counts as late or early. */
function GraceSetting({ r }) {
  const t = useT();
  const { call, toast, refresh } = useApp();
  const [g, setG] = useState(null);
  const cur = g || (r ? { grace: r.grace, earlyGrace: r.earlyGrace } : null);
  if (!cur) return null;
  const dirty = g && r && (Number(g.grace) !== r.grace || Number(g.earlyGrace) !== r.earlyGrace);
  const save = async () => {
    try {
      await call('reports.hoursVarianceGrace', { grace: Number(g.grace), earlyGrace: Number(g.earlyGrace) });
      setG(null); toast?.(t('reports.hv.graceSaved')); refresh?.();
    } catch (e) { toast?.(e.message, 'bad'); }
  };
  return (
    <div className="hv-row hv-grace">
      <label className="hv-ctl"><span>{t('reports.hv.grace')}</span><input className="input sm" type="number" min="0" max="120" inputMode="numeric" value={cur.grace} onChange={(e) => setG({ ...cur, grace: e.target.value })} /></label>
      <label className="hv-ctl"><span>{t('reports.hv.earlyGrace')}</span><input className="input sm" type="number" min="0" max="120" inputMode="numeric" value={cur.earlyGrace} onChange={(e) => setG({ ...cur, earlyGrace: e.target.value })} /></label>
      {dirty && <button type="button" className="btn sm primary" onClick={save}>{t('common.save')}</button>}
    </div>
  );
}
