// Studying on a phone (web/src/pages/CardMode.jsx, TrainingQuiz.jsx; the phone app copies classifySwipe into
// mobile/src/lib/cardGestures.ts): what a swipe on a flashcard means, the quick-pour chips for typed amounts, the names
// suggested while typing an ingredient, glass or garnish, and grading a "Retry missed" round on the device (the
// answers are already shown once a quiz is handed in). No store, no DOM. Tests: test/study-phone.test.js.
import { readAmount, sameBarAmount, sameText, acceptedTexts, specPool, SPEC_TEXT } from './spec-quiz.js';

// ---------------------------------------------------------------- swipes

/** How far (px) a finger has to travel for a swipe, and how much more along one axis than the other. */
export const SWIPE = { min: 50, ratio: 1.4, tap: 10, tapMs: 400, flickPx: 30, flickMs: 250 };

/**
 * One touch on a card, from where it started to where it ended: dx, dy (px; down is +), ms. → 'left' | 'right' | 'up' |
 * 'down' (a swipe), 'tap' (barely moved, quickly), or null (a slow drag, a diagonal, or too short). A quick flick counts
 * from 30 px. vertical: false ignores up and down (the card is in a page that scrolls, or its back scrolls).
 */
export function classifySwipe({ dx = 0, dy = 0, ms = 0 } = {}, { vertical = true } = {}) {
  const ax = Math.abs(dx), ay = Math.abs(dy);
  if (ax <= SWIPE.tap && ay <= SWIPE.tap) return ms <= SWIPE.tapMs ? 'tap' : null;
  const quick = ms > 0 && ms <= SWIPE.flickMs;
  const far = (d) => d >= SWIPE.min || (quick && d >= SWIPE.flickPx);
  if (ax >= ay * SWIPE.ratio && far(ax)) return dx < 0 ? 'left' : 'right';
  if (vertical && ay >= ax * SWIPE.ratio && far(ay)) return dy < 0 ? 'up' : 'down';
  return null;
}
/** What a swipe does on a flashcard: left = next, right = previous, up = "I know it", down = "Need practice", tap = flip. */
export const SWIPE_ACTIONS = { left: 'next', right: 'prev', up: 'know', down: 'practice', tap: 'flip' };
/** The keys on a computer: Space flips, arrows move, K = I know it, P = Need practice. */
export function keyAction(key) {
  const k = String(key || '');
  if (k === ' ' || k === 'Spacebar') return 'flip';
  if (k === 'ArrowRight') return 'next';
  if (k === 'ArrowLeft') return 'prev';
  if (k === 'k' || k === 'K') return 'know';
  if (k === 'p' || k === 'P') return 'practice';
  return null;
}

// ---------------------------------------------------------------- text that fits

/**
 * The biggest font size (px, whole numbers from max down to min) at which fits(size) is true; min when none does (the
 * card then scrolls). fits is asked about O(log n) sizes.
 */
export function fitFontSize(fits, { max = 56, min = 16 } = {}) {
  let lo = Math.round(min), hi = Math.round(max);
  if (hi <= lo) return lo;
  if (fits(hi)) return hi;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid)) lo = mid; else hi = mid;
  }
  return lo;
}

// ---------------------------------------------------------------- amounts

/** The pours to tap instead of typing. */
export const AMOUNT_CHIPS = ['.25', '.5', '.75', '1', '1.5', '2'];
/**
 * A typed or tapped amount, written the way a bar writes it: "0.5" and "0,5" → ".5", "1.50" → "1.5", "½" → ".5",
 * "1½" → "1.5", "3/4" → ".75" (a fraction that isn't a short decimal stays as typed). Anything else comes back trimmed.
 */
export function normalizeAmount(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  const n = readAmount(s);
  if (n == null || /[a-z]/i.test(s)) return s;
  if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return s;
  const out = String(Math.round(n * 100) / 100);
  return out.startsWith('0.') ? out.slice(1) : out;
}
/** Is this chip the amount in the box (as numbers: "0.5", "1/2" and "½" are the .5 chip)? */
export const chipMatches = (value, chip) => sameBarAmount(value, chip);

// ---------------------------------------------------------------- names while typing

/**
 * What a typed name may be, by question type: every ingredient, glass or garnish across all the specs (and the usual
 * glasses and garnishes), or the methods. Nothing is left out, so the list never points at the right answer.
 * specs: [{ lines: [{ name }], glass, garnish }] (study.autoDeck cards' spec).
 */
export function suggestionPool(specs, lang = 'en') {
  const T = SPEC_TEXT[lang] || SPEC_TEXT.en;
  const p = specPool((specs || []).filter((s) => s && Array.isArray(s.lines)));
  const fold = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
  const uniq = (list) => list.filter((x, i) => x && list.findIndex((y) => fold(y) === fold(x)) === i)
    .sort((a, b) => fold(a).localeCompare(fold(b)));
  // Each spec's whole glass and garnish too ("Rocks, large cube"), not only the short form the pool keeps.
  const whole = (k) => (specs || []).map((s) => s?.[k]).filter(Boolean);
  return {
    ingredients: uniq(p.ingredients),
    glasses: uniq([...p.glasses, ...whole('glass'), ...T.glasses]),
    garnishes: uniq([...p.garnishes, ...whole('garnish'), ...T.garnishes]),
    methods: uniq(['shake', 'stir', 'build', 'blend'].map((k) => T.methods[k])),
  };
}
/** Which list a typed question draws from: its type (or 'lines' for a full spec's name blanks). */
export function poolFor(pool, type) {
  if (!pool) return [];
  if (type === 'specGlass') return pool.glasses;
  if (type === 'specGarnish') return pool.garnishes;
  if (type === 'specMethod') return pool.methods;
  return pool.ingredients;
}
/**
 * Names that match what's typed: those starting with it first, then those with a word starting with it, then the rest that
 * contain it; each group in the list's (alphabetical) order. Nothing until a letter is typed; the exact text typed is left out.
 */
export function suggestNames(list, typed, limit = 6) {
  const fold = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
  const q = fold(typed);
  if (!q) return [];
  const starts = [], word = [], inside = [];
  for (const name of list || []) {
    const f = fold(name);
    if (f === q) continue;
    if (f.startsWith(q)) starts.push(name);
    else if (f.split(/[\s-]+/).some((w) => w.startsWith(q))) word.push(name);
    else if (f.includes(q)) inside.push(name);
  }
  return [...starts, ...word, ...inside].slice(0, limit);
}

// ---------------------------------------------------------------- retry missed

/**
 * Grade a "Retry missed" answer on the device, from a handed-in quiz's question (which then carries its answer):
 * multiple choice (given: a choice id), a typed amount or name (given: text), or a full spec (given: { lineId: text }).
 * → { correct, right: the answer to show, lines?: [{ id, correct, right }] }
 */
export function gradeRetry(q, given) {
  if (q.input === 'lines') {
    const g = given && typeof given === 'object' ? given : {};
    const lines = (q.lineResults || []).map((l) => {
      const a = String(g[l.id] ?? '');
      return { id: l.id, correct: l.field === 'name' ? sameText(a, l.right) : sameBarAmount(a, l.right), right: l.right };
    });
    return { correct: lines.length > 0 && lines.every((l) => l.correct), right: q.rightText || '', lines };
  }
  if (q.input) {
    const a = String(given ?? '').trim();
    const right = q.rightText || '';
    const correct = !!a && (q.input === 'amount' ? sameBarAmount(a, right) : acceptedTexts(right).some((x) => sameText(a, x)));
    return { correct, right };
  }
  const right = (q.choices || []).find((c) => c.id === q.correctId)?.text || '';
  return { correct: !!given && given === q.correctId, right };
}
/** The questions a handed-in quiz got wrong (or left blank). */
export const missedQuestions = (att) => (att?.questions || []).filter((q) => !q.correct);
/** Those that can be tried again here (a full spec left blank has no per-line answers to check against). */
export const retryableQuestions = (att) => missedQuestions(att).filter((q) => q.input !== 'lines' || q.lineResults?.length);
