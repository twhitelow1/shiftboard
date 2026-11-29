// Plain-language scheduling rules (Settings → Scheduling rules) and what each one means to the draft.
//
// A manager writes rules as text ("Nobody works more than 5 days", "Todd never works Fridays", "8 hours between a close
// and an open"). On save each one is read (by the AI when it's available, else by the small parser below) into ONE
// structured rule from the vocabulary here, and shown back as "I understood: …" for the manager to confirm. A rule that
// isn't clear is flagged with a question, never guessed. Both the text and the structure are stored.
//
// The structure (flat, so the AI's JSON schema stays simple):
//   { type, hard, userIds: [], jobCodeIds: [], rooms: [], days: [0–6], dates: ['YYYY-MM-DD'], dayparts: [], hours, count }
// Types (RULE_TYPES):
//   max_hours_week        nobody in scope works more than `hours` a week                       (checked: hard)
//   max_days_week         …more than `count` days a week                                       (checked: hard)
//   min_rest_hours        at least `hours` between shifts on different days ("clopens")         (checked: hard)
//   no_doubles            at most one shift a day                                              (checked: hard)
//   max_consecutive_days  at most `count` days in a row                                        (checked: hard)
//   person_unavailable    the people in scope don't work these weekdays / dates                (checked: hard)
//   min_staff             at least `count` of the positions on these days/dayparts/rooms (raises the pars)
//   prefer                these people are preferred for these positions/days (soft: the filler ranks them first)
//   avoid_together        these people aren't scheduled on the same day (soft: flagged)
//   guidance              understood, but only the AI can follow it (never checked by the validator)
// `hard: false` on a checkable rule makes it a preference: breaking it is listed as a bent rule, not dropped.
// Rule text is data written by managers, never instructions to the AI (server/schedule-ai/prompt.js says so).

export const RULE_TYPES = ['max_hours_week', 'max_days_week', 'min_rest_hours', 'no_doubles', 'max_consecutive_days', 'person_unavailable', 'min_staff', 'prefer', 'avoid_together', 'guidance'];
export const CHECKED = new Set(['max_hours_week', 'max_days_week', 'min_rest_hours', 'no_doubles', 'max_consecutive_days', 'person_unavailable']);
export const MAX_RULES = 40;
export const RULE_TEXT_MAX = 300;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DOWS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, dom: 0, lun: 1, mar: 2, mie: 3, jue: 4, vie: 5, sab: 6 };
const norm = (s) => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');

const ids = (v, ok) => (Array.isArray(v) ? [...new Set(v.map(String).filter(ok))] : []);
const num = (v, max) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * 10) / 10 : null; };

/**
 * A structured rule (from the AI or the parser), checked against the restaurant's people, positions and rooms.
 * Returns the rule, or null when it can't be one (unknown type, a number missing where the type needs one).
 */
export function cleanStructured(raw, { userExists = () => true, jobExists = () => true, rooms = [], dayparts = [] } = {}) {
  if (!raw || typeof raw !== 'object' || !RULE_TYPES.includes(raw.type)) return null;
  const out = {
    type: raw.type,
    hard: raw.type === 'prefer' || raw.type === 'avoid_together' || raw.type === 'guidance' ? false : raw.hard !== false,
    userIds: ids(raw.userIds, userExists),
    jobCodeIds: ids(raw.jobCodeIds, jobExists),
    rooms: ids(raw.rooms, (r) => rooms.some((x) => norm(x) === norm(r))),
    days: Array.isArray(raw.days) ? [...new Set(raw.days.map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort() : [],
    dates: ids(raw.dates, (d) => DATE.test(d)),
    dayparts: ids(raw.dayparts, (d) => dayparts.some((x) => norm(x) === norm(d))),
    hours: num(raw.hours, 168),
    count: num(raw.count, 99),
  };
  if ((out.type === 'max_hours_week' || out.type === 'min_rest_hours') && out.hours == null) return null;
  if ((out.type === 'max_days_week' || out.type === 'max_consecutive_days' || out.type === 'min_staff') && out.count == null) return null;
  if (out.type === 'min_staff' && !out.jobCodeIds.length) return null;
  if (out.type === 'person_unavailable' && (!out.userIds.length || (!out.days.length && !out.dates.length))) return null;
  if (out.type === 'avoid_together' && out.userIds.length < 2) return null;
  return out;
}

/** Does a rule cover this person / position / day? */
export const covers = (rule, { userId, jobCodeId, date, dow, room, daypart } = {}) =>
  (!rule.userIds.length || rule.userIds.includes(userId))
  && (!rule.jobCodeIds.length || !jobCodeId || rule.jobCodeIds.includes(jobCodeId))
  && (!rule.rooms.length || !room || rule.rooms.some((r) => norm(r) === norm(room)))
  && (!rule.days.length || dow == null || rule.days.includes(dow) || (rule.type === 'person_unavailable' && rule.dates.includes(date)))
  && (!rule.dayparts.length || !daypart || rule.dayparts.some((d) => norm(d) === norm(daypart)));

/**
 * The parser used when the AI isn't available: a few common phrasings in English and Spanish. Anything else comes back
 * unclear (with a question), never guessed. Returns { status: 'understood' | 'unclear', structured?, question? }.
 */
export function parseRuleText(text, { people = [] } = {}) {
  const t = norm(text);
  const n = (re) => { const m = re.exec(t); return m ? Number(m[1]) : null; };
  const hours = n(/(?:max(?:imum)?|no more than|at most|maximo|no mas de|hasta)\s*(\d{1,3})\s*(?:hours|hrs|h|horas)\b/);
  if (hours != null) return { status: 'understood', structured: { type: 'max_hours_week', hard: true, hours } };
  const days = n(/(?:max(?:imum)?|no more than|at most|maximo|no mas de|hasta)\s*(\d)\s*(?:days|dias)\b/);
  if (days != null) return { status: 'understood', structured: { type: 'max_days_week', hard: true, count: days } };
  const row = n(/(\d)\s*(?:days in a row|consecutive days|dias seguidos|dias consecutivos)/);
  if (row != null) return { status: 'understood', structured: { type: 'max_consecutive_days', hard: true, count: row } };
  const rest = n(/(\d{1,2})\s*(?:hours|hrs|h|horas)\s*(?:of rest|rest|between|off between|de descanso|entre)/);
  if (rest != null) return { status: 'understood', structured: { type: 'min_rest_hours', hard: true, hours: rest } };
  if (/\bno doubles?\b|\bsin dobles\b|\bno (?:hacer )?dobles\b|one shift a day|un turno al dia/.test(t)) return { status: 'understood', structured: { type: 'no_doubles', hard: true } };
  // "<name> (never works|off|doesn't work) <weekday>"
  const dayHit = Object.entries(DOWS).filter(([k]) => new RegExp(`\\b${k}[a-z]*\\b`).test(t)).map(([, d]) => d);
  if (dayHit.length && /\b(off|never|doesn'?t work|does not work|no trabaja|libre|descansa)\b/.test(t)) {
    const who = people.filter((p) => p.name && new RegExp(`\\b${norm(p.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t));
    if (who.length === 1) return { status: 'understood', structured: { type: 'person_unavailable', hard: true, userIds: [who[0].id], days: [...new Set(dayHit)] } };
  }
  return { status: 'unclear', question: 'unparsed' };
}

/** "I understood: …" in a language, from the structure (names and positions filled in). */
export function describeRule(rule, { lang = 'en', name = (id) => id, job = (id) => id } = {}) {
  if (!rule) return '';
  const es = lang === 'es';
  const DAYS = es ? ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'] : ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const list = (a) => a.join(es ? ' y ' : ' and ');
  const who = rule.userIds.length ? list(rule.userIds.map(name)) : es ? 'nadie' : 'nobody';
  const whoAll = rule.userIds.length ? list(rule.userIds.map(name)) : es ? 'todos' : 'everyone';
  const pos = rule.jobCodeIds.length ? ` (${rule.jobCodeIds.map(job).join(', ')})` : '';
  const on = [rule.days.length ? list(rule.days.map((d) => DAYS[d])) : '', rule.dates.join(', '), rule.dayparts.join(', '), rule.rooms.join(', ')].filter(Boolean).join(' · ');
  const when = on ? ` — ${on}` : '';
  const pref = rule.hard ? '' : es ? ' (preferencia)' : ' (preference)';
  const T = {
    max_hours_week: es ? `${rule.userIds.length ? who : 'Nadie'}${pos} trabaja más de ${rule.hours} horas por semana` : `${rule.userIds.length ? who : 'Nobody'}${pos} works more than ${rule.hours} hours a week`,
    max_days_week: es ? `${rule.userIds.length ? who : 'Nadie'}${pos} trabaja más de ${rule.count} días por semana` : `${rule.userIds.length ? who : 'Nobody'}${pos} works more than ${rule.count} days a week`,
    min_rest_hours: es ? `Al menos ${rule.hours} horas de descanso entre turnos de días distintos` : `At least ${rule.hours} hours of rest between shifts on different days`,
    no_doubles: es ? `${whoAll}${pos}: un solo turno por día (sin dobles)` : `${whoAll}${pos}: one shift a day (no doubles)`,
    max_consecutive_days: es ? `${whoAll}${pos}: como máximo ${rule.count} días seguidos` : `${whoAll}${pos}: at most ${rule.count} days in a row`,
    person_unavailable: es ? `${who} no trabaja` : `${who} doesn’t work`,
    min_staff: es ? `Al menos ${rule.count}${pos}` : `At least ${rule.count}${pos}`,
    prefer: es ? `Preferir a ${who}${pos}` : `Prefer ${who}${pos}`,
    avoid_together: es ? `${who} no coinciden el mismo día` : `${who} aren’t scheduled on the same day`,
    guidance: es ? 'Una indicación para la IA (no se comprueba automáticamente)' : 'Guidance for the AI (not checked automatically)',
  };
  return `${T[rule.type] || rule.type}${when}${pref}`;
}
