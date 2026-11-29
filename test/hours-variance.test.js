// Reports → Scheduled vs. actual (core/hours-variance.js, core/hours-variance-api.js): shifts against the time clock for
// a date range. Matching is Labor review's; flags with their grace edges; until-close and overnight shifts; split
// shifts and breaks; clock-ins without a shift; days without clock data; ADP vs. Toast through core/clock.js; per-person
// totals and weekly overtime; who may read it, the plan, and the range limit. Everyone here is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../core/store.js';
import { createService } from '../core/service.js';
import { seedDemo } from '../core/seed.js';
import { hoursVariance, graceOf, withoutCost, GRACE_DEFAULT, EARLY_GRACE_DEFAULT } from '../core/hours-variance.js';
import { payPeriodOf } from '../core/hours-variance-api.js';
import { laborReview } from '../core/labor.js';
import { pickEntries } from '../core/clock.js';
import { hoursVarianceShiftCsvRows, hoursVariancePeopleCsvRows, toCsv } from '../core/exports.js';
import { translateError } from '../core/errors.js';
import { resolveFeatures, featuresForMethod as planFeaturesFor } from '../server/platform/plans.js';
import { featuresForMethod as roleFeaturesFor } from '../core/role-features.js';

const MON = '2026-11-02'; // a Monday
const TUE = '2026-11-03';
const WED = '2026-11-04';
const SETTINGS = { weekStartDow: 1, overtimeHours: 40, openEndHours: 7, hours: { 0: { open: '10:00', close: '22:00' }, 1: { open: '11:00', close: '22:00' }, 2: { open: '11:00', close: '22:00' }, 3: { open: '11:00', close: '22:00' }, 4: { open: '11:00', close: '23:00' }, 5: { open: '11:00', close: '00:00' }, 6: { open: '10:00', close: '00:00' } } };
const USERS = [
  { id: 'u_ada', name: 'Ada Testwell', jobCodes: [{ jobCodeId: 'j_srv', rate: 10 }] },
  { id: 'u_ben', name: 'Ben Sample', jobCodes: [{ jobCodeId: 'j_coc', rate: 20 }] },
  { id: 'u_cy', name: 'Cy Example', jobCodes: [{ jobCodeId: 'j_srv' }] },
];
const JOBS = [{ id: 'j_srv', name: 'Server', defaultRate: 8, order: 1 }, { id: 'j_coc', name: 'Cook', defaultRate: 18, order: 2 }];

let n = 0;
const shift = (userId, date, start, end, extra = {}) => ({ id: `s${++n}`, userId, date, start, end, jobCodeId: userId === 'u_ben' ? 'j_coc' : 'j_srv', area: 'Dining', published: true, breakMin: 0, ...extra });
/** A clock-in from stamp to stamp ('HH:MM', or 'YYYY-MM-DDTHH:MM' for past midnight); hours from the times. */
const entry = (userId, date, inT, outT, extra = {}) => {
  const inLocal = inT.includes('T') ? inT : `${date}T${inT}`;
  const outLocal = outT == null ? null : outT.includes('T') ? outT : `${date}T${outT}`;
  const mins = outLocal ? (Date.parse(`${outLocal}:00Z`) - Date.parse(`${inLocal}:00Z`)) / 60000 : 300;
  return { id: `e${++n}`, source: 'toast', date, userId, jobCodeId: userId === 'u_ben' ? 'j_coc' : 'j_srv', inLocal, outLocal, regularHours: mins / 60, overtimeHours: 0, ...extra };
};
const run = (shifts, entries, o = {}) => hoursVariance({ start: o.start || MON, end: o.end || addDaysLocal(MON, 6), shifts, entries, users: USERS, jobCodes: JOBS, settings: { ...SETTINGS, ...(o.settings || {}) }, filter: o.filter });
function addDaysLocal(d, k) { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + k); return x.toISOString().slice(0, 10); }
const rowFor = (rep, id) => rep.rows.find((r) => r.id === id);
const codes = (row) => row.flags.map((f) => f.code).sort();
const minutes = (row, code) => row.flags.find((f) => f.code === code)?.minutes;

test('grace defaults are read in code (7 and 15 minutes), stored values win, nonsense falls back', () => {
  assert.deepEqual(graceOf({}), { grace: GRACE_DEFAULT, earlyGrace: EARLY_GRACE_DEFAULT });
  assert.equal(GRACE_DEFAULT, 7);
  assert.equal(EARLY_GRACE_DEFAULT, 15);
  assert.deepEqual(graceOf({ hoursVarianceGrace: 0, hoursVarianceEarlyGrace: 30 }), { grace: 0, earlyGrace: 30 });
  assert.deepEqual(graceOf({ hoursVarianceGrace: 'x', hoursVarianceEarlyGrace: null }), { grace: 7, earlyGrace: 15 });
});

test('late in and early out, with the grace edge: exactly 7 minutes is on time, 8 is flagged', () => {
  const onEdge = shift('u_ada', MON, '16:00', '22:00');
  const past = shift('u_ada', TUE, '16:00', '22:00');
  const rep = run([onEdge, past], [entry('u_ada', MON, '16:07', '21:53'), entry('u_ada', TUE, '16:08', '21:52')]);
  const a = rowFor(rep, onEdge.id), b = rowFor(rep, past.id);
  assert.deepEqual(a.flags, [], 'on the edge: no flags');
  assert.equal(a.status, 'ok');
  assert.deepEqual(codes(b), ['early_out', 'late_in']);
  assert.equal(minutes(b, 'late_in'), 8);
  assert.equal(minutes(b, 'early_out'), 8);
  assert.equal(b.actualIn, `${TUE}T16:08`);
  assert.equal(b.schedHours, 6);
  assert.equal(b.varianceHours, Math.round((b.actualHours - 6) * 100) / 100);
});

test('early in uses its own grace (15) and stayed late uses the grace (7)', () => {
  const s1 = shift('u_ada', MON, '16:00', '22:00');
  const s2 = shift('u_ada', TUE, '16:00', '22:00');
  const rep = run([s1, s2], [entry('u_ada', MON, '15:45', '22:07'), entry('u_ada', TUE, '15:44', '22:08')]);
  assert.deepEqual(rowFor(rep, s1.id).flags, [], '15 early and 7 late are inside the grace');
  assert.deepEqual(codes(rowFor(rep, s2.id)), ['early_in', 'stayed_late']);
  assert.equal(minutes(rowFor(rep, s2.id), 'early_in'), 16);
  assert.equal(minutes(rowFor(rep, s2.id), 'stayed_late'), 8);
  // A stricter grace from settings.
  const strict = run([s1], [entry('u_ada', MON, '16:01', '22:00')], { settings: { hoursVarianceGrace: 0 } });
  assert.deepEqual(codes(strict.rows[0]), ['late_in']);
  assert.equal(strict.grace, 0);
});

test('until-close shifts end at the estimated close (forecast.js effectiveShift)', () => {
  const cl = shift('u_ben', MON, '17:00', '', { end: '' }); // Monday closes at 22:00
  const rep = run([cl], [entry('u_ben', MON, '17:00', '21:30')]);
  const r = rep.rows[0];
  assert.equal(r.end, '22:00');
  assert.equal(r.estimatedEnd, true);
  assert.equal(r.schedHours, 5);
  assert.deepEqual(codes(r), ['early_out']);
  assert.equal(minutes(r, 'early_out'), 30);
});

test('overnight shifts past midnight: clock-out on the next day', () => {
  const night = shift('u_ben', MON, '20:00', '02:00');
  const rep = run([night], [entry('u_ben', MON, '20:03', `${TUE}T02:20`)]);
  const r = rep.rows[0];
  assert.equal(r.schedHours, 6);
  assert.equal(r.actualOut, `${TUE}T02:20`);
  assert.deepEqual(codes(r), ['stayed_late']);
  assert.equal(minutes(r, 'stayed_late'), 20);
  assert.equal(rep.unscheduled, undefined);
  assert.equal(rep.totals.counts.unscheduled, 0);
});

test('several clock-ins for one shift (a break), and a split shift gets each clock-in on its own half', () => {
  const long = shift('u_ada', MON, '11:00', '22:00');
  const lunch = shift('u_cy', TUE, '11:00', '15:00');
  const dinner = shift('u_cy', TUE, '17:00', '22:00');
  const rep = run([long, lunch, dinner], [
    entry('u_ada', MON, '11:02', '15:00'), entry('u_ada', MON, '15:30', '22:03'),
    entry('u_cy', TUE, '17:20', '22:00'), entry('u_cy', TUE, '10:58', '15:01'),
  ]);
  const a = rowFor(rep, long.id);
  assert.equal(a.entries.length, 2, 'both halves of a break count for the shift');
  assert.equal(a.actualIn, `${MON}T11:02`);
  assert.equal(a.actualOut, `${MON}T22:03`);
  assert.deepEqual(a.flags, [], 'the break in the middle isn’t an early out');
  assert.equal(a.actualHours, Math.round(((15 * 60 - 11 * 60 - 2) + (22 * 60 + 3 - 15 * 60 - 30)) / 60 * 100) / 100);
  assert.deepEqual(rowFor(rep, lunch.id).flags, []);
  assert.equal(rowFor(rep, lunch.id).entries.length, 1);
  assert.deepEqual(codes(rowFor(rep, dinner.id)), ['late_in']);
  assert.equal(minutes(rowFor(rep, dinner.id), 'late_in'), 20);
  assert.equal(rep.totals.counts.unscheduled, 0);
});

test('no clock-in is a no-show, no clock-out or an auto clock-out is flagged (and says nothing about leaving early)', () => {
  const missed = shift('u_ada', MON, '16:00', '22:00');
  const open = shift('u_ben', MON, '16:00', '22:00');
  const auto = shift('u_cy', MON, '16:00', '22:00');
  const rep = run([missed, open, auto], [
    entry('u_ben', MON, '16:00', null), entry('u_cy', MON, '16:00', `${TUE}T04:00`, { autoClockedOut: true }),
  ]);
  const m = rowFor(rep, missed.id);
  assert.equal(m.status, 'no_show');
  assert.deepEqual(codes(m), ['no_clock_in']);
  assert.equal(m.varianceHours, -6);
  assert.deepEqual(codes(rowFor(rep, open.id)), ['no_clock_out']);
  assert.deepEqual(codes(rowFor(rep, auto.id)), ['no_clock_out'], 'the made-up 4 AM clock-out isn’t “stayed late”');
  assert.equal(rep.totals.counts.noShow, 1);
  assert.equal(rep.totals.counts.noClockOut, 2);
});

test('clock-ins without a shift are unscheduled rows, matched people and people the clock doesn’t know yet', () => {
  const s = shift('u_ada', MON, '11:00', '15:00');
  const rep = run([s], [
    entry('u_ada', MON, '11:00', '15:00'),
    entry('u_ada', MON, '19:00', '23:00'), // far from her lunch shift: no shift
    entry(null, TUE, '17:00', '21:00', { toastEmployeeId: 'te9', toastEmployeeName: 'Dee Newhire', jobCodeId: null, toastJobTitle: 'Busser' }),
  ]);
  const un = rep.rows.filter((r) => r.kind === 'unscheduled');
  assert.equal(un.length, 2);
  assert.deepEqual(un.map((r) => r.name).sort(), ['Ada Testwell', 'Dee Newhire']);
  assert.ok(un.every((r) => codes(r).includes('unscheduled')));
  assert.equal(un.find((r) => !r.matched).job, 'Busser');
  const ada = rep.people.find((p) => p.userId === 'u_ada');
  assert.equal(ada.counts.unscheduled, 1);
  assert.equal(ada.actual.hours, 8);
  assert.equal(ada.sched.hours, 4);
  assert.equal(ada.diffHours, 4);
  assert.ok(rep.people.find((p) => p.name === 'Dee Newhire' && !p.matched));
  // The same matching as Labor review: its "clocked in without a shift" and "never clocked in" agree.
  const lr = laborReview({ weekStart: MON, shifts: [s], entries: [entry('u_ada', MON, '19:00', '23:00')], users: USERS, jobCodes: JOBS, settings: SETTINGS });
  const hv = run([s], [entry('u_ada', MON, '19:00', '23:00')]);
  assert.equal(lr.noShift.length, hv.totals.counts.unscheduled);
  assert.equal(lr.noClockIn.length, hv.totals.counts.noShow);
});

test('days with no clock data say so, aren’t no-shows, and stay out of the difference', () => {
  const synced = shift('u_ada', MON, '16:00', '22:00');
  const notYet = shift('u_ada', WED, '16:00', '22:00');
  const rep = run([synced, notYet], [entry('u_ada', MON, '16:00', '22:00')]);
  const w = rowFor(rep, notYet.id);
  assert.equal(w.status, 'no_clock_data');
  assert.deepEqual(w.flags, []);
  assert.equal(w.actualHours, null);
  assert.equal(rep.totals.counts.noShow, 0);
  assert.equal(rep.totals.counts.noClockData, 1);
  assert.equal(rep.totals.sched.hours, 12);
  assert.equal(rep.totals.sched.hoursClocked, 6);
  assert.equal(rep.totals.diffHours, 0, 'Wednesday isn’t counted as 6 hours short');
  assert.ok(rep.noClockDays.includes(WED));
  assert.ok(rep.clockDays.includes(MON));
});

test('ADP vs. Toast: the entries come through core/clock.js, ADP wins, one shift never counts twice', () => {
  const s = shift('u_ada', MON, '16:00', '22:00');
  const both = [
    entry('u_ada', MON, '16:20', '22:00', { source: 'toast', nonCashTips: 50 }),
    entry('u_ada', MON, '16:00', '22:00', { source: 'adp' }),
  ];
  const adpWins = run([s], pickEntries(both, 'both').entries);
  assert.equal(adpWins.rows.length, 1);
  assert.deepEqual(adpWins.rows[0].flags, [], 'ADP’s on-time punch, not Toast’s late one');
  assert.equal(adpWins.rows[0].source, 'adp');
  assert.equal(adpWins.totals.actual.hours, 6, 'the tips-only Toast entry adds no hours');
  const toastOnly = run([s], pickEntries(both, 'toast').entries);
  assert.deepEqual(codes(toastOnly.rows[0]), ['late_in']);
  assert.equal(toastOnly.source, 'toast');
});

test('per-person totals, averages and weekly overtime (the days before the range count toward its week)', () => {
  // Ben works Mon–Fri 9 hours (scheduled 8): 45 worked, 40 scheduled. The range starts Thursday.
  const days = [0, 1, 2, 3, 4].map((k) => addDaysLocal(MON, k));
  const shifts = days.map((d) => shift('u_ben', d, '10:00', '18:00'));
  const entries = days.map((d, i) => entry('u_ben', d, i === 4 ? '10:20' : '10:10', '19:00', { overtimeHours: null }));
  const rep = run(shifts, entries, { start: days[3], end: days[4] });
  const ben = rep.people.find((p) => p.userId === 'u_ben');
  assert.equal(ben.shifts, 2);
  assert.equal(ben.sched.hours, 16);
  assert.equal(ben.sched.ot, 0, '40 scheduled: no scheduled overtime');
  // Mon–Thu 8h50 each (35.3 h), Friday 8h40: 44 h in the week, the 4 over 40 fall on Friday, inside the range.
  assert.equal(ben.actual.ot, 4, 'the range’s days carry the week’s overtime');
  assert.equal(ben.counts.lateIn, 2);
  assert.equal(ben.avgLateMinutes, 15);
  assert.equal(ben.counts.stayedLate, 2);
  assert.ok(ben.actual.cost > 0 && ben.sched.cost === 16 * 20);
  assert.equal(rep.otAfter, 40);
  assert.equal(rep.otEstimated, true);
  // By position, and the totals add up.
  assert.equal(rep.positions.length, 1);
  assert.equal(rep.positions[0].name, 'Cook');
  assert.equal(rep.totals.actual.hours, ben.actual.hours);
});

test('filters: person, position and room; pay figures can be stripped; CSVs in any language', () => {
  const a = shift('u_ada', MON, '16:00', '22:00', { area: 'Patio' });
  const b = shift('u_ben', MON, '16:00', '22:00');
  const entries = [entry('u_ada', MON, '16:30', '22:00'), entry('u_ben', MON, '16:00', '22:00'), entry('u_cy', MON, '18:00', '22:00')];
  assert.deepEqual(run([a, b], entries, { filter: { userId: 'u_ada' } }).rows.map((r) => r.id), [a.id]);
  assert.deepEqual(run([a, b], entries, { filter: { jobCodeId: 'j_coc' } }).rows.map((r) => r.id), [b.id]);
  const patio = run([a, b], entries, { filter: { room: 'Patio' } });
  assert.deepEqual(patio.rows.map((r) => r.id), [a.id], 'clock-ins without a shift have no room');
  assert.deepEqual(patio.rooms, ['Dining', 'Patio']);
  const rep = { ...run([a, b], entries), canSeeCost: true };
  const bare = { ...withoutCost(rep), canSeeCost: false };
  assert.ok(!JSON.stringify(bare).match(/"(schedCost|actualCost|cost|costClocked|diffCost)"/), 'no pay anywhere');
  const csv = toCsv(hoursVarianceShiftCsvRows(rep));
  assert.match(csv, /"Late in 30 min"/);
  assert.match(csv, /"Scheduled cost"/);
  assert.doesNotMatch(toCsv(hoursVarianceShiftCsvRows(bare)), /cost/i);
  const es = { flag_late_in: 'Entró tarde', min: '{n} min', date: 'Fecha' };
  assert.match(toCsv(hoursVarianceShiftCsvRows(rep, { label: (k) => es[k] || k })), /"Entró tarde 30 min"/);
  const people = hoursVariancePeopleCsvRows(rep, { jobName: (id) => JOBS.find((j) => j.id === id)?.name });
  assert.equal(people.length, rep.people.length + 2, 'header, people, total');
  assert.ok(people.some((r) => r[0] === 'Ada Testwell' && r[1] === 'Server'));
});

test('pay period: ADP’s period around today, weekly, every two weeks and semi-monthly', () => {
  assert.deepEqual(payPeriodOf({ startDate: '2026-10-26', endDate: '2026-11-08' }, '2026-11-20'), { start: '2026-11-09', end: '2026-11-22' });
  assert.deepEqual(payPeriodOf({ startDate: '2026-11-01', endDate: '2026-11-15' }, '2026-11-20'), { start: '2026-11-16', end: '2026-11-30' });
  assert.equal(payPeriodOf(null, '2026-11-20'), null);
});

// ---------- the RPC: who, the plan, the range ----------
function demo(plan) {
  const store = new MemoryStore();
  seedDemo(store, { now: new Date(2026, 8, 27, 12) });
  const svc = createService(store, { now: () => new Date(2026, 8, 27, 12), planFeatures: plan || null });
  const of = (role) => store.list('users', (u) => u.role === role && u.active !== false).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[0];
  return { store, svc, of, call: (u, m, a = {}) => svc.call(store.get('users', u.id), m, a) };
}
const refused = (fn, status, message) => assert.throws(fn, (e) => e.status === status && (!message || e.message === message));

test('reports.hoursVariance: managers and up; supervisors and staff never see anyone’s hours', () => {
  const { call, of } = demo();
  const args = { start: '2026-09-14', end: '2026-09-27' };
  const r = call(of('manager'), 'reports.hoursVariance', args);
  assert.ok(r.rows.length > 50, 'the demo’s sample clock-ins');
  assert.equal(r.canSeeCost, true);
  assert.ok(r.totals.sched.cost > 0);
  assert.ok(r.totals.counts.lateIn > 0 && r.totals.counts.noShow > 0 && r.totals.counts.unscheduled > 0);
  assert.ok(['toast', 'adp', 'both'].includes(r.clock.source));
  assert.equal(r.anyEntries, true);
  assert.ok(call(of('admin'), 'reports.hoursVariance', args).rows.length);
  for (const role of ['supervisor', 'employee']) refused(() => call(of(role), 'reports.hoursVariance', args), 403);
  refused(() => call(of('employee'), 'reports.hoursVarianceGrace', { grace: 3 }), 403);
  // It agrees with Labor review for a week.
  const week = call(of('manager'), 'reports.hoursVariance', { start: '2026-09-21', end: '2026-09-27' });
  const lr = call(of('manager'), 'labor.week', { weekStart: '2026-09-21' });
  assert.equal(week.totals.actual.hours, lr.totals.actual.hours);
  assert.equal(week.totals.counts.noShow, lr.noClockIn.length);
  assert.equal(week.totals.counts.unscheduled, lr.noShift.length);
});

test('reports.hoursVariance: the range (up to 62 days, either order), the filters and the grace setting', () => {
  const { call, of, svc, store } = demo();
  const mgr = of('manager');
  refused(() => call(mgr, 'reports.hoursVariance', { start: '2026-07-01', end: '2026-09-27' }), 400, 'Pick up to 62 days at a time');
  refused(() => call(mgr, 'reports.hoursVariance', { start: 'soon' }), 400, 'Pick a start and end date');
  assert.equal(translateError('Pick up to 62 days at a time', 'es'), 'Elige hasta 62 días a la vez');
  const ok = call(mgr, 'reports.hoursVariance', { start: '2026-09-27', end: '2026-07-28' });
  assert.equal(ok.start, '2026-07-28');
  assert.equal(ok.end, '2026-09-27');
  const someone = ok.people.find((p) => p.userId && p.shifts > 1);
  const mine = call(mgr, 'reports.hoursVariance', { start: '2026-09-14', end: '2026-09-27', userId: someone.userId });
  assert.ok(mine.rows.length && mine.rows.every((r) => r.userId === someone.userId));

  const before = JSON.stringify(svc.settings().hoursVarianceGrace);
  assert.equal(before, undefined, 'not stored until someone changes it');
  assert.deepEqual(call(mgr, 'reports.hoursVarianceGrace', { grace: 10, earlyGrace: 20 }), { grace: 10, earlyGrace: 20 });
  assert.equal(store.get('settings', 'settings').hoursVarianceGrace, 10);
  assert.equal(call(mgr, 'reports.hoursVariance', { start: '2026-09-21', end: '2026-09-27' }).grace, 10);
  refused(() => call(mgr, 'reports.hoursVarianceGrace', { grace: 500 }), 400, 'Grace is a number of minutes from 0 to 120');
  refused(() => call(mgr, 'reports.hoursVarianceGrace', { grace: 'x' }), 400);
});

test('reports.hoursVariance: the plan needs Reports and Forecast & labor; the role needs Reports', () => {
  assert.deepEqual(planFeaturesFor('reports.hoursVariance'), ['reports', 'forecast']);
  assert.deepEqual(planFeaturesFor('reports.hoursVarianceGrace'), ['reports', 'forecast']);
  assert.deepEqual(planFeaturesFor('labor.week'), ['forecast'], 'Labor review’s answer is unchanged');
  assert.deepEqual(roleFeaturesFor('reports.hoursVariance'), ['reports']);
  assert.equal(resolveFeatures('starter').forecast, false, 'so the starter plan doesn’t get it');
});
