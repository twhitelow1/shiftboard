// The validator and the repair step: deterministic, run on every draft (the AI's or the rule-based one). The AI never
// writes a shift: whatever it proposes goes through here, and only what passes can be applied (as drafts).
//
// Hard constraints (an assignment that breaks one is dropped, then its slot is refilled by the greedy filler):
//   unknown_person · inactive · not_qualified (doesn't hold the position) · outside_week · bad_time
//   unavailable (availability off that weekday) · standing_off (standing request off) · outside_window (starts before
//   "available from" or runs past "available until") · time_off (approved) · pending_time_off (a pending request:
//   never scheduled until it's decided) · day_off (marked off by a manager) · overlap (with another shift, draft or
//   proposed) · published_conflict (overlaps a published shift: published shifts are never touched) · max_hours (Team's
//   max hours) · max_days (max days) · overtime (Settings → overtime after N hours) · min_rest (between shifts on
//   different days: the setting, default 8 h, or a min_rest_hours rule) · rule (a hard structured scheduling rule).
// Soft (kept, listed as "bent"): other_room (holds the position, not in this room) · rule_soft (a preference broken).
// Over par: a proposal for a slot that's already full is dropped (code over_par).
import { addDays, dow, overlaps, shiftSpan, toMin } from './time.js';
import { effectiveShift, hoursOf } from './forecast.js';
import { availabilityOn } from './availability.js';
import { holdsIn } from './layout.js';
import { sameArea } from './areas.js';
import { dayOffId } from './quick-shift.js';
import { covers, CHECKED } from './schedule-plan-rules.js';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const HARD_CODES = ['unknown_person', 'inactive', 'not_qualified', 'outside_week', 'bad_time', 'unavailable', 'standing_off', 'outside_window', 'time_off',
  'pending_time_off', 'day_off', 'overlap', 'published_conflict', 'max_hours', 'max_days', 'overtime', 'min_rest', 'rule'];

/**
 * A checker for one week. ctx: { store, settings, weekStart, rules (structured, confirmed), minRestHours, existing
 * (shifts that stay: the week ± 7 days, minus drafts being replaced), jobs }.
 * check(a, accepted) → { hard: [{ code, ruleId? }], soft: [...] } for an assignment { userId, date, jobCodeId, room, start, end }.
 */
export function makeChecker({ store, settings, weekStart, rules = [], minRestHours = 8, existing = [], jobs }) {
  const weekEnd = addDays(weekStart, 6);
  const users = new Map(store.list('users').map((u) => [u.id, u]));
  const timeOff = store.list('timeOff', (t) => t.status === 'approved' || t.status === 'pending');
  const daysOff = new Set(store.list('daysOff', (d) => d.date >= weekStart && d.date <= weekEnd).map((d) => d.id));
  const hard = rules.filter((r) => CHECKED.has(r.type));
  const restMin = Math.max(Number(minRestHours) || 0, ...hard.filter((r) => r.type === 'min_rest_hours' && r.hard).map((r) => r.hours || 0)) * 60;
  const otAfter = Number(settings.overtimeHours) || 0;
  const shiftOf = (a) => ({ date: a.date, start: a.start, end: a.end || null, breakMin: 0 });
  const spanOf = (s) => shiftSpan(effectiveShift({ ...s, end: s.end || null }, settings));

  function check(a, accepted = []) {
    const out = { hard: [], soft: [] };
    const bad = (code, extra = {}) => out.hard.push({ code, ...extra });
    const u = users.get(a.userId);
    if (!u) { bad('unknown_person'); return out; }
    if (u.active === false) bad('inactive');
    const job = jobs[a.jobCodeId];
    if (!job || !(u.jobCodes || []).some((e) => e.jobCodeId === a.jobCodeId)) bad('not_qualified');
    else if (a.room && !holdsIn(u, job, a.room) && (u.jobCodes || []).some((e) => e.jobCodeId === a.jobCodeId && (e.areas?.length || job.department))) out.soft.push({ code: 'other_room' });
    if (!(a.date >= weekStart && a.date <= weekEnd)) bad('outside_week');
    if (!TIME.test(a.start || '') || (a.end && !TIME.test(a.end))) { bad('bad_time'); return out; }
    const d = dow(a.date);
    const av = availabilityOn(u, a.date)[d];
    const eff = effectiveShift({ ...shiftOf(a) }, settings);
    if (av && av.available === false) bad(av.standing ? 'standing_off' : 'unavailable');
    else if (av) {
      if (av.from && toMin(a.start) < toMin(av.from)) bad('outside_window');
      else if (av.to && eff.end && toMin(eff.end) > toMin(av.to) && toMin(eff.end) > toMin(eff.start)) bad('outside_window');
    }
    for (const t of timeOff) {
      if (t.userId !== u.id || t.startDate > a.date || t.endDate < a.date) continue;
      bad(t.status === 'approved' ? 'time_off' : 'pending_time_off');
    }
    if (daysOff.has(dayOffId(u.id, a.date))) bad('day_off');

    const mineExisting = existing.filter((s) => s.userId === u.id);
    const mineAccepted = accepted.filter((s) => s.userId === u.id && s !== a);
    const all = [...mineExisting, ...mineAccepted];
    const [as, ae] = spanOf(a);
    for (const o of all) {
      if (Math.abs(new Date(`${o.date}T00:00:00Z`) - new Date(`${a.date}T00:00:00Z`)) > 2 * 86400000) continue;
      const [bs, be] = spanOf(o);
      if (as < be && bs < ae) { bad(o.published ? 'published_conflict' : 'overlap'); continue; }
      if (restMin && o.date !== a.date) {
        const gap = as >= be ? as - be : bs - ae;
        if (gap < restMin) bad('min_rest');
      }
    }
    const inWeek = all.filter((s) => s.date >= weekStart && s.date <= weekEnd);
    const hrs = inWeek.reduce((t, s) => t + hoursOf(s, settings), 0) + hoursOf(shiftOf(a), settings);
    if (u.maxHours && hrs > Number(u.maxHours) + 1e-9) bad('max_hours');
    if (otAfter && hrs > otAfter + 1e-9) bad('overtime');
    const dates = new Set(inWeek.map((s) => s.date));
    if (u.maxDays && !dates.has(a.date) && dates.size + 1 > Number(u.maxDays)) bad('max_days');

    for (const r of hard) {
      if (!covers(r, { userId: u.id, jobCodeId: a.jobCodeId, date: a.date, dow: d, room: a.room })) continue;
      let broken = false;
      if (r.type === 'max_hours_week') broken = hrs > r.hours + 1e-9;
      else if (r.type === 'max_days_week') broken = !dates.has(a.date) && dates.size + 1 > r.count;
      else if (r.type === 'no_doubles') broken = all.some((s) => s.date === a.date);
      else if (r.type === 'person_unavailable') broken = r.days.includes(d) || r.dates.includes(a.date);
      else if (r.type === 'max_consecutive_days') {
        const worked = new Set([...all.map((s) => s.date), a.date]);
        let run = 1;
        for (let i = 1; worked.has(addDays(a.date, -i)); i++) run++;
        for (let i = 1; worked.has(addDays(a.date, i)); i++) run++;
        broken = run > r.count;
      }
      if (!broken) continue;
      if (r.hard) bad('rule', { ruleId: r.id }); else out.soft.push({ code: 'rule_soft', ruleId: r.id });
    }
    for (const r of rules.filter((x) => x.type === 'avoid_together' && x.userIds.includes(u.id))) {
      const others = r.userIds.filter((x) => x !== u.id);
      if ([...existing, ...accepted].some((s) => s !== a && others.includes(s.userId) && s.date === a.date)) out.soft.push({ code: 'rule_soft', ruleId: r.id });
    }
    return out;
  }
  return { check, users };
}

/**
 * Check the proposals, drop what breaks a hard constraint, then fill what's still missing per slot with the greedy filler.
 * proposals: [{ slotKey, userId, start, end, tag, reason }]; slots: buildSlots' answer with `need` (count − filled by
 * shifts that stay). Returns { accepted, dropped, gaps, bent }.
 * accepted: [{ slotKey, userId, date, jobCodeId, room, start, end, tag, reason, by: 'ai' | 'filler', soft: [] }].
 */
export function validateAndRepair({ proposals = [], slots, checker, fill = true, score = () => 0, maxPerSlot = 30 }) {
  const bySlot = new Map(slots.map((s) => [s.key, s]));
  const accepted = [];
  const dropped = [];
  const taken = new Map(); // slot key → accepted count
  const ordered = [...proposals].sort((a, b) => String(bySlot.get(a.slotKey)?.date || '').localeCompare(String(bySlot.get(b.slotKey)?.date || '')) || String(a.start || '').localeCompare(String(b.start || '')));
  for (const p of ordered) {
    const slot = bySlot.get(p.slotKey);
    if (!slot) { dropped.push({ ...p, codes: ['unknown_slot'] }); continue; }
    const a = { slotKey: slot.key, userId: p.userId, date: slot.date, jobCodeId: slot.jobCodeId, room: slot.room, start: p.start || slot.start, end: p.end || slot.end || null,
      tag: String(p.tag || '').slice(0, 20), reason: String(p.reason || '').slice(0, 240), by: p.by || 'ai', eventId: slot.eventId, staffingLineId: slot.staffingLineId };
    if ((taken.get(slot.key) || 0) >= slot.need) { dropped.push({ ...a, codes: ['over_par'] }); continue; }
    const r = checker.check(a, accepted);
    if (r.hard.length) { dropped.push({ ...a, codes: [...new Set(r.hard.map((h) => (h.ruleId ? `rule:${h.ruleId}` : h.code)))] }); continue; }
    accepted.push({ ...a, soft: r.soft });
    taken.set(slot.key, (taken.get(slot.key) || 0) + 1);
  }
  if (fill) {
    for (const slot of slots) {
      let missing = slot.need - (taken.get(slot.key) || 0);
      if (missing <= 0) continue;
      const candidates = [...checker.users.values()].filter((u) => u.active !== false && (u.jobCodes || []).some((e) => e.jobCodeId === slot.jobCodeId))
        .map((u) => ({ u, s: score(u, slot, accepted) })).sort((x, y) => y.s - x.s || String(x.u.name).localeCompare(String(y.u.name)));
      for (const { u } of candidates) {
        if (missing <= 0 || (taken.get(slot.key) || 0) >= maxPerSlot) break;
        const a = { slotKey: slot.key, userId: u.id, date: slot.date, jobCodeId: slot.jobCodeId, room: slot.room, start: slot.start, end: slot.end || null, tag: '', reason: '',
          by: 'filler', eventId: slot.eventId, staffingLineId: slot.staffingLineId };
        const r = checker.check(a, accepted);
        if (r.hard.length || r.soft.some((x) => x.code === 'rule_soft')) continue;
        accepted.push({ ...a, soft: r.soft });
        taken.set(slot.key, (taken.get(slot.key) || 0) + 1);
        missing--;
      }
    }
  }
  const gaps = slots.map((s) => ({ slotKey: s.key, date: s.date, room: s.room, jobCodeId: s.jobCodeId, daypart: s.daypart, start: s.start, need: s.need, missing: s.need - (taken.get(s.key) || 0) }))
    .filter((g) => g.missing > 0);
  const bent = accepted.filter((a) => a.soft.length).map((a) => ({ slotKey: a.slotKey, userId: a.userId, date: a.date, codes: [...new Set(a.soft.map((x) => (x.ruleId ? `rule:${x.ruleId}` : x.code)))] }));
  return { accepted, dropped, gaps, bent };
}

/** Is a room the person's primary room for a position? */
export const primaryIn = (u, jobCodeId, room) => !!room && (u.jobCodes || []).some((e) => e.jobCodeId === jobCodeId && e.primaryRoom && sameArea(e.primaryRoom, room));
export { overlaps };
