// Room short codes (Settings → Rooms & positions): "RH" for Rabbit Hole, "MR" for Moon Rabbit, "REST" for
// Restaurant. Optional per room, stored in settings.roomCodes ({ room: code }, set through layout.save's
// rooms[].code). A room without one gets a suggestion from its initials (two words or more: their first letters;
// one word: its first four letters), made unique among the rooms. Used on the sheet (a shift shown on a person's
// main row from another room: "4PM RH"), by the sheet's typing rules (core/cell-entry.js: "4p RH") and in the PDF.
import { sameArea, cleanArea } from './areas.js';

const MAX = 6;

/** A code as stored: letters and digits, upper case, at most 6 ('' when nothing's left). */
export const cleanCode = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, MAX);

/** The initials suggestion for one room name: "Rabbit Hole" → "RH", "Restaurant" → "REST", "Full Buyout" → "FB". */
export function suggestCode(room) {
  const words = String(room || '').normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!words.length) return '';
  if (words.length === 1) return cleanCode(words[0].slice(0, 4));
  return cleanCode(words.map((w) => w[0]).join(''));
}

/**
 * Every room's code: { room: code }, the saved one (settings.roomCodes) or else a unique suggestion.
 *   rooms     room names in order (the layout's)
 *   settings  for roomCodes
 */
export function roomCodes(rooms = [], settings = {}) {
  const saved = settings?.roomCodes || {};
  const savedOf = (room) => { const k = Object.keys(saved).find((x) => sameArea(x, room)); return k ? cleanCode(saved[k]) : ''; };
  const out = {};
  const taken = new Set();
  for (const r of rooms) { const c = savedOf(r); if (c) { out[r] = c; taken.add(c); } }
  for (const r of rooms) {
    if (out[r] || !cleanArea(r)) continue;
    const base = suggestCode(r) || 'R';
    let c = base, n = 2;
    while (taken.has(c)) c = `${base.slice(0, MAX - String(n).length)}${n++}`;
    out[r] = c;
    taken.add(c);
  }
  return out;
}

/** One room's code ('' for no room). */
export function roomCode(room, rooms = [], settings = {}) {
  if (!cleanArea(room)) return '';
  const all = roomCodes(rooms.some((r) => sameArea(r, room)) ? rooms : [...rooms, room], settings);
  const k = Object.keys(all).find((x) => sameArea(x, room));
  return k ? all[k] : suggestCode(room);
}
