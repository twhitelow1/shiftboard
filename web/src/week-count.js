// The schedule Sheet's weekly count next to each name (pages/ScheduleSheet.jsx): how many shifts a person has this
// week across every room, and their estimated hours, plus each person's "Show hours" choice kept in localStorage.
// Pure functions (no React, no DOM) so they can be tested.
//
// Each shift counts once, by its id: a shift also drawn on a person's main row ("Other rooms on main row", core/layout.js
// mirrorShifts) or a person on several position rows doesn't add to it. Days off, unavailable days and time off are not
// shifts, so they never count. Hours use the same estimate as labor (core/forecast.js hoursOf: until-close shifts end
// at the estimated close, the unpaid break comes off), rounded to the half hour.

import { hoursOf } from '../../core/forecast.js';

/** 27.74 → 27.5, 27.75 → 28. */
export const roundHalf = (h) => Math.round((Number(h) || 0) * 2) / 2;

/**
 * userId → { shifts, hours, days, maxHours, maxDays, overHours, overDays }.
 * shifts: the week's shifts the viewer can see (managers: drafts and published; staff: published only, or pass
 * publishedOnly). days: the week's dates (others are left out). people: userId → person, for their max hours / days a week.
 */
export function weekTotals({ shifts = [], days = null, settings = {}, people = {}, publishedOnly = false } = {}) {
  const inWeek = days ? new Set(days) : null;
  const seen = new Set();
  const acc = new Map();
  for (const s of shifts) {
    if (!s || !s.userId || !s.date || !s.start) continue; // open shifts have no one to count
    if (inWeek && !inWeek.has(s.date)) continue;
    if (publishedOnly && !s.published) continue;
    const key = s.id ?? `${s.userId}|${s.date}|${s.start}|${s.end || ''}|${s.jobCodeId || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let a = acc.get(s.userId);
    if (!a) acc.set(s.userId, (a = { shifts: 0, rawHours: 0, dates: new Set() }));
    a.shifts += 1;
    a.rawHours += hoursOf(s, settings);
    a.dates.add(s.date);
  }
  const out = new Map();
  for (const [userId, a] of acc) {
    const p = people?.[userId] || {};
    const maxHours = Number(p.maxHours) > 0 ? Number(p.maxHours) : null;
    const maxDays = Number(p.maxDays) > 0 ? Number(p.maxDays) : null;
    out.set(userId, {
      shifts: a.shifts,
      hours: roundHalf(a.rawHours),
      days: a.dates.size,
      maxHours,
      maxDays,
      overHours: maxHours != null && a.rawHours > maxHours + 1e-9,
      overDays: maxDays != null && a.dates.size > maxDays,
    });
  }
  return out;
}

/** Each person's "Show hours" on this device. */
export const showHoursKey = (userId) => `sb_sheet_hours:${userId || 'anon'}`;

export function readShowHours(userId, storage = globalThis.localStorage) {
  try { return storage?.getItem(showHoursKey(userId)) === '1'; } catch { return false; } // private mode, blocked storage
}

export function writeShowHours(userId, on, storage = globalThis.localStorage) {
  try {
    if (on) storage?.setItem(showHoursKey(userId), '1');
    else storage?.removeItem(showHoursKey(userId));
  } catch { /* kept for this page only */ }
}
