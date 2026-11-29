// CSV exports that go to payroll: the tip report (Tips → CSV) and hours by person (Labor review → Hours CSV).
// Each person gets two name columns, the legal name and the name they go by (core/names.js). `people` is
// the team as the exporting manager got it (app.bootstrap): a legal name held back from them stays blank.
import { NAME_COLUMNS, nameColumns } from './names.js';
import { fmtHours, fmtPoints } from './tips.js';

const cell = (c) => `"${String(c ?? '').replace(/"/g, '""')}"`;
/** Rows of cells → CSV text (every cell quoted). */
export const toCsv = (rows) => rows.map((r) => r.map(cell).join(',')).join('\n');

/** Tips → CSV: one row per person per pool and period, then the week's total and each person's week. */
export function tipsCsvRows(rep, { people = {}, jobName = (id) => id } = {}) {
  const names = (p) => nameColumns(people[p.userId], p.name);
  const rows = [['Pool', 'Period', ...NAME_COLUMNS, 'Positions', 'Hours', 'Hours from', 'Shifts', 'Points', 'Share %', 'Split', 'Adjustment', 'Adjustment notes', 'Amount']];
  for (const pr of rep.pools) {
    for (const per of pr.periods) {
      for (const p of per.people) {
        rows.push([pr.pool.name, per.label, ...names(p), p.jobs.map((j) => jobName(j.jobCodeId)).join(' + '), fmtHours(p.minutes), p.source + (p.estimated ? ' (estimated)' : ''), p.shifts,
          pr.pool.method === 'equal' ? '' : fmtPoints(p.points), p.sharePct.toFixed(2), (p.split / 100).toFixed(2), (p.adjustment / 100).toFixed(2),
          p.adjustments.map((a) => a.note).join('; '), (p.amount / 100).toFixed(2)]);
      }
    }
  }
  rows.push([]);
  rows.push(['Week total', rep.label, '', '', '', '', '', '', '', '', '', '', '', (rep.total / 100).toFixed(2)]);
  for (const p of rep.people) rows.push(['Week', rep.label, ...names(p), '', fmtHours(p.minutes), '', '', '', '', '', '', '', (p.amount / 100).toFixed(2)]);
  return rows;
}

/** Labor review → Hours CSV: each person's scheduled and worked hours for the week (core/labor.js people rows). */
export function hoursCsvRows(review, { people = {}, jobName = (id) => id } = {}) {
  const rows = [['Week of', ...NAME_COLUMNS, 'Positions', 'Scheduled hours', 'Worked hours', 'Overtime hours', 'Scheduled cost', 'Worked cost', 'Tips', 'Hours from']];
  for (const p of review.people || []) {
    rows.push([review.weekStart, ...nameColumns(p.userId ? people[p.userId] : null, p.name), (p.jobs || []).map(jobName).filter(Boolean).join(' + '),
      p.sched.hours, p.actual.hours, p.actual.ot, p.sched.cost.toFixed(2), p.actual.cost.toFixed(2), p.actual.tips.toFixed(2), p.source || (p.matched ? 'schedule' : '')]);
  }
  return rows;
}

// Reports → Scheduled vs. actual (core/hours-variance.js): one row per shift (and clock-in without a shift), and one
// per person. `label(key)` gives each header and flag in the reader's language (English by default); the pay columns
// are left out when the report came without them (someone who can't see labor cost).
export const HV_CSV_LABELS = {
  date: 'Date', person: 'Person', position: 'Position', room: 'Room', schedStart: 'Scheduled start', schedEnd: 'Scheduled end',
  actualIn: 'Clock in', actualOut: 'Clock out', schedHours: 'Scheduled hours', actualHours: 'Actual hours', variance: 'Difference (hours)',
  flags: 'Flags', status: 'Status', source: 'Hours from', schedCost: 'Scheduled cost', actualCost: 'Actual cost', schedOt: 'Scheduled OT hours',
  actualOt: 'Actual OT hours', shifts: 'Shifts', lateIn: 'Late ins', earlyIn: 'Early ins', earlyOut: 'Early outs', stayedLate: 'Stayed late',
  noShow: 'No-shows', noClockOut: 'No clock-out', unscheduled: 'Without a shift', avgLate: 'Average minutes late', noClockData: 'No clock data',
  untilClose: '(until close, estimated)', total: 'Total',
  flag_late_in: 'Late in', flag_early_in: 'Early in', flag_early_out: 'Early out', flag_stayed_late: 'Stayed late', flag_no_clock_in: 'No clock-in',
  flag_no_clock_out: 'No clock-out', flag_unscheduled: 'Without a shift', status_ok: 'OK', status_no_show: 'No-show', status_no_clock_data: 'No clock data',
  status_unscheduled: 'Without a shift', min: '{n} min',
};
const hvLabel = (k) => HV_CSV_LABELS[k] ?? k;
const hhmm = (s) => (s ? String(s).slice(11, 16) : '');
const flagText = (f, label) => `${label(`flag_${f.code}`)}${f.minutes != null ? ` ${String(label('min')).replace('{n}', f.minutes)}` : ''}`;
const srcText = (s) => (s === 'adp' ? 'ADP' : s === 'toast' ? 'Toast' : s === 'adp+toast' ? 'ADP + Toast' : '');

/** Scheduled vs. actual → shifts CSV. */
export function hoursVarianceShiftCsvRows(rep, { label = hvLabel } = {}) {
  const cost = !!rep.canSeeCost;
  const rows = [['date', 'person', 'position', 'room', 'schedStart', 'schedEnd', 'actualIn', 'actualOut', 'schedHours', 'actualHours', 'variance',
    'actualOt', ...(cost ? ['schedCost', 'actualCost'] : []), 'flags', 'status', 'source'].map(label)];
  for (const r of rep.rows) {
    rows.push([r.date, r.name, r.job || '', r.room || '', r.start || '', r.end ? `${r.end}${r.estimatedEnd ? ` ${label('untilClose')}` : ''}` : '',
      hhmm(r.actualIn), hhmm(r.actualOut), r.kind === 'shift' ? r.schedHours : '', r.actualHours ?? '', r.varianceHours ?? '', r.actualOt ?? '',
      ...(cost ? [r.kind === 'shift' ? Number(r.schedCost).toFixed(2) : '', r.actualCost != null ? Number(r.actualCost).toFixed(2) : ''] : []),
      r.flags.map((f) => flagText(f, label)).join('; '), label(`status_${r.status}`), srcText(r.source)]);
  }
  return rows;
}

/** Scheduled vs. actual → people CSV, with the range's total last. `jobName(id)` names positions. */
export function hoursVariancePeopleCsvRows(rep, { label = hvLabel, jobName = (id) => id } = {}) {
  const cost = !!rep.canSeeCost;
  const head = ['person', 'position', 'shifts', 'schedHours', 'actualHours', 'variance', 'schedOt', 'actualOt', ...(cost ? ['schedCost', 'actualCost'] : []),
    'lateIn', 'avgLate', 'earlyIn', 'earlyOut', 'stayedLate', 'noShow', 'noClockOut', 'unscheduled', 'noClockData', 'source'];
  const line = (name, jobs, p) => [name, jobs, p.shifts, p.sched.hours, p.actual.hours, p.diffHours, p.sched.ot, p.actual.ot,
    ...(cost ? [Number(p.sched.cost).toFixed(2), Number(p.actual.cost).toFixed(2)] : []), p.counts.lateIn, p.avgLateMinutes ?? '', p.counts.earlyIn,
    p.counts.earlyOut, p.counts.stayedLate, p.counts.noShow, p.counts.noClockOut, p.counts.unscheduled, p.counts.noClockData, srcText(p.source)];
  const rows = [head.map(label)];
  for (const p of rep.people) rows.push(line(p.name, (p.jobs || []).map(jobName).filter(Boolean).join(' + '), p));
  rows.push(line(`${label('total')} ${rep.start} – ${rep.end}`, '', rep.totals));
  return rows;
}
