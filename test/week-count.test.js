// The schedule Sheet's weekly count next to each name (web/src/week-count.js): shifts across rooms counted once,
// estimated hours (until close, unpaid breaks, half hours), max hours / days, and each person's "Show hours".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weekTotals, roundHalf, showHoursKey, readShowHours, writeShowHours } from '../web/src/week-count.js';
import { hoursOf } from '../core/forecast.js';
import { mirrorShifts } from '../core/layout.js';

const days = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'];
// Monday 2026-11-30 … Sunday 2026-12-06. Closes at 23:00 every day; until-close shifts at most 7h.
const settings = { hours: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, { open: '11:00', close: '23:00' }])), openEndHours: 7 };
let n = 0;
const shift = (o) => ({ id: `s${++n}`, date: days[0], start: '16:00', end: '22:00', jobCodeId: 'j_bar', userId: 'u_a', area: 'Main Room', breakMin: 0, published: true, ...o });
const memory = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };

test('counts each person’s shifts across every room, and their hours', () => {
  const shifts = [
    shift({ date: days[0] }), // 6h
    shift({ date: days[1], area: 'Back Bar' }), // another room
    shift({ date: days[2], start: '10:00', end: '14:00', jobCodeId: 'j_host' }), // another position
    shift({ userId: 'u_b', date: days[3], start: '17:00', end: '21:00' }),
  ];
  const w = weekTotals({ shifts, days, settings });
  assert.deepEqual({ ...w.get('u_a'), }, { shifts: 3, hours: 16, days: 3, maxHours: null, maxDays: null, overHours: false, overDays: false });
  assert.equal(w.get('u_b').shifts, 1);
  assert.equal(w.get('u_b').hours, 4);
  assert.equal(w.get('u_nobody'), undefined);
});

test('a shift mirrored on the main row (Other rooms on main row) or seen from two position rows counts once', () => {
  const user = { id: 'u_a', name: 'Avery Test', jobCodes: [{ jobCodeId: 'j_bar', areas: ['Main Room'] }, { jobCodeId: 'j_bar', areas: ['Back Bar'] }, { jobCodeId: 'j_host' }] };
  const main = shift({ date: days[0] });
  const away = shift({ date: days[1], area: 'Back Bar' });
  const host = shift({ date: days[2], jobCodeId: 'j_host' });
  const job = (id) => ({ id, name: id });
  const sections = [
    { key: 'Main Room|j_bar', room: 'Main Room', job: job('j_bar'), rows: [{ user, shifts: [main] }], open: [] },
    { key: 'Main Room|j_host', room: 'Main Room', job: job('j_host'), rows: [{ user, shifts: [host] }], open: [] },
    { key: 'Back Bar|j_bar', room: 'Back Bar', job: job('j_bar'), rows: [{ user, shifts: [away] }], open: [] },
  ];
  const mirrors = mirrorShifts({ sections, settings: {} });
  assert.ok([...mirrors.values()].some((list) => list.some((x) => x.shift.id === away.id)), 'the Back Bar shift is also drawn on a main row');
  // Everything the sheet draws (own rows and mirrors), as a caller might pass it: still each shift once.
  const drawn = [...sections.flatMap((s) => s.rows.flatMap((r) => r.shifts)), ...[...mirrors.values()].flat().map((x) => x.shift)];
  assert.ok(drawn.length > 3);
  const w = weekTotals({ shifts: drawn, days, settings });
  assert.equal(w.get('u_a').shifts, 3);
  assert.equal(w.get('u_a').hours, 18);
  // The same copy of a shift twice in the list (no id: by its fields) also counts once.
  const noId = { ...main, id: undefined };
  assert.equal(weekTotals({ shifts: [noId, { ...noId }], days, settings }).get('u_a').shifts, 1);
});

test('open shifts, other weeks and (for staff) drafts don’t count; managers see drafts', () => {
  const shifts = [
    shift({ userId: null }),
    shift({ date: '2026-12-07' }), // next week
    shift({ date: days[4], published: false }), // a draft
    shift({ date: days[5] }),
  ];
  assert.equal(weekTotals({ shifts, days, settings }).get('u_a').shifts, 2);
  assert.equal(weekTotals({ shifts, days, settings, publishedOnly: true }).get('u_a').shifts, 1);
  assert.equal(weekTotals({ shifts: [shift({ userId: null })], days, settings }).size, 0);
  assert.equal(weekTotals().size, 0);
});

test('until-close shifts use the labor estimate (core/forecast.js), unpaid breaks come off, totals round to the half hour', () => {
  const close = shift({ date: days[0], start: '18:00', end: null }); // until close: 18:00–23:00, 5h
  assert.equal(hoursOf(close, settings), 5);
  assert.equal(weekTotals({ shifts: [close], days, settings }).get('u_a').hours, 5);
  const long = shift({ date: days[1], start: '11:00', end: null }); // until close would be 12h: capped at 7h
  assert.equal(weekTotals({ shifts: [long], days, settings }).get('u_a').hours, 7);
  const noHours = weekTotals({ shifts: [shift({ start: '18:00', end: null })], days, settings: {} }); // no close set: the 7h default
  assert.equal(noHours.get('u_a').hours, 7);
  const brk = shift({ date: days[2], start: '10:00', end: '18:00', breakMin: 30 }); // 8h − 30 min
  assert.equal(weekTotals({ shifts: [brk], days, settings }).get('u_a').hours, 7.5);
  const odd = shift({ date: days[3], start: '16:00', end: '20:20' }); // 4h20 → 4.5
  const odd2 = shift({ date: days[4], start: '16:00', end: '20:10' }); // 4h10 → 4 alone; together 8.5
  assert.equal(weekTotals({ shifts: [odd2], days, settings }).get('u_a').hours, 4);
  assert.equal(weekTotals({ shifts: [odd, odd2], days, settings }).get('u_a').hours, 8.5);
  const overnight = shift({ date: days[5], start: '20:00', end: '02:00' });
  assert.equal(weekTotals({ shifts: [overnight], days, settings }).get('u_a').hours, 6);
  assert.equal(roundHalf(27.74), 27.5);
  assert.equal(roundHalf(27.75), 28);
  assert.equal(roundHalf('x'), 0);
});

test('over their max hours or days a week', () => {
  const shifts = [0, 1, 2, 3].map((i) => shift({ date: days[i], start: '14:00', end: '22:00' })); // 4 days, 32h
  const two = [...shifts, shift({ date: days[0], start: '10:00', end: '13:00' })]; // a double: still 4 days, 35h
  const people = { u_a: { id: 'u_a', maxHours: 32, maxDays: 4 } };
  const at = weekTotals({ shifts, days, settings, people }).get('u_a');
  assert.equal(at.overHours, false); // at the max is fine
  assert.equal(at.overDays, false);
  const over = weekTotals({ shifts: two, days, settings, people }).get('u_a');
  assert.equal(over.overHours, true);
  assert.equal(over.overDays, false);
  assert.equal(over.days, 4);
  const fewer = weekTotals({ shifts, days, settings, people: { u_a: { maxDays: 3, maxHours: 0 } } }).get('u_a');
  assert.equal(fewer.overDays, true);
  assert.equal(fewer.maxHours, null); // 0 / unset: no max
  assert.equal(fewer.overHours, false);
});

test('“Show hours” is each person’s, on this device, and survives blocked storage', () => {
  const s = memory();
  assert.equal(readShowHours('u_a', s), false);
  writeShowHours('u_a', true, s);
  assert.equal(s.m.get(showHoursKey('u_a')), '1');
  assert.equal(readShowHours('u_a', s), true);
  assert.equal(readShowHours('u_b', s), false);
  writeShowHours('u_a', false, s);
  assert.equal(s.m.has(showHoursKey('u_a')), false);
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  assert.equal(readShowHours('u_a', broken), false);
  assert.doesNotThrow(() => writeShowHours('u_a', true, broken));
  assert.equal(readShowHours('u_a', null), false);
  assert.equal(showHoursKey(), 'sb_sheet_hours:anon');
});
