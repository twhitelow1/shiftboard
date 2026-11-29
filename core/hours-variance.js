// Reports → Scheduled vs. actual (#/reports/hours): every published shift in a date range against the time clock.
// Pure function over plain data, so the server, the in-browser demo and the tests share it. The entries come
// already picked by clock-in source (core/clock.js: ADP, Toast, or both with ADP winning); always go through it.
//
// Matching is Labor review's (core/labor.js): a clock-in works a shift when it's the same person, the same day and
// the times overlap with SLACK_MIN of slack (clockNearShift). A clock-in near two shifts (a split shift) goes to the
// one it overlaps most; a shift can have several clock-ins (a break, a split punch). Clock-ins near no shift are
// `unscheduled` rows. Until-close shifts end at forecast.js effectiveShift's estimate.
//
// Flags (grace minutes from settings, defaults below; edges don't count: in exactly 7 minutes late isn't late):
//   late_in      first clock-in  > start + grace          minutes = in − start
//   early_in     first clock-in  < start − earlyGrace     minutes = start − in
//   early_out    last clock-out  < end − grace            minutes = end − out
//   stayed_late  last clock-out  > end + grace            minutes = out − end
//   no_clock_in  a shift on a day with clock data, nobody clocked in for it (a no-show)
//   no_clock_out a clock-in with no clock-out, or one the clock closed itself (out-flags are skipped then)
// A day with no clock data at all (not synced or imported yet) marks its shifts `no_clock_data`: not no-shows,
// and left out of the differences, so a half-synced range isn't flattering.
//
// Overtime is Labor review's weekly rule (weeklyOvertime, settings.overtimeHours, weeks from settings.weekStartDow).
// Pass the shifts and entries of the whole weeks around the range: the days before the range in its first week
// count toward that week's overtime. Only rows inside the range are returned and totalled.
import { addDays, daysBetween, shiftSpan, weekStart as weekStartOf } from './time.js';
import { effectiveShift, hoursOf } from './forecast.js';
import { sourcesLabel } from './clock.js';
import {
  OT_MULTIPLIER, clockNearShift, entryHours, entrySpan, extJob, extKey, extName, rateLookup, stampMin, weeklyOvertime,
} from './labor.js';

export const GRACE_DEFAULT = 7;
export const EARLY_GRACE_DEFAULT = 15;
export const MAX_RANGE_DAYS = 62;
export const FLAGS = ['late_in', 'early_in', 'early_out', 'stayed_late', 'no_clock_in', 'no_clock_out'];

const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;
const clampMin = (v, d) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && v !== '' && v != null ? Math.min(120, Math.max(0, n)) : d;
};

/** The grace windows, from settings with the defaults read here (never stored unless a manager changes them). */
export function graceOf(settings = {}) {
  return { grace: clampMin(settings.hoursVarianceGrace, GRACE_DEFAULT), earlyGrace: clampMin(settings.hoursVarianceEarlyGrace, EARLY_GRACE_DEFAULT) };
}

/** 'HH:MM' of an absolute-minutes value, as a 'YYYY-MM-DDTHH:MM' stamp (the same scale as stampMin). */
const minStamp = (m) => {
  const d = addDays('2000-01-01', Math.floor(m / 1440));
  const t = ((m % 1440) + 1440) % 1440;
  return `${d}T${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

/**
 * @param {object} p
 * @param {string} p.start  YYYY-MM-DD (inclusive)
 * @param {string} p.end    YYYY-MM-DD (inclusive)
 * @param {object[]} p.shifts   shifts of the whole weeks around the range (published ones with a person count)
 * @param {object[]} p.entries  timeEntries of the same weeks, picked by core/clock.js
 * @param {object[]} p.users
 * @param {object[]} p.jobCodes
 * @param {object} p.settings
 * @param {{ room?: string, jobCodeId?: string, userId?: string }} [p.filter]
 */
export function hoursVariance({ start, end, shifts = [], entries = [], users = [], jobCodes = [], settings = {}, filter = {} }) {
  const { grace, earlyGrace } = graceOf(settings);
  const otAfter = Number(settings.overtimeHours) || 40;
  const weekOf = (x) => weekStartOf(x.date, settings.weekStartDow ?? 1);
  const userById = new Map(users.map((u) => [u.id, u]));
  const jobById = new Map(jobCodes.map((j) => [j.id, j]));
  const rateOf = rateLookup(userById, jobById);
  const nameOf = (id) => userById.get(id)?.name || 'Unknown';
  const inRange = (d) => d >= start && d <= end;

  // ----- scheduled (with weekly overtime over the whole weeks)
  const sched = shifts.filter((s) => s.published && s.userId && s.date)
    .map((s) => {
      const eff = effectiveShift(s, settings);
      return { ...s, hours: hoursOf(s, settings), span: shiftSpan(eff), end: eff.end, estimatedEnd: !!eff.estimatedEnd, rate: rateOf(s.userId, s.jobCodeId) };
    })
    .sort((a, b) => a.span[0] - b.span[0] || String(a.id).localeCompare(String(b.id)));
  weeklyOvertime(sched, { otAfter, weekOf, keyOf: (s) => s.userId, hoursOf: (s) => s.hours })
    .forEach((ot, i) => { sched[i].ot = ot; sched[i].cost = sched[i].rate * (sched[i].hours + (OT_MULTIPLIER - 1) * ot); });

  // ----- actual (the clock's overtime when it reports it, else the weekly rule)
  const worked = entries.filter((e) => !e.tipsOnly && e.date)
    .sort((a, b) => (a.date + (a.inLocal || '')).localeCompare(b.date + (b.inLocal || '')) || String(a.id).localeCompare(String(b.id)));
  const workedOt = weeklyOvertime(worked, { otAfter, weekOf, keyOf: (e) => e.userId || extKey(e), hoursOf: entryHours, given: (e) => e.overtimeHours });
  const actual = worked.map((e, i) => {
    const hours = entryHours(e);
    const ot = workedOt[i];
    const wage = e.hourlyWage != null ? Number(e.hourlyWage) : rateOf(e.userId, e.jobCodeId);
    return { ...e, hours, ot, otEstimated: e.overtimeHours == null && ot > 0, wage, cost: wage * (hours - ot + OT_MULTIPLIER * ot), span: entrySpan(e) };
  });
  const clockDays = new Set(actual.map((e) => e.date));

  // ----- match: each clock-in to the nearby shift (same person and day) it overlaps most
  const byShift = new Map(sched.map((s) => [s.id, []]));
  const unscheduled = [];
  const overlap = (s, sp) => (sp ? Math.min(s.span[1], sp[1]) - Math.max(s.span[0], sp[0]) : 0);
  for (const e of actual) {
    const near = e.userId ? sched.filter((s) => s.userId === e.userId && s.date === e.date && clockNearShift(s.span, e.span)) : [];
    if (!near.length) { unscheduled.push(e); continue; }
    near.sort((a, b) => overlap(b, e.span) - overlap(a, e.span) || Math.abs(a.span[0] - (e.span?.[0] ?? a.span[0])) - Math.abs(b.span[0] - (e.span?.[0] ?? b.span[0])));
    byShift.get(near[0].id).push(e);
  }

  const jobName = (id) => (id ? jobById.get(id)?.name || '' : '');
  const entryOut = (e) => ({
    id: e.id, inLocal: e.inLocal || null, outLocal: e.outLocal || null, hours: r2(e.hours), source: e.source === 'adp' ? 'adp' : 'toast',
    autoClockedOut: !!e.autoClockedOut, noClockOut: !!(e.inLocal && !e.outLocal) || !!e.autoClockedOut,
  });

  // ----- one row per shift
  const shiftRows = sched.filter((s) => inRange(s.date)).map((s) => {
    const es = byShift.get(s.id);
    const hasClock = clockDays.has(s.date);
    const row = {
      kind: 'shift', id: s.id, date: s.date, userId: s.userId, name: nameOf(s.userId), matched: true,
      jobCodeId: s.jobCodeId || null, job: jobName(s.jobCodeId), room: s.area || '',
      start: s.start, end: s.end, estimatedEnd: s.estimatedEnd, schedHours: r2(s.hours), schedOt: r2(s.ot), schedCost: r2(s.cost),
      entries: es.map(entryOut), actualIn: null, actualOut: null, actualHours: null, actualOt: null, actualCost: null, varianceHours: null,
      flags: [], status: 'ok', source: sourcesLabel(es),
    };
    if (!hasClock) { row.status = 'no_clock_data'; return row; }
    if (!es.length) {
      row.status = 'no_show';
      row.actualHours = 0; row.actualOt = 0; row.actualCost = 0; row.varianceHours = r2(-s.hours);
      row.flags.push({ code: 'no_clock_in', minutes: null });
      return row;
    }
    row.actualHours = r2(es.reduce((t, e) => t + e.hours, 0));
    row.actualOt = r2(es.reduce((t, e) => t + e.ot, 0));
    row.actualCost = r2(es.reduce((t, e) => t + e.cost, 0));
    row.varianceHours = r2(row.actualHours - s.hours);
    const timed = es.filter((e) => e.span);
    const ins = timed.map((e) => stampMin(e.inLocal));
    if (ins.length) {
      const first = Math.min(...ins);
      row.actualIn = minStamp(first);
      const late = first - s.span[0];
      if (late > grace) row.flags.push({ code: 'late_in', minutes: late });
      else if (-late > earlyGrace) row.flags.push({ code: 'early_in', minutes: -late });
    }
    const open = es.some((e) => (e.inLocal && !e.outLocal) || e.autoClockedOut);
    if (open) row.flags.push({ code: 'no_clock_out', minutes: null });
    const outs = timed.filter((e) => e.outLocal).map((e) => stampMin(e.outLocal));
    if (outs.length) {
      const last = Math.max(...outs);
      row.actualOut = minStamp(last);
      // A clock-out the clock made up (auto clock-out, or none) says nothing about leaving early or staying.
      if (!open) {
        const over = last - s.span[1];
        if (-over > grace) row.flags.push({ code: 'early_out', minutes: -over });
        else if (over > grace) row.flags.push({ code: 'stayed_late', minutes: over });
      }
    }
    return row;
  });

  // ----- clock-ins without a shift
  const unschedRows = unscheduled.filter((e) => inRange(e.date)).map((e) => ({
    kind: 'unscheduled', id: e.id, date: e.date, userId: e.userId || null, name: e.userId ? nameOf(e.userId) : extName(e) || 'Unknown',
    matched: !!e.userId, key: e.userId || extKey(e), jobCodeId: e.jobCodeId || null, job: e.jobCodeId ? jobName(e.jobCodeId) : extJob(e), room: '',
    start: null, end: null, estimatedEnd: false, schedHours: 0, schedOt: 0, schedCost: 0,
    entries: [entryOut(e)], actualIn: e.inLocal || null, actualOut: e.outLocal || null,
    actualHours: r2(e.hours), actualOt: r2(e.ot), actualCost: r2(e.cost), varianceHours: r2(e.hours),
    flags: [{ code: 'unscheduled', minutes: null }, ...((e.inLocal && !e.outLocal) || e.autoClockedOut ? [{ code: 'no_clock_out', minutes: null }] : [])],
    status: 'unscheduled', source: e.source === 'adp' ? 'adp' : 'toast',
  }));

  // ----- filters (after overtime: a person's week counts every position and room)
  const f = filter || {};
  const keep = (r) => (!f.userId || r.userId === f.userId)
    && (!f.jobCodeId || r.jobCodeId === f.jobCodeId)
    && (!f.room || (r.kind === 'shift' && r.room === f.room));
  const rows = [...shiftRows, ...unschedRows].filter(keep)
    .sort((a, b) => (a.date + (a.start || (a.actualIn || '').slice(11))).localeCompare(b.date + (b.start || (b.actualIn || '').slice(11))) || a.name.localeCompare(b.name));

  // ----- totals (for everyone, per person, per position)
  const blank = () => ({
    shifts: 0, schedHours: 0, schedHoursClocked: 0, schedOt: 0, schedCost: 0, schedCostClocked: 0, actualHours: 0, actualOt: 0, actualCost: 0,
    late_in: 0, early_in: 0, early_out: 0, stayed_late: 0, no_clock_in: 0, no_clock_out: 0, unscheduled: 0, lateMinutes: 0, noClockData: 0,
  });
  const add = (t, r) => {
    if (r.kind === 'shift') {
      t.shifts++; t.schedHours += r.schedHours; t.schedOt += r.schedOt; t.schedCost += r.schedCost;
      if (r.status === 'no_clock_data') t.noClockData++;
      else { t.schedHoursClocked += r.schedHours; t.schedCostClocked += r.schedCost; }
    }
    t.actualHours += r.actualHours || 0; t.actualOt += r.actualOt || 0; t.actualCost += r.actualCost || 0;
    for (const fl of r.flags) {
      if (fl.code in t) t[fl.code]++;
      if (fl.code === 'late_in') t.lateMinutes += fl.minutes;
    }
  };
  const finish = (t) => ({
    shifts: t.shifts,
    sched: { hours: r1(t.schedHours), hoursClocked: r1(t.schedHoursClocked), ot: r1(t.schedOt), cost: r2(t.schedCost), costClocked: r2(t.schedCostClocked) },
    actual: { hours: r1(t.actualHours), ot: r1(t.actualOt), cost: r2(t.actualCost) },
    // Actual against what was scheduled on days with clock data.
    diffHours: r1(t.actualHours - t.schedHoursClocked),
    diffCost: r2(t.actualCost - t.schedCostClocked),
    counts: { lateIn: t.late_in, earlyIn: t.early_in, earlyOut: t.early_out, stayedLate: t.stayed_late, noShow: t.no_clock_in, noClockOut: t.no_clock_out, unscheduled: t.unscheduled, noClockData: t.noClockData },
    avgLateMinutes: t.late_in ? r1(t.lateMinutes / t.late_in) : null,
  });
  const total = blank();
  const people = new Map();
  const positions = new Map();
  for (const r of rows) {
    add(total, r);
    const pk = r.userId || r.key;
    if (!people.has(pk)) people.set(pk, { key: pk, userId: r.userId, name: r.name, matched: r.matched, jobs: new Set(), sources: [], t: blank() });
    const p = people.get(pk);
    if (r.jobCodeId) p.jobs.add(r.jobCodeId);
    p.sources.push(...r.entries.map((e) => ({ source: e.source })));
    add(p.t, r);
    const jk = r.jobCodeId || `ext:${r.job || ''}`;
    if (!positions.has(jk)) {
      const j = r.jobCodeId ? jobById.get(r.jobCodeId) : null;
      positions.set(jk, { key: jk, jobCodeId: r.jobCodeId, name: j?.name || r.job || '', color: j?.color || '', order: j?.order ?? 999, t: blank() });
    }
    add(positions.get(jk).t, r);
  }
  const peopleRows = [...people.values()].map(({ t, jobs, sources, ...p }) => ({ ...p, jobs: [...jobs], source: sourcesLabel(sources), ...finish(t) }))
    .sort((a, b) => b.actual.hours - a.actual.hours || b.sched.hours - a.sched.hours || a.name.localeCompare(b.name));
  const positionRows = [...positions.values()].map(({ t, ...p }) => ({ ...p, ...finish(t) }))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

  const days = Math.max(0, daysBetween(start, end) + 1);
  const rangeDays = Array.from({ length: days }, (_, i) => addDays(start, i));
  return {
    start, end, grace, earlyGrace, otAfter,
    rows,
    people: peopleRows,
    positions: positionRows,
    totals: finish(total),
    clockDays: rangeDays.filter((d) => clockDays.has(d)),
    noClockDays: rangeDays.filter((d) => !clockDays.has(d)),
    rooms: [...new Set(shiftRows.map((r) => r.room).filter(Boolean))].sort(),
    source: sourcesLabel(actual.filter((e) => inRange(e.date))),
    otEstimated: actual.some((e) => inRange(e.date) && e.otEstimated),
  };
}

/** Each minute value the flags carry, by code, for one row: { late_in: 12, … }. */
export const flagMinutes = (row) => Object.fromEntries(row.flags.filter((f) => f.minutes != null).map((f) => [f.code, f.minutes]));

/** Strip every pay figure (for someone who can't see labor cost). */
export function withoutCost(rep) {
  const part = (x) => { const { cost: _c, costClocked: _k, ...rest } = x; return rest; };
  const agg = (x) => { const { diffCost: _d, ...rest } = x; return { ...rest, sched: part(x.sched), actual: part(x.actual) }; };
  return {
    ...rep,
    rows: rep.rows.map(({ schedCost: _s, actualCost: _a, ...r }) => r),
    people: rep.people.map(agg),
    positions: rep.positions.map(agg),
    totals: agg(rep.totals),
  };
}
