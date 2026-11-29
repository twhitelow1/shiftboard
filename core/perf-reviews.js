// Staff performance reviews (Settings → Staff reviews, the Staff reviews page, Team → person, the schedule's person
// panel, My reviews). Not the guest reviews of core/review-reply.js: these are a manager's review of an employee.
//
// A review follows the restaurant's template: sections (default Attendance, Customer raves, Menu knowledge, Uniform &
// appearance, Teamwork), each with questions answered 1–5, an optional weight and an optional comment box. A review
// belongs to a cycle (quarterly, mid-season, end-of-season from core/seasons.js, or a custom date range, each with a
// due date). The form shows each section's average and points, the total and the overall score, next to facts for
// the cycle's dates pulled from the app (attendance from the time clock, kudos and review mentions, training quizzes,
// shift pickups). Draft → Finalize (locked, with who and when). Finalizing writes a `ratingSignals` entry (source
// 'review') and a suggested rating per position on the restaurant's rating scale (core/ratings.js), shown next to
// the rating with "Use this"; ratings change by themselves only when an admin turns on "Auto-apply review scores".
//
// Scoring (scoreReview): section average = mean of its answered questions (1–5); points = average × weight (max
// 5 × weight); total = sum of points; overall = total ÷ the weights of the scored sections (a weighted average, 1–5);
// percent = total ÷ the maximum. Suggested rating = overall moved onto the rating scale (ratings.js remap: 1–5 → min–max,
// rounded), the same for each of the person's positions.
//
// Privacy. Others' reviews: people with the reviewsView role feature (managers and up by default; supervisors only
// when an admin turns it on, and then only employees'), never their own. Writing needs reviewsEdit. Checked here,
// not per RPC (like ratings), so the Roles & features parity test holds. Employees see only their own finalized,
// shared reviews (comments always; scores only when the manager turned on "Share scores"), and never the facts,
// ratings or suggested ratings. The feedback box is never read here (it's anonymous).
//
// Collections:
//   staffReviewConfig  'config': { sections, autoApply, shareDefault, updatedAt, updatedBy } (absent: the defaults)
//   staffReviewCycles  { id, kind: quarterly|midSeason|endSeason|custom, key (preset key or ''), label: { en, es },
//                      start, end, due, createdAt, createdBy, remindedAt }
//   staffReviews       { id, userId, cycleId, start, end, sections (the template when it was started), answers: { qid: 1–5 },
//                      comments: { sectionId: text }, overall: text, status: draft|final, share, shareScores, reviewerId,
//                      createdAt, updatedAt, finalizedAt, finalizedBy, signalId, ack: { at, comment } | null }
import { uid } from './store.js';
import { addDays, daysBetween, todayStr, weekStart as weekStartOf } from './time.js';
import { roleAllows, ROLE_OFF } from './role-features.js';
import { roleOf, canManageUser, offSchedule } from './roles.js';
import { RATING_COL, SIGNAL_COL, scaleOf, remap } from './ratings.js';
import { seasonsBetween } from './seasons.js';
import { hoursVariance } from './hours-variance.js';
import { clockEntries } from './clock.js';
import { MASTERY } from './training.js';

export const CONFIG_COL = 'staffReviewConfig';
export const CYCLE_COL = 'staffReviewCycles';
export const REVIEW_COL = 'staffReviews';
export const CYCLE_KINDS = ['quarterly', 'midSeason', 'endSeason', 'custom'];
export const SECTION_KEYS = ['attendance', 'raves', 'menu', 'uniform', 'teamwork', 'custom'];
export const REVIEW_SCALE = Object.freeze({ min: 1, max: 5 });
export const LIMITS = Object.freeze({ sections: 12, questions: 10, text: 200, comment: 2000, weightMax: 10 });
export const AI_PURPOSE = 'review_suggest';
export const NOT_YOURS = 'You can’t review yourself';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const para = (v, max) => String(v ?? '').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').trim().slice(0, max);
const r2 = (n) => Math.round(n * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');

const q = (id, en, es) => ({ id, text: { en, es } });
/** The template a restaurant starts with. Ids are stable so answers survive edits to the wording. */
export const DEFAULT_SECTIONS = Object.freeze([
  { id: 'attendance', key: 'attendance', title: { en: 'Attendance', es: 'Asistencia' }, weight: 1, comments: true, questions: [
    q('att_ontime', 'Arrives on time for scheduled shifts', 'Llega a tiempo a sus turnos'),
    q('att_full', 'Works the full shift (no early outs without approval)', 'Trabaja el turno completo (no se va antes sin permiso)'),
    q('att_notice', 'Gives notice for absences and follows the call-out policy', 'Avisa sus ausencias y sigue la política para reportarse'),
    q('att_reliable', 'Reliable: no unexcused no-shows', 'Confiable: no falta sin avisar'),
  ] },
  { id: 'raves', key: 'raves', title: { en: 'Customer raves', es: 'Elogios de clientes' }, weight: 1, comments: true, questions: [
    q('rav_mentions', 'Guests single them out for great service', 'Los clientes lo mencionan por su buen servicio'),
    q('rav_memorable', 'Creates memorable guest experiences', 'Crea experiencias memorables para los clientes'),
    q('rav_recovery', 'Handles guest concerns calmly and well', 'Maneja con calma y bien las quejas de los clientes'),
  ] },
  { id: 'menu', key: 'menu', title: { en: 'Menu knowledge', es: 'Conocimiento del menú' }, weight: 1, comments: true, questions: [
    q('men_items', 'Knows the menu, ingredients and allergens', 'Conoce el menú, los ingredientes y los alérgenos'),
    q('men_recs', 'Makes informed recommendations and pairings', 'Hace recomendaciones y maridajes bien informados'),
    q('men_training', 'Keeps up with training and quizzes', 'Está al día con la capacitación y los cuestionarios'),
  ] },
  { id: 'uniform', key: 'uniform', title: { en: 'Uniform & appearance', es: 'Uniforme y presentación' }, weight: 1, comments: true, questions: [
    q('uni_clean', 'Arrives in a clean, complete uniform', 'Llega con el uniforme limpio y completo'),
    q('uni_groom', 'Grooming and appearance meet our standards', 'Su arreglo personal cumple nuestros estándares'),
  ] },
  { id: 'teamwork', key: 'teamwork', title: { en: 'Peer compatibility & teamwork', es: 'Compañerismo y trabajo en equipo' }, weight: 1, comments: true, questions: [
    q('tea_help', 'Helps teammates without being asked', 'Ayuda a sus compañeros sin que se lo pidan'),
    q('tea_comm', 'Communicates respectfully with front and back of house', 'Se comunica con respeto con el salón y la cocina'),
    q('tea_flex', 'Flexible with shift coverage and trades', 'Es flexible para cubrir y cambiar turnos'),
  ] },
]);

// ---------- the template ----------

const both = (v, max) => {
  if (typeof v === 'string') { const s = text(v, max); return { en: s, es: s }; }
  const en = text(v?.en, max), es = text(v?.es, max);
  return { en: en || es, es: es || en };
};
const cleanId = (v, prefix) => { const s = String(v ?? '').trim(); return /^[a-zA-Z0-9_-]{1,40}$/.test(s) ? s : uid(prefix); };

/** A template from the editor, checked: 1–12 sections, each with a title and 1–10 questions, a weight 0–10. */
export function cleanSections(raw, fail) {
  if (!Array.isArray(raw) || !raw.length) fail(400, 'Add at least one section');
  if (raw.length > LIMITS.sections) fail(400, 'Up to 12 sections');
  const ids = new Set();
  const out = raw.map((s) => {
    const title = both(s?.title, 60);
    if (!title.en) fail(400, 'Every section needs a name');
    const qs = Array.isArray(s?.questions) ? s.questions : [];
    if (!qs.length) fail(400, 'Every section needs at least one question');
    if (qs.length > LIMITS.questions) fail(400, 'Up to 10 questions in a section');
    const weight = s?.weight === undefined || s?.weight === null || s?.weight === '' ? 1 : Number(s.weight);
    if (!Number.isFinite(weight) || weight < 0 || weight > LIMITS.weightMax) fail(400, 'A weight is a number from 0 to 10');
    let id = cleanId(s?.id, 'sec');
    if (ids.has(id)) id = uid('sec');
    ids.add(id);
    const questions = qs.map((x) => {
      const t = both(x?.text, LIMITS.text);
      if (!t.en) fail(400, 'Every question needs words');
      let qid = cleanId(x?.id, 'q');
      if (ids.has(qid)) qid = uid('q');
      ids.add(qid);
      return { id: qid, text: t };
    });
    return { id, key: SECTION_KEYS.includes(s?.key) ? s.key : 'custom', title, weight: r2(weight), comments: s?.comments !== false, questions };
  });
  if (!out.some((s) => s.weight > 0)) fail(400, 'At least one section needs a weight above 0');
  return out;
}

export function configOf(store) {
  const c = store.get(CONFIG_COL, 'config');
  return {
    sections: c?.sections?.length ? c.sections : structuredClone(DEFAULT_SECTIONS),
    autoApply: c?.autoApply === true,
    shareDefault: c?.shareDefault !== false,
    updatedAt: c?.updatedAt || null,
  };
}

// ---------- scoring ----------

const validScore = (v) => Number.isInteger(v) && v >= REVIEW_SCALE.min && v <= REVIEW_SCALE.max;

/** Answers from the form, checked: only questions in the review, whole numbers 1–5 (null clears). */
export function cleanAnswers(raw, sections, fail) {
  const qids = new Set(sections.flatMap((s) => s.questions.map((x) => x.id)));
  const out = {};
  for (const [k, v] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
    if (!qids.has(k)) continue;
    if (v === null || v === '' || v === undefined) continue;
    const n = Number(v);
    if (!validScore(n)) fail(400, 'Answer each question from 1 to 5');
    out[k] = n;
  }
  return out;
}

/**
 * Each section's average and points, the total, the overall score (1–5) and the percent.
 * @returns {{ sections: { id, avg, points, max, answered, count, weight }[], points, maxPoints, overall, pct, complete, answered, count }}
 */
export function scoreReview(sections, answers = {}) {
  let points = 0, maxPoints = 0, weights = 0, answered = 0, count = 0;
  const rows = sections.map((s) => {
    const vals = s.questions.map((x) => answers[x.id]).filter(validScore);
    const avg = vals.length ? r2(vals.reduce((t, v) => t + v, 0) / vals.length) : null;
    const w = Number(s.weight) || 0;
    const pts = avg == null ? null : r2(avg * w);
    answered += vals.length; count += s.questions.length;
    if (avg != null) { points += avg * w; maxPoints += REVIEW_SCALE.max * w; weights += w; }
    return { id: s.id, avg, points: pts, max: r2(REVIEW_SCALE.max * w), weight: w, answered: vals.length, count: s.questions.length };
  });
  return {
    sections: rows,
    points: r2(points), maxPoints: r2(maxPoints),
    overall: weights > 0 ? r2(points / weights) : null,
    pct: maxPoints > 0 ? Math.round((points / maxPoints) * 100) : null,
    answered, count, complete: count > 0 && answered === count,
  };
}

/** An overall review score (1–5) on the restaurant's rating scale, rounded to a level: 4 → 4 (1–5), 8 (1–10), 3 (1–3). */
export const suggestedValue = (overall, scale) => (overall == null ? null : remap(overall, REVIEW_SCALE, scale));

// ---------- cycles ----------

const QUARTER_NAMES = { en: (n, y) => `Q${n} ${y} review`, es: (n, y) => `Revisión T${n} ${y}` };
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** The cycles a manager can add with one click for a year: the four quarters, then each season's middle and end. */
export function cyclePresets(year, settings = {}) {
  const out = [];
  for (let n = 1; n <= 4; n++) {
    const sm = (n - 1) * 3 + 1, em = sm + 2;
    const start = `${year}-${pad(sm)}-01`, end = `${year}-${pad(em)}-${pad(lastDay(year, em))}`;
    out.push({ kind: 'quarterly', key: `q${n}-${year}`, start, end, due: addDays(end, 14), label: { en: QUARTER_NAMES.en(n, year), es: QUARTER_NAMES.es(n, year) } });
  }
  const seasons = seasonsBetween(`${year}-01-01`, `${year}-12-31`, settings, 'en').reverse();
  const es = Object.fromEntries(seasonsBetween(`${year}-01-01`, `${year}-12-31`, settings, 'es').map((s) => [s.id, s.label]));
  for (const s of seasons) {
    const mid = addDays(s.start, Math.floor(daysBetween(s.start, s.end) / 2));
    out.push({ kind: 'midSeason', key: `mid-${s.id}`, start: s.start, end: mid, due: addDays(mid, 7), label: { en: `Mid-season · ${s.label}`, es: `Mitad de temporada · ${es[s.id] || s.label}` } });
    out.push({ kind: 'endSeason', key: `end-${s.id}`, start: s.start, end: s.end, due: addDays(s.end, 14), label: { en: `End of season · ${s.label}`, es: `Fin de temporada · ${es[s.id] || s.label}` } });
  }
  return out;
}

export function cleanCycle(raw, fail) {
  const a = raw && typeof raw === 'object' ? raw : {};
  const kind = CYCLE_KINDS.includes(a.kind) ? a.kind : 'custom';
  const start = String(a.start || ''), end = String(a.end || ''), due = String(a.due || '');
  if (!DATE.test(start) || !DATE.test(end)) fail(400, 'Pick a start and end date');
  if (end < start) fail(400, 'The end is before the start');
  if (daysBetween(start, end) > 400) fail(400, 'A cycle is up to 400 days');
  if (!DATE.test(due) || due < start) fail(400, 'Pick a due date on or after the start');
  const label = both(a.label, 60);
  if (!label.en) fail(400, 'Give the cycle a name');
  return { kind, key: text(a.key, 40), label, start, end, due };
}

// ---------- the facts for a period ----------

/**
 * What the app knows about a person between two dates, for the review's sidebar and the AI. Never stored.
 * Attendance comes from the time clock (core/hours-variance.js) when there's clock data; customer raves from Positive
 * impact (confirmed review mentions, requests, kudos); menu knowledge from training quizzes; teamwork from pickups.
 */
export function factsFor(store, settings, userId, start, end, { today }) {
  const to = end > today ? today : end;
  const out = { start, end, to, future: start > today };
  if (out.future) return { ...out, attendance: null, raves: null, menu: null, teamwork: null };
  // Attendance: whole weeks around the range (overtime and matching need them), in chunks the report allows.
  const st = settings;
  const from = weekStartOf(start, st.weekStartDow ?? 1);
  const last = addDays(weekStartOf(to, st.weekStartDow ?? 1), 6);
  const inSpan = (x) => x.date >= from && x.date <= last;
  const clock = clockEntries(store, st, inSpan); // everyone's: a day with anyone's clock-ins has clock data (a no-show, not a gap)
  const rep = hoursVariance({
    start, end: to,
    shifts: store.list('shifts', (s) => inSpan(s) && s.userId === userId),
    entries: clock.entries,
    users: store.list('users').map(({ id, name, jobCodes }) => ({ id, name, jobCodes })),
    jobCodes: store.list('jobCodes'),
    settings: st,
    filter: { userId },
  });
  const p = rep.people.find((x) => x.userId === userId);
  const c = p?.counts || {};
  out.attendance = {
    hasClock: rep.clockDays.length > 0,
    shifts: p?.shifts ?? 0,
    lateIn: c.lateIn ?? 0, avgLateMinutes: p?.avgLateMinutes ?? null, earlyOut: c.earlyOut ?? 0, noShow: c.noShow ?? 0,
    noClockOut: c.noClockOut ?? 0, unscheduled: c.unscheduled ?? 0, noClockData: c.noClockData ?? 0,
    schedHours: p?.sched?.hoursClocked ?? 0, actualHours: p?.actual?.hours ?? 0, diffHours: p?.diffHours ?? 0,
    grace: rep.grace,
  };
  // Customer raves: confirmed mentions in guest reviews, guests asking for them, kudos.
  const inRange = (d) => !!d && d >= start && d <= to;
  const mentions = store.list('impactMentions', (m) => m.userId === userId && m.status === 'confirmed' && inRange(m.date));
  const reviewIds = [...new Set(mentions.filter((m) => m.kind === 'review').map((m) => m.sourceId))];
  const reviews = reviewIds.map((id) => store.get('guestReviews', id)).filter(Boolean);
  const kudos = store.list('kudos', (k) => k.userId === userId && inRange(k.date));
  const snippets = [
    ...kudos.map((k) => ({ kind: 'kudos', date: k.date, source: k.source || '', stars: k.stars ?? null, text: text(k.text, 180) })),
    ...reviews.map((r) => ({ kind: 'review', date: r.diningDate || r.date || '', source: r.source || '', stars: r.rating ?? null, text: text(r.text, 180) })),
  ].filter((x) => x.text).sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 6);
  out.raves = {
    kudos: kudos.length, mentions: reviews.length, fiveStar: reviews.filter((r) => r.rating >= 5).length,
    lowStar: reviews.filter((r) => r.rating && r.rating <= 2).length,
    requests: new Set(mentions.filter((m) => m.kind !== 'review').map((m) => m.sourceId)).size, snippets,
  };
  // Menu knowledge: quizzes taken in the period, and menu items mastered on them.
  // A quiz on a policy (core/quiz-ai.js, topic 'policy') isn't menu knowledge; every other quiz is.
  const tries = store.list('quizAttempts', (t) => t.userId === userId && t.submittedAt && t.topic !== 'policy' && inRange(t.submittedAt.slice(0, 10)));
  const items = new Map();
  for (const t of tries) for (const x of t.questions || []) {
    if (!x.itemId) continue;
    const s = items.get(x.itemId) || { answered: 0, correct: 0 };
    s.answered++; if (x.answerId && x.answerId === x.correctId) s.correct++;
    items.set(x.itemId, s);
  }
  out.menu = {
    attempts: tries.length,
    avgPct: tries.length ? Math.round(tries.reduce((t, a) => t + (a.pct || 0), 0) / tries.length) : null,
    passed: new Set(tries.filter((t) => t.passed).map((t) => t.quizId)).size,
    mastered: [...items.values()].filter((s) => s.answered >= MASTERY.answers && (s.correct / s.answered) * 100 >= MASTERY.pct).length,
  };
  // Teamwork: shifts they picked up for others, gave away, swapped (approved, asked in the period).
  const reqs = store.list('requests', (r) => r.status === 'approved' && inRange(String(r.createdAt || '').slice(0, 10)));
  out.teamwork = {
    pickups: reqs.filter((r) => r.pickupUserId === userId).length,
    drops: reqs.filter((r) => r.type === 'drop' && r.requesterId === userId).length,
    swaps: reqs.filter((r) => r.type === 'swap' && (r.requesterId === userId || r.targetUserId === userId)).length,
  };
  return out;
}

// ---------- AI suggestions (server/staff-review-ai.js calls Claude; these are pure) ----------

/** The prompt for "Suggest scores with AI": the questions and the facts, first name only, nothing else about them. */
export function buildSuggestPrompt({ firstName, cycleLabel, start, end, sections, facts, lang = 'en' }) {
  const system = `You help a restaurant manager draft an employee performance review. You suggest a score from 1 (poor) to 5 (excellent) for each question, with a one-sentence reason based ONLY on the facts given. When the facts say nothing about a question (uniform, attitude), suggest 3 and say there is no data, so the manager decides. Never invent events. The manager confirms every score; nothing you say is saved by itself.
Return ONLY JSON, no prose: {"answers":{"<question id>":{"score":1-5,"reason":"..."}}}. Write the reasons in ${lang === 'es' ? 'Spanish' : 'English'}.`;
  const qs = sections.map((s) => `## ${s.title[lang] || s.title.en} (${s.key})\n${s.questions.map((x) => `- ${x.id}: ${x.text[lang] || x.text.en}`).join('\n')}`).join('\n');
  const user = `Employee: ${firstName}. Review: ${cycleLabel} (${start} to ${end}).\n\nQuestions:\n${qs}\n\nFacts from the app for those dates (JSON):\n${JSON.stringify({
    attendance: facts.attendance, raves: facts.raves && { ...facts.raves, snippets: (facts.raves.snippets || []).map((x) => ({ kind: x.kind, stars: x.stars, text: x.text })) },
    menu: facts.menu, teamwork: facts.teamwork,
  })}`;
  return { system, messages: [{ role: 'user', content: user }] };
}

/** The AI's reply as { qid: { score, reason } }: only the review's questions, scores 1–5, short reasons. */
export function parseSuggestions(reply, sections) {
  const s = String(reply || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let data = null;
  try { data = JSON.parse(s); } catch {
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a >= 0 && b > a) { try { data = JSON.parse(s.slice(a, b + 1)); } catch { data = null; } }
  }
  const src = data?.answers && typeof data.answers === 'object' ? data.answers : {};
  const out = {};
  for (const sec of sections) for (const x of sec.questions) {
    const v = src[x.id];
    const n = Math.round(Number(v?.score ?? v));
    if (validScore(n)) out[x.id] = { score: n, reason: text(v?.reason, 240) };
  }
  return out;
}

// ---------- the RPCs ----------

/**
 * staffReviews.* (new RPCs only). d: { store, settings, fail, needAuth, now, notify, qualified }.
 */
export function staffReviewsApi({ store, settings, fail, needAuth, now, notify, qualified }) {
  const rank = (u) => ({ super_admin: 5, admin: 4, manager: 3, supervisor: 2, employee: 1 })[roleOf(u)] || 1;
  const allows = (a) => roleAllows(a, settings());
  const canView = (a) => !!a && rank(a) >= 2 && allows(a).reviewsView === true;
  const canEdit = (a) => canView(a) && allows(a).reviewsEdit === true;
  const canRatings = (a) => !!a && rank(a) >= 2 && allows(a).ratingsView === true;
  const needView = (a) => { needAuth(a); if (!canView(a)) fail(403, ROLE_OFF); };
  const needEdit = (a) => { needAuth(a); if (!canEdit(a)) fail(403, ROLE_OFF); };
  /** Whose reviews this viewer sees: never their own; people they manage (a supervisor: employees only). */
  const seesPerson = (a, u) => !!u && u.id !== a.id && (canManageUser(a, u) || (rank(a) === 2 && roleOf(u) === 'employee'));
  const today = () => todayStr(now());
  const stamp = () => now().toISOString();
  const nameOf = (id) => store.get('users', id)?.name || '';
  const cycles = () => store.list(CYCLE_COL).sort((a, b) => b.start.localeCompare(a.start) || b.end.localeCompare(a.end));
  const getCycle = (id) => { const c = store.get(CYCLE_COL, String(id || '')); if (!c) fail(404, 'Cycle not found'); return c; };
  const positionsOf = (u) => (u.jobCodes || []).filter((e) => { const j = store.get('jobCodes', e.jobCodeId); return j && !j.archived; }).map((e) => e.jobCodeId);
  const primaryOf = (u) => (u.jobCodes || []).find((e) => e.primary)?.jobCodeId || positionsOf(u)[0] || '';
  const roster = (a) => store.list('users', (u) => u.active !== false && !offSchedule(u) && seesPerson(a, u))
    .sort((x, y) => (x.order ?? 0) - (y.order ?? 0) || x.name.localeCompare(y.name));

  function getReview(a, id) {
    const r = store.get(REVIEW_COL, String(id || ''));
    if (!r) fail(404, 'Review not found');
    const u = store.get('users', r.userId);
    if (r.userId === a.id || !seesPerson(a, u)) fail(403, 'You can’t see this review');
    return r;
  }
  const cycleView = (c) => ({ id: c.id, kind: c.kind, key: c.key || '', label: c.label, start: c.start, end: c.end, due: c.due });
  /** A review for managers: everything, with the scores and (optional) the facts. */
  function fullView(r, { facts = false } = {}) {
    const c = store.get(CYCLE_COL, r.cycleId);
    const u = store.get('users', r.userId);
    return {
      id: r.id, userId: r.userId, name: u?.name || '', cycleId: r.cycleId, cycle: c ? cycleView(c) : null, start: r.start, end: r.end,
      sections: r.sections, answers: r.answers || {}, comments: r.comments || {}, overallComment: r.overall || '', status: r.status,
      share: !!r.share, shareScores: !!r.shareScores, reviewer: nameOf(r.reviewerId), reviewerId: r.reviewerId,
      createdAt: r.createdAt, updatedAt: r.updatedAt, finalizedAt: r.finalizedAt || null, finalizedBy: r.finalizedBy ? nameOf(r.finalizedBy) : '',
      ack: r.ack || null, score: scoreReview(r.sections, r.answers || {}),
      ...(facts ? { facts: factsFor(store, settings(), r.userId, r.start, r.end, { today: today() }) } : {}),
    };
  }
  /** A review for the employee it's about: comments always; scores only when shared; never facts or ratings. */
  function ownView(r) {
    const c = store.get(CYCLE_COL, r.cycleId);
    const scores = !!r.shareScores;
    const s = scoreReview(r.sections, r.answers || {});
    return {
      id: r.id, cycle: c ? cycleView(c) : null, start: r.start, end: r.end, reviewer: nameOf(r.reviewerId), finalizedAt: r.finalizedAt,
      showScores: scores,
      sections: r.sections.map((sec, i) => ({ id: sec.id, title: sec.title, comment: (r.comments || {})[sec.id] || '',
        ...(scores ? { avg: s.sections[i].avg, points: s.sections[i].points, max: s.sections[i].max, questions: sec.questions.map((x) => ({ id: x.id, text: x.text, score: (r.answers || {})[x.id] ?? null })) } : {}) })),
      overallComment: r.overall || '',
      ...(scores ? { overall: s.overall, points: s.points, maxPoints: s.maxPoints, pct: s.pct } : {}),
      ack: r.ack || null,
    };
  }

  /** On finalize: the signal, a suggested rating per position, and (when the admin turned it on) the rating itself. */
  function feedRatings(a, r) {
    const u = store.get('users', r.userId);
    const s = scoreReview(r.sections, r.answers);
    if (s.overall == null || !u) return { signalId: null, suggested: [] };
    const c = store.get(CYCLE_COL, r.cycleId);
    const at = stamp();
    const sig = store.insert(SIGNAL_COL, { id: uid('sig'), userId: u.id, jobCodeId: null, source: 'review', value: s.overall, scale: { ...REVIEW_SCALE },
      date: at.slice(0, 10), note: c?.label?.en || '', reviewId: r.id, createdBy: a.id, createdAt: at });
    const scale = scaleOf(store);
    const value = suggestedValue(s.overall, scale);
    const auto = configOf(store).autoApply;
    const out = [];
    for (const jobCodeId of positionsOf(u)) {
      if (qualified && !qualified(u, jobCodeId)) continue;
      const id = `rtg_${u.id}_${jobCodeId}`;
      const cur = store.get(RATING_COL, id);
      const suggested = { value, at, from: [sig.id], source: 'review', reviewId: r.id, label: c?.label || null, overall: s.overall, scale: { min: scale.min, max: scale.max }, applied: false };
      let applied = false;
      if (auto && (cur?.value ?? null) !== value) {
        applied = true;
        const entry = { at, by: a.id, from: cur?.value ?? null, to: value, source: 'review', note: c?.label?.en || '' };
        const fields = { value, source: 'review', note: entry.note, setAt: at, setBy: a.id };
        if (cur) store.update(RATING_COL, id, { ...fields, suggested: { ...suggested, applied }, history: [...(cur.history || []), entry].slice(-50) });
        else store.insert(RATING_COL, { id, userId: u.id, jobCodeId, ...fields, suggested: { ...suggested, applied }, history: [entry] });
      } else if (cur) store.update(RATING_COL, id, { suggested });
      else store.insert(RATING_COL, { id, userId: u.id, jobCodeId, value: null, source: 'manual', note: '', setAt: null, setBy: null, suggested, history: [] });
      out.push({ jobCodeId, value, applied });
    }
    return { signalId: sig.id, suggested: out };
  }

  /** Cycles due within a week (or overdue) with reviews still to do: tell the managers once per cycle. */
  function remind(a) {
    const t = today();
    let n = 0;
    for (const c of cycles()) {
      if (c.remindedAt || c.due > addDays(t, 7) || c.due < addDays(t, -30)) continue;
      const people = roster(a);
      const done = new Set(store.list(REVIEW_COL, (r) => r.cycleId === c.id && r.status === 'final').map((r) => r.userId));
      const left = people.filter((u) => !done.has(u.id)).length;
      if (!left) continue;
      const mgrs = store.list('users', (u) => u.active !== false && rank(u) >= 3 && canView(u)).map((u) => u.id);
      const late = c.due < t;
      notify(mgrs, {
        en: late ? `${c.label.en}: ${left} review(s) are overdue (due ${c.due})` : `${c.label.en}: ${left} review(s) due ${c.due}`,
        es: late ? `${c.label.es}: ${left} revisión(es) atrasada(s) (vencía ${c.due})` : `${c.label.es}: ${left} revisión(es) para el ${c.due}`,
      }, '#/staff-reviews');
      store.update(CYCLE_COL, c.id, { remindedAt: stamp() });
      n++;
    }
    return n;
  }

  return {
    'staffReviews.config.get': (a) => {
      needView(a);
      const c = configOf(store);
      const y = Number(today().slice(0, 4));
      return { ...c, canEdit: canEdit(a) && rank(a) >= 3, canAdmin: canEdit(a) && rank(a) >= 4, defaults: DEFAULT_SECTIONS, sectionKeys: SECTION_KEYS,
        cycles: cycles().map(cycleView), presets: [...new Map([...cyclePresets(y, settings()), ...cyclePresets(y + 1, settings())].map((p) => [p.key, p])).values()].filter((p) => p.end >= addDays(today(), -120)),
        ratingScale: canRatings(a) ? scaleOf(store) : null };
    },
    'staffReviews.config.save': (a, { sections, autoApply, shareDefault } = {}) => {
      needEdit(a);
      if (rank(a) < 3) fail(403, 'Managers only');
      const cur = configOf(store);
      const next = { sections: sections === undefined ? cur.sections : cleanSections(sections, fail), autoApply: cur.autoApply, shareDefault: cur.shareDefault };
      if (autoApply !== undefined && !!autoApply !== cur.autoApply) {
        if (rank(a) < 4) fail(403, 'Admins only');
        next.autoApply = !!autoApply;
      }
      if (shareDefault !== undefined) next.shareDefault = !!shareDefault;
      const doc = { ...next, updatedAt: stamp(), updatedBy: a.id };
      if (store.get(CONFIG_COL, 'config')) store.update(CONFIG_COL, 'config', doc); else store.insert(CONFIG_COL, { id: 'config', ...doc });
      return configOf(store);
    },
    'staffReviews.cycles.save': (a, raw = {}) => {
      needEdit(a);
      if (rank(a) < 3) fail(403, 'Managers only');
      const doc = cleanCycle(raw, fail);
      if (raw.id) {
        const cur = getCycle(raw.id);
        return cycleView(store.update(CYCLE_COL, cur.id, { ...doc, remindedAt: doc.due !== cur.due ? null : cur.remindedAt || null }));
      }
      if (doc.key && store.list(CYCLE_COL, (c) => c.key === doc.key).length) fail(409, 'That cycle is already added');
      return cycleView(store.insert(CYCLE_COL, { id: uid('rvc'), ...doc, createdAt: stamp(), createdBy: a.id, remindedAt: null }));
    },
    'staffReviews.cycles.remove': (a, { id } = {}) => {
      needEdit(a);
      if (rank(a) < 3) fail(403, 'Managers only');
      const c = getCycle(id);
      if (store.list(REVIEW_COL, (r) => r.cycleId === c.id).length) fail(409, 'This cycle has reviews; it can’t be removed');
      store.remove(CYCLE_COL, c.id);
      return { removed: true };
    },
    'staffReviews.list': (a, { cycleId = '', userId = '', status = '' } = {}) => {
      needView(a);
      return store.list(REVIEW_COL, (r) => (!cycleId || r.cycleId === cycleId) && (!userId || r.userId === userId) && (!status || r.status === status)
        && r.userId !== a.id && seesPerson(a, store.get('users', r.userId)))
        .sort((x, y) => (y.finalizedAt || y.updatedAt || '').localeCompare(x.finalizedAt || x.updatedAt || ''))
        .map((r) => { const v = fullView(r); return { id: v.id, userId: v.userId, name: v.name, cycle: v.cycle, status: v.status, share: v.share, shareScores: v.shareScores,
          reviewer: v.reviewer, updatedAt: v.updatedAt, finalizedAt: v.finalizedAt, ack: v.ack, overall: v.score.overall, points: v.score.points, maxPoints: v.score.maxPoints, pct: v.score.pct }; });
    },
    'staffReviews.get': (a, { id } = {}) => {
      needView(a);
      return { ...fullView(getReview(a, id), { facts: true }), canEdit: canEdit(a) };
    },
    'staffReviews.facts.get': (a, { userId, start, end } = {}) => {
      needView(a);
      const u = store.get('users', String(userId || ''));
      if (!u || !seesPerson(a, u)) fail(403, 'You can’t see this person’s reviews');
      if (!DATE.test(String(start || '')) || !DATE.test(String(end || '')) || end < start) fail(400, 'Pick a start and end date');
      if (daysBetween(start, end) > 400) fail(400, 'A cycle is up to 400 days');
      return factsFor(store, settings(), u.id, start, end, { today: today() });
    },
    'staffReviews.start': (a, { userId, cycleId } = {}) => {
      needEdit(a);
      const u = store.get('users', String(userId || ''));
      if (!u || u.active === false) fail(404, 'Person not found');
      if (u.id === a.id) fail(403, NOT_YOURS);
      if (!seesPerson(a, u)) fail(403, 'You can’t review this person');
      const c = getCycle(cycleId);
      const cur = store.list(REVIEW_COL, (r) => r.userId === u.id && r.cycleId === c.id)[0];
      if (cur) return { ...fullView(cur, { facts: true }), canEdit: true, existing: true };
      const cfg = configOf(store);
      const at = stamp();
      const r = store.insert(REVIEW_COL, { id: uid('srv'), userId: u.id, cycleId: c.id, start: c.start, end: c.end, sections: structuredClone(cfg.sections), answers: {}, comments: {},
        overall: '', status: 'draft', share: cfg.shareDefault, shareScores: false, reviewerId: a.id, createdAt: at, updatedAt: at, finalizedAt: null, finalizedBy: null, ack: null });
      return { ...fullView(r, { facts: true }), canEdit: true, existing: false };
    },
    'staffReviews.save': (a, { id, answers, comments, overallComment, share, shareScores } = {}) => {
      needEdit(a);
      const r = getReview(a, id);
      if (r.status !== 'draft') fail(409, 'This review is finalized and locked');
      const patch = { updatedAt: stamp() };
      if (answers !== undefined) {
        const next = { ...(r.answers || {}) };
        for (const k of Object.keys(answers && typeof answers === 'object' ? answers : {})) delete next[k]; // null clears an answer
        patch.answers = { ...next, ...cleanAnswers(answers, r.sections, fail) };
      }
      if (comments !== undefined) {
        const ids = new Set(r.sections.filter((s) => s.comments).map((s) => s.id));
        patch.comments = Object.fromEntries(Object.entries(comments && typeof comments === 'object' ? comments : {}).filter(([k]) => ids.has(k)).map(([k, v]) => [k, para(v, LIMITS.comment)]).filter(([, v]) => v));
      }
      if (overallComment !== undefined) patch.overall = para(overallComment, LIMITS.comment);
      if (share !== undefined) patch.share = !!share;
      if (shareScores !== undefined) patch.shareScores = !!shareScores;
      return { ...fullView(store.update(REVIEW_COL, r.id, patch)), canEdit: true };
    },
    'staffReviews.share': (a, { id, share, shareScores } = {}) => {
      needEdit(a);
      const r = getReview(a, id);
      const patch = {};
      if (share !== undefined) patch.share = !!share;
      if (shareScores !== undefined) patch.shareScores = !!shareScores;
      const next = store.update(REVIEW_COL, r.id, patch);
      if (r.status === 'final' && !r.share && next.share) notifyShared(next);
      return { share: next.share, shareScores: next.shareScores };
    },
    'staffReviews.finalize': (a, { id } = {}) => {
      needEdit(a);
      const r = getReview(a, id);
      if (r.status !== 'draft') fail(409, 'This review is finalized and locked');
      const s = scoreReview(r.sections, r.answers || {});
      if (!s.complete) fail(400, 'Answer every question before finalizing');
      const at = stamp();
      store.update(REVIEW_COL, r.id, { status: 'final', finalizedAt: at, finalizedBy: a.id, updatedAt: at });
      const fed = feedRatings(a, store.get(REVIEW_COL, r.id));
      const done = store.update(REVIEW_COL, r.id, { signalId: fed.signalId });
      if (done.share) notifyShared(done);
      return { ...fullView(done), canEdit: true, suggested: canRatings(a) ? fed.suggested : undefined };
    },
    'staffReviews.remove': (a, { id } = {}) => {
      needEdit(a);
      const r = getReview(a, id);
      if (r.status !== 'draft') fail(409, 'This review is finalized and locked');
      store.remove(REVIEW_COL, r.id);
      return { removed: true };
    },
    /** Page load: tell the managers about cycles due within a week or overdue (once per cycle). */
    'staffReviews.remind': (a) => {
      needView(a);
      return { reminded: remind(a) };
    },
    'staffReviews.overview.get': (a, { cycleId = '', jobCodeId = '', status = '' } = {}) => {
      needView(a);
      const t = today();
      const people = roster(a).filter((u) => !jobCodeId || positionsOf(u).includes(jobCodeId));
      const all = cycles();
      const pick = cycleId ? all.filter((c) => c.id === cycleId) : all;
      const reviews = store.list(REVIEW_COL, (r) => pick.some((c) => c.id === r.cycleId));
      const cycleRows = pick.map((c) => {
        const mine = reviews.filter((r) => r.cycleId === c.id);
        const done = people.filter((u) => mine.some((r) => r.userId === u.id && r.status === 'final')).length;
        return { ...cycleView(c), people: people.length, done, drafts: people.filter((u) => mine.some((r) => r.userId === u.id && r.status === 'draft')).length,
          pct: people.length ? Math.round((done / people.length) * 100) : 0, overdue: c.due < t && done < people.length, dueSoon: c.due >= t && c.due <= addDays(t, 7) && done < people.length };
      });
      const current = cycleId ? pick[0] : (all.find((c) => c.start <= t && c.due >= t) || all[0]);
      const rows = current ? people.map((u) => {
        const r = reviews.find((x) => x.userId === u.id && x.cycleId === current.id);
        const s = r ? scoreReview(r.sections, r.answers || {}) : null;
        const st = r ? r.status : 'none';
        return { userId: u.id, name: u.name, jobCodeId: primaryOf(u), status: st, overdue: st !== 'final' && current.due < t, reviewId: r?.id || null,
          overall: s?.overall ?? null, points: s?.points ?? null, maxPoints: s?.maxPoints ?? null, pct: s?.pct ?? null,
          sections: r ? Object.fromEntries(r.sections.map((sec, i) => [sec.id, s.sections[i].avg])) : {},
          reviewer: r ? nameOf(r.reviewerId) : '', finalizedAt: r?.finalizedAt || null, acknowledged: !!r?.ack, shared: !!r?.share };
      }).filter((x) => !status || x.status === status || (status === 'overdue' && x.overdue)) : [];
      // Averages over finalized reviews in the cycle: by section (the template's titles) and by position.
      const finals = current ? reviews.filter((r) => r.cycleId === current.id && r.status === 'final' && people.some((u) => u.id === r.userId)) : [];
      const bySection = new Map();
      const byPosition = new Map();
      for (const r of finals) {
        const s = scoreReview(r.sections, r.answers || {});
        r.sections.forEach((sec, i) => {
          if (s.sections[i].avg == null) return;
          const e = bySection.get(sec.id) || { id: sec.id, title: sec.title, sum: 0, n: 0 };
          e.sum += s.sections[i].avg; e.n++; bySection.set(sec.id, e);
        });
        const j = primaryOf(store.get('users', r.userId) || {});
        const e = byPosition.get(j) || { jobCodeId: j, sum: 0, n: 0 };
        if (s.overall != null) { e.sum += s.overall; e.n++; }
        byPosition.set(j, e);
      }
      const avg = (e) => (e.n ? r2(e.sum / e.n) : null);
      return {
        today: t, canEdit: canEdit(a), cycles: cycleRows, cycle: current ? cycleView(current) : null, rows,
        sections: (current ? configOf(store).sections : []).map((s) => ({ id: s.id, title: s.title })),
        bySection: [...bySection.values()].map((e) => ({ id: e.id, title: e.title, avg: avg(e), count: e.n })),
        byPosition: [...byPosition.values()].map((e) => ({ jobCodeId: e.jobCodeId, avg: avg(e), count: e.n })),
        overall: finals.length ? r2(finals.reduce((t2, r) => t2 + (scoreReview(r.sections, r.answers || {}).overall || 0), 0) / finals.length) : null,
      };
    },
    /** For the ratings grid: the suggested rating from a review per person per position (ratingsView, never their own). */
    'staffReviews.suggestions.get': (a) => {
      needAuth(a);
      if (!canRatings(a)) fail(403, ROLE_OFF);
      const out = {};
      for (const r of store.list(RATING_COL, (x) => x.suggested?.source === 'review' && x.userId !== a.id)) {
        if (!seesPerson(a, store.get('users', r.userId))) continue;
        (out[r.userId] ||= {})[r.jobCodeId] = { value: r.suggested.value, label: r.suggested.label, at: r.suggested.at, applied: !!r.suggested.applied, current: r.value ?? null };
      }
      return out;
    },
    // ----- the employee's side -----
    'staffReviews.mine.get': (a) => {
      needAuth(a);
      return store.list(REVIEW_COL, (r) => r.userId === a.id && r.status === 'final' && r.share)
        .sort((x, y) => (y.finalizedAt || '').localeCompare(x.finalizedAt || '')).map(ownView);
    },
    'staffReviews.acknowledge': (a, { id, comment = '' } = {}) => {
      needAuth(a);
      const r = store.get(REVIEW_COL, String(id || ''));
      if (!r || r.userId !== a.id || r.status !== 'final' || !r.share) fail(404, 'Review not found');
      if (r.ack) fail(409, 'You already signed this review');
      const ack = { at: stamp(), comment: para(comment, LIMITS.comment) };
      store.update(REVIEW_COL, r.id, { ack });
      const c = store.get(CYCLE_COL, r.cycleId);
      notify([r.reviewerId], { en: `${a.name} signed their review (${c?.label?.en || ''})`, es: `${a.name} firmó su revisión (${c?.label?.es || ''})` }, '#/staff-reviews');
      return ownView(store.get(REVIEW_COL, r.id));
    },
  };

  function notifyShared(r) {
    const c = store.get(CYCLE_COL, r.cycleId);
    notify([r.userId], { en: `Your review is ready: ${c?.label?.en || ''}. Read it and sign it.`, es: `Tu revisión está lista: ${c?.label?.es || ''}. Léela y fírmala.` }, '#/my-reviews');
  }
}

/** A cycle's or section's name in a language. */
export const labelIn = (label, lang) => (label ? label[lang] || label.en || '' : '');
