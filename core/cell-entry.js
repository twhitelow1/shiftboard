// Typing a shift into a sheet cell (web/src/pages/SheetEdit.jsx, managers): the cell's text is read with these
// rules, in English and Spanish, and the answer is saved through the usual RPCs (shifts.save, shifts.move,
// schedule.dayOff.set, shifts.delete).
//
//   ""                              clear the cell
//   off · x · day off · libre · día libre · descanso      a day off (schedule.dayOff)
//   4 · 4p · 4pm · 4 pm · 16 · 4:30p · 430p · 16:30       a start time; no end = until close
//   10-5 · 10a-5p · 10-530p · 10 to 5 · 10 a 5 · 10 hasta 5          a start and an end
//   4-cl · 4 cl · 4-close · 4 al cierre · 4 hasta el cierre           until close
//   … RH · … Rabbit Hole            a trailing room code or room name: the shift is in that room
//   … LIB · … BC                    a trailing tag from settings.tags (after or before the room)
//
// Times without am/pm: 1–6 are PM, 7–11 are AM, 12 is noon, 13–23 and 0 are 24-hour. An end without am/pm is the
// first one after the start ("10-5" ends at 5 PM, "4-10" at 10 PM, "6-2" at 2 AM). An end earlier than the start
// crosses midnight (overnight: true). A room code wins over a tag with the same letters; a close word ("CLOSE") is
// always "until close", never a tag.
//
// parseCellEntry(text, { rooms: [{ room, code }], tags: [] }) →
//   { kind: 'clear' } | { kind: 'off' }
//   { kind: 'shift', start: 'HH:MM', end: 'HH:MM' | null, room: string | null, tag: string | null, overnight }
//   { kind: 'error', code: 'time' | 'word' | 'same', word? }

const OFF = new Set(['off', 'x', 'day off', 'dayoff', 'off day', 'libre', 'dia libre', 'descanso', 'dia de descanso']);
const CLOSE = new Set(['cl', 'close', 'closing', 'c', 'cierre', 'cerrar', 'cie']);
const MERIDIEM = new Set(['a', 'p', 'am', 'pm']);

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const squash = (s) => fold(s).replace(/[^a-z0-9]/g, '');
const pad = (n) => String(n).padStart(2, '0');
const hhmm = (min) => `${pad(Math.floor(min / 60) % 24)}:${pad(min % 60)}`;
const isCloseWord = (w) => CLOSE.has(fold(w).replace(/\./g, ''));
const looksTime = (w) => /^\d{1,4}(:\d{2})?([ap]m?)?$/.test(fold(w).replace(/\./g, ''));

/** One time token: { h, m, mer: 'a' | 'p' | null } or null. "4", "4p", "4:30pm", "430p", "1630", "16:30". */
export function readTime(tok) {
  const s = fold(tok).replace(/\./g, '').replace(/\s+/g, '');
  const m = s.match(/^(\d{1,4})(?::(\d{2}))?(am|pm|a|p|h|hrs?)?$/);
  if (!m) return null;
  let h, min;
  if (m[2] != null) { if (m[1].length > 2) return null; h = Number(m[1]); min = Number(m[2]); }
  else if (m[1].length >= 3) { h = Number(m[1].slice(0, -2)); min = Number(m[1].slice(-2)); }
  else { h = Number(m[1]); min = 0; }
  const mer = m[3] && m[3][0] === 'a' ? 'a' : m[3] && m[3][0] === 'p' ? 'p' : null;
  if (min > 59) return null;
  if (mer ? h < 1 || h > 12 : h > 23) return null;
  return { h, m: min, mer };
}

/** Minutes after midnight for a start (or a lone time): the am/pm rules above. */
export function startMinutes(t) {
  if (t.mer) return ((t.h % 12) + (t.mer === 'p' ? 12 : 0)) * 60 + t.m;
  if (t.h === 0 || t.h >= 13) return t.h * 60 + t.m;
  if (t.h === 12) return 12 * 60 + t.m;
  return (t.h <= 6 ? t.h + 12 : t.h) * 60 + t.m;
}

/** Minutes after midnight for an end: explicit am/pm, 24-hour, or the first one after the start. */
export function endMinutes(t, start) {
  if (t.mer || t.h === 0 || t.h >= 13) return startMinutes(t);
  const base = (t.h % 12) * 60 + t.m;
  const ahead = (c) => (c - start + 1440) % 1440 || 1440;
  return [base, base + 720].sort((a, b) => ahead(a) - ahead(b))[0];
}

/** The room a trailing phrase names (by code or by name), else null. */
function matchRoom(phrase, rooms) {
  const q = squash(phrase);
  if (!q) return null;
  return rooms.find((r) => r.code && squash(r.code) === q) || rooms.find((r) => squash(r.room) === q) || null;
}
const matchTag = (phrase, tags) => tags.find((tg) => fold(tg).trim() === fold(phrase).trim()) || null;

/** Read a cell's text. See the rules at the top. */
export function parseCellEntry(text, { rooms = [], tags = [] } = {}) {
  const raw = String(text ?? '').replace(/[–—]/g, '-').trim();
  if (!raw) return { kind: 'clear' };
  if (OFF.has(fold(raw).replace(/\s+/g, ' '))) return { kind: 'off' };

  // Trailing room and tag (either order, multi-word names too), never a time or a close word.
  const toks = raw.split(/\s+/);
  let room = null, tag = null;
  for (let guard = 0; guard < 4 && toks.length > 1; guard++) {
    let hit = false;
    for (let n = Math.min(4, toks.length - 1); n >= 1 && !hit; n--) {
      const tail = toks.slice(-n);
      const phrase = tail.join(' ');
      if (n === 1 && (isCloseWord(phrase) || looksTime(phrase))) continue;
      if (n === 1 && MERIDIEM.has(fold(phrase).replace(/\./g, '')) && /\d$/.test(toks[toks.length - 2])) continue; // "4 p"
      const r = !room && matchRoom(phrase, rooms);
      if (r) { room = r.room; toks.splice(-n); hit = true; continue; }
      const tg = !tag && matchTag(phrase, tags);
      if (tg && !isCloseWord(phrase)) { tag = tg; toks.splice(-n); hit = true; }
    }
    if (!hit) break;
  }

  // The time: one or two parts, split on -, spaces, "to", "a", "hasta (el)", "al".
  let r = fold(toks.join(' '))
    .replace(/(\d)\s*([ap])\.?\s*m\b\.?/g, '$1$2m')
    .replace(/(\d)\s+([ap]m?)(?=\s|-|$)/g, '$1$2')
    .replace(/(\d[ap]?m?)(cl|close|closing|cierre)\b/g, '$1-$2');
  r = r.replace(/\b(to|til|till|until|hasta el|hasta|al|el)\b/g, '-').replace(/\s*-\s*/g, '-').replace(/\s+/g, '-');
  const parts = r.split('-').filter(Boolean);
  if (!parts.length || parts.length > 2) return wordError(parts, rooms, tags);
  const a = readTime(parts[0]);
  if (!a) return wordError(parts, rooms, tags);
  const start = startMinutes(a);
  let end = null;
  if (parts.length === 2 && !isCloseWord(parts[1])) {
    const b = readTime(parts[1]);
    if (!b) return wordError(parts, rooms, tags);
    end = endMinutes(b, start);
    if (end % 1440 === start) return { kind: 'error', code: 'same' };
  }
  return { kind: 'shift', start: hhmm(start), end: end == null ? null : hhmm(end % 1440), room, tag, overnight: end != null && end % 1440 < start };
}

/** What couldn't be read: the first word that's neither a time nor a close word, else the time itself. */
function wordError(parts) {
  const bad = parts.find((p) => !readTime(p) && !isCloseWord(p));
  return bad && !/\d/.test(bad) ? { kind: 'error', code: 'word', word: bad.toUpperCase() } : { kind: 'error', code: 'time' };
}

/** "16:00" → "4p", "15:30" → "3:30p", "10:00" → "10a": how a time is typed. */
export function typedTime(v) {
  const [h, m] = String(v).split(':').map(Number);
  return `${h % 12 || 12}${m ? `:${pad(m)}` : ''}${h >= 12 ? 'p' : 'a'}`;
}

/**
 * The text a cell starts with when it's edited (F2, double-click): "4p", "10a-5p", plus " RH" when the shift is in
 * another room than the row's, plus " BC" for its tag. Typing it back gives the same shift.
 */
export function cellText(shift, { code = '', otherRoom = false } = {}) {
  if (!shift) return '';
  return [shift.end ? `${typedTime(shift.start)}-${typedTime(shift.end)}` : typedTime(shift.start), otherRoom && code ? code : '', shift.tag || ''].filter(Boolean).join(' ');
}

// ---------- note styling (a shift's noteStyle: { color, bold }) ----------

/** The note colors offered (besides the default): red, orange, amber, green, teal, blue, purple, pink. */
export const NOTE_COLORS = ['#d40000', '#ea580c', '#b45309', '#15803d', '#0f766e', '#1d4ed8', '#7c3aed', '#db2777'];

/** A noteStyle as stored: { color?, bold? } with a palette color only, or null when it's the default. */
export function cleanNoteStyle(v) {
  if (!v || typeof v !== 'object') return null;
  const color = NOTE_COLORS.includes(String(v.color || '').toLowerCase()) ? String(v.color).toLowerCase() : '';
  const out = { ...(color ? { color } : {}), ...(v.bold === true ? { bold: true } : {}) };
  return Object.keys(out).length ? out : null;
}
