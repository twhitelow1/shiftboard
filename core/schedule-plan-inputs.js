// The week plan's inputs: the pars per room × position × day × daypart a draft has to fill.
//
// Each slot starts from what the restaurant already knows, in this order, the later winning:
//   1. regular programming pars that run that day (core/programming.js dayProgramming + dayCoverage: events already
//      replace the programming they cover), and each event/BEO staffing line as its own slot (so its shifts keep
//      eventId + staffingLineId, like the event's "Make shifts");
//   2. the forecast's suggestion (Settings → labor rules, e.g. one server per 20 covers: forecast.week's recommended
//      headcount per daypart), shown next to the par; it fills a slot only where programming has no par for it;
//   3. "min_staff" scheduling rules (at least N of a position) raise the count;
//   4. the restaurant's saved default pars for that weekday ("Save as default");
//   5. this week's overrides (the manager's edits in Draft with AI).
// A slot: { key, date, dow, room, jobCodeId, daypart, start, end, count, base, forecast, default, override, sources,
//   eventId, staffingLineId }. key = date|room|jobCodeId|daypart (+ |line id for an event line); a default's key is
//   dow|room|jobCodeId|daypart.
import { addDays, dow, range, toMin } from './time.js';
import { sameArea, cleanArea } from './areas.js';
import { dayProgramming, dayCoverage, PROG_COL } from './programming.js';
import { homeRoom } from './layout.js';
import { covers } from './schedule-plan-rules.js';

export const PLAN_COL = 'schedulePlan'; // config, defaults, week:<weekStart>
export const RUN_COL = 'schedulePlanRuns';
export const weekDocId = (ws) => `week:${ws}`;
const sep = '|';

/** The restaurant's dayparts, or one "All day" when there are none. */
export const daypartsOf = (settings) => (Array.isArray(settings.dayparts) && settings.dayparts.length
  ? settings.dayparts.filter((d) => d?.name && d.start).map((d) => ({ name: String(d.name), start: d.start, end: d.end || '' }))
  : [{ name: 'All day', start: '00:00', end: '' }]);

/** The daypart a start time falls in (the last one that started by then; before the first, the first). */
export function daypartOf(time, dayparts) {
  if (!time || !dayparts.length) return dayparts[0]?.name || '';
  const t = toMin(time);
  const sorted = [...dayparts].sort((a, b) => toMin(a.start) - toMin(b.start));
  let hit = sorted[0];
  for (const d of sorted) if (toMin(d.start) <= t) hit = d;
  // After midnight (a 1 AM start) belongs to the last daypart of the night.
  if (t < toMin(sorted[0].start) && t < 360) hit = sorted[sorted.length - 1];
  return hit.name;
}

/** The rooms programming and pars can use: the schedule's rooms, then the event rooms (no buyouts). */
export function roomNamesOf(layout, settings) {
  const out = (layout?.rooms || []).map((r) => r.room).filter(Boolean);
  for (const r of settings.rooms || []) if (!/buy-?out/i.test(r) && !out.some((x) => sameArea(x, r))) out.push(cleanArea(r));
  return out;
}

export const slotKey = (date, room, jobCodeId, daypart, line = '') => [date, room || '', jobCodeId, daypart].join(sep) + (line ? `${sep}${line}` : '');
export const defaultKey = (d, room, jobCodeId, daypart) => [d, room || '', jobCodeId, daypart].join(sep);
export const parseKey = (k) => { const [date, room, jobCodeId, daypart, line] = String(k).split(sep); return { date, room, jobCodeId, daypart, line: line || '' }; };

/**
 * The week's slots. deps: { store, settings, layout, weekStart, forecast (forecast.week's answer or null), rules
 * (structured, confirmed), defaults ({ pars }), week ({ overrides }), today }.
 */
export function buildSlots({ store, settings, layout, weekStart, forecast = null, rules = [], defaults = {}, week = {}, today = '' }) {
  const dps = daypartsOf(settings);
  const jobs = Object.fromEntries(store.list('jobCodes').map((j) => [j.id, j]));
  const items = store.list(PROG_COL);
  const end = addDays(weekStart, 6);
  const events = store.list('events', (e) => e.date >= weekStart && e.date <= end);
  const rooms = roomNamesOf(layout, settings);
  const slots = new Map();
  const add = (k, init, source, count) => {
    let s = slots.get(k);
    if (!s) { s = { key: k, base: 0, forecast: null, default: null, override: null, sources: [], eventId: null, staffingLineId: null, ...init }; slots.set(k, s); }
    s.base += count;
    if (source) s.sources.push({ ...source, count });
    return s;
  };
  // A par's room, as the schedule's sections have it: the room when the layout lists the position there, else where
  // the position is usually worked (a Host counted "in the Restaurant" works at the host stand).
  const listed = (room, jobId) => (layout?.rooms || []).some((r) => sameArea(r.room, room) && (r.positions || []).some((p) => p.jobCodeId === jobId && !p.hidden));
  const roomFor = (room, jobId) => {
    const r = cleanArea(room);
    if (r && (!(layout?.rooms || []).length || listed(r, jobId))) return r;
    return homeRoom(layout, jobs[jobId]) || r || '';
  };
  const dateList = range(weekStart, 7);
  const closedOn = (date) => (settings.closedDays || []).includes(dow(date));

  for (const date of dateList) {
    const day = dayProgramming({ date, items, events, settings, roomNames: rooms, today: today || date });
    const cov = dayCoverage({ day, shifts: [], jobs, settings, layoutRooms: layout?.rooms || null });
    for (const c of cov) {
      for (const l of c.lines) {
        if (!l.need || !jobs[l.jobCodeId] || jobs[l.jobCodeId].archived) continue;
        const room = roomFor(l.room || (c.room && !c.room.includes(' & ') ? c.room : ''), l.jobCodeId);
        const start = l.start || c.start || '';
        const daypart = daypartOf(start, dps);
        if (c.kind === 'event') {
          const line = l.staffingLineId || `evt:${c.id}`;
          add(slotKey(date, room, l.jobCodeId, daypart, line), { date, dow: dow(date), room, jobCodeId: l.jobCodeId, daypart, start, end: c.end || '', eventId: c.id, staffingLineId: l.staffingLineId || null },
            { kind: 'event', id: c.id, name: c.name }, l.need);
        } else {
          const s = add(slotKey(date, room, l.jobCodeId, daypart), { date, dow: dow(date), room, jobCodeId: l.jobCodeId, daypart, start, end: c.end || '' },
            { kind: 'programming', id: c.id, name: c.name }, l.need);
          if (start && (!s.start || start < s.start)) s.start = start;
        }
      }
    }
  }

  // The forecast's suggestion per date × position × daypart (labor rules), next to the programming pars.
  for (const d of forecast?.days || []) {
    if (!dateList.includes(d.date) || closedOn(d.date)) continue;
    for (const dp of d.dayparts || []) {
      const daypart = dps.find((x) => x.name === dp.name)?.name || daypartOf(dp.start, dps);
      for (const r of dp.rows || []) {
        if (r.recommended == null || !jobs[r.jobCodeId] || jobs[r.jobCodeId].archived) continue;
        const mine = [...slots.values()].filter((s) => s.date === d.date && s.jobCodeId === r.jobCodeId && s.daypart === daypart && !s.eventId);
        if (mine.length) {
          const main = mine.sort((a, b) => b.base - a.base)[0];
          main.forecast = r.recommended;
        } else if (r.recommended > 0) {
          const room = roomFor('', r.jobCodeId);
          const s = add(slotKey(d.date, room, r.jobCodeId, daypart), { date: d.date, dow: dow(d.date), room, jobCodeId: r.jobCodeId, daypart, start: dp.start || '', end: dp.end || '' }, null, 0);
          s.forecast = r.recommended;
        }
      }
    }
  }

  // Count: programming/BEO pars, else the forecast; then min_staff rules, saved defaults, this week's overrides.
  for (const s of slots.values()) s.count = s.base > 0 || s.eventId ? s.base : (s.forecast || 0);
  for (const r of rules) {
    if (r.type !== 'min_staff') continue;
    for (const date of dateList) {
      if (closedOn(date)) continue;
      for (const jobCodeId of r.jobCodeIds) {
        for (const dp of dps) {
          if (!covers(r, { date, dow: dow(date), daypart: dp.name, jobCodeId })) continue;
          const room = r.rooms[0] || roomFor('', jobCodeId);
          const mine = [...slots.values()].filter((s) => s.date === date && s.jobCodeId === jobCodeId && s.daypart === dp.name && !s.eventId && (!r.rooms.length || sameArea(s.room, room)));
          const have = mine.reduce((t, s) => t + s.count, 0);
          if (have >= r.count) continue;
          const s = mine[0] || add(slotKey(date, room, jobCodeId, dp.name), { date, dow: dow(date), room, jobCodeId, daypart: dp.name, start: dp.start, end: dp.end || '' }, null, 0);
          s.count += r.count - have;
          s.sources.push({ kind: 'rule', count: r.count - have });
        }
      }
    }
  }
  const defs = defaults?.pars || {};
  for (const [k, v] of Object.entries(defs)) {
    const [d, room, jobCodeId, daypart] = k.split(sep);
    if (!jobs[jobCodeId]) continue;
    for (const date of dateList.filter((x) => dow(x) === Number(d) && !closedOn(x))) {
      const key = slotKey(date, room, jobCodeId, daypart);
      const s = slots.get(key) || add(key, { date, dow: dow(date), room, jobCodeId, daypart, start: v.start || dps.find((x) => x.name === daypart)?.start || '', end: '' }, null, 0);
      s.default = Number(v.count) || 0;
      s.count = s.default;
      if (v.start) s.start = v.start;
    }
  }
  for (const [k, v] of Object.entries(week?.overrides || {})) {
    const p = parseKey(k);
    if (!jobs[p.jobCodeId] || !dateList.includes(p.date)) continue;
    const s = slots.get(k) || add(k, { date: p.date, dow: dow(p.date), room: p.room, jobCodeId: p.jobCodeId, daypart: p.daypart, start: v.start || dps.find((x) => x.name === p.daypart)?.start || '', end: '' }, null, 0);
    s.override = Number(v.count) || 0;
    s.count = s.override;
    if (v.start) s.start = v.start;
  }
  for (const s of slots.values()) {
    if (!s.start) s.start = dps.find((x) => x.name === s.daypart)?.start || settings.hours?.[s.dow]?.open || '16:00';
  }
  const order = (s) => `${s.date}${sep}${(layout?.rooms || []).findIndex((r) => sameArea(r.room, s.room)) + 100}${sep}${s.start}${sep}${jobs[s.jobCodeId]?.name || ''}`;
  return [...slots.values()].sort((a, b) => order(a).localeCompare(order(b)));
}

/** Does a shift fill a slot? Event lines by line; others by date, position, room and daypart. */
export function shiftFillsSlot(shift, slot, { dayparts, jobs }) {
  if (shift.date !== slot.date || shift.jobCodeId !== slot.jobCodeId) return false;
  if (slot.staffingLineId) return shift.staffingLineId === slot.staffingLineId;
  if (slot.eventId) return shift.eventId === slot.eventId;
  if (shift.staffingLineId || shift.eventId) return false;
  const room = cleanArea(shift.area) || cleanArea(jobs[shift.jobCodeId]?.department) || '';
  if (slot.room && room && !sameArea(room, slot.room)) return false;
  return daypartOf(shift.start, dayparts) === slot.daypart;
}
