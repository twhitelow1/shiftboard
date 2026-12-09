// Studying on a phone (core/study-phone.js): swipe thresholds, keys, fitting text, the amount chips, the names suggested
// while typing (never pointing at the answer) and grading "Retry missed". Drinks and ingredients are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  classifySwipe, SWIPE, SWIPE_ACTIONS, keyAction, fitFontSize, AMOUNT_CHIPS, normalizeAmount, chipMatches,
  suggestionPool, poolFor, suggestNames, gradeRetry, missedQuestions, retryableQuestions,
} from '../core/study-phone.js';

test('swipes: direction, thresholds, diagonals, taps', () => {
  assert.equal(classifySwipe({ dx: -80, dy: 5, ms: 300 }), 'left');
  assert.equal(classifySwipe({ dx: 90, dy: -10, ms: 300 }), 'right');
  assert.equal(classifySwipe({ dx: 4, dy: -70, ms: 300 }), 'up');
  assert.equal(classifySwipe({ dx: -6, dy: 75, ms: 300 }), 'down');
  // Just under the distance: nothing (a slow drag); a quick flick counts from 30 px.
  assert.equal(classifySwipe({ dx: -(SWIPE.min - 1), dy: 0, ms: 600 }), null);
  assert.equal(classifySwipe({ dx: -35, dy: 0, ms: 150 }), 'left');
  assert.equal(classifySwipe({ dx: 0, dy: 35, ms: 150 }), 'down');
  // Diagonal: neither way wins clearly.
  assert.equal(classifySwipe({ dx: 70, dy: 65, ms: 300 }), null);
  // A tap: barely moved, quickly; a long press isn't one.
  assert.equal(classifySwipe({ dx: 3, dy: -4, ms: 120 }), 'tap');
  assert.equal(classifySwipe({ dx: 3, dy: -4, ms: 900 }), null);
  // In a page that scrolls, up and down are left to scrolling.
  assert.equal(classifySwipe({ dx: 0, dy: -90, ms: 200 }, { vertical: false }), null);
  assert.equal(classifySwipe({ dx: -90, dy: 0, ms: 200 }, { vertical: false }), 'left');
  assert.deepEqual(SWIPE_ACTIONS, { left: 'next', right: 'prev', up: 'know', down: 'practice', tap: 'flip' });
});

test('keys: Space flips, arrows move, K and P mark', () => {
  assert.equal(keyAction(' '), 'flip');
  assert.equal(keyAction('ArrowRight'), 'next');
  assert.equal(keyAction('ArrowLeft'), 'prev');
  assert.equal(keyAction('k'), 'know');
  assert.equal(keyAction('P'), 'practice');
  assert.equal(keyAction('x'), null);
});

test('text fits: the biggest size that fits, min when none does', () => {
  assert.equal(fitFontSize((s) => s <= 31, { max: 56, min: 16 }), 31);
  assert.equal(fitFontSize(() => true, { max: 56, min: 16 }), 56);
  assert.equal(fitFontSize(() => false, { max: 56, min: 16 }), 16);
  let asked = 0;
  fitFontSize((s) => { asked++; return s < 40; }, { max: 200, min: 10 });
  assert.ok(asked <= 10, `asked ${asked} times`);
});

test('amount chips: bar pours, written the way a bar writes them', () => {
  assert.deepEqual(AMOUNT_CHIPS, ['.25', '.5', '.75', '1', '1.5', '2']);
  assert.equal(normalizeAmount('0.5'), '.5');
  assert.equal(normalizeAmount('0,75'), '.75');
  assert.equal(normalizeAmount('1.50'), '1.5');
  assert.equal(normalizeAmount('3/4'), '.75');
  assert.equal(normalizeAmount('1 1/2'), '1.5');
  assert.equal(normalizeAmount('½'), '.5');
  assert.equal(normalizeAmount('1½'), '1.5');
  assert.equal(normalizeAmount('2'), '2');
  assert.equal(normalizeAmount(' 1/3 '), '1/3'); // not a short decimal: as typed
  assert.equal(normalizeAmount('a splash'), 'a splash');
  assert.equal(normalizeAmount(''), '');
  for (const c of AMOUNT_CHIPS) assert.equal(normalizeAmount(c), c);
  assert.ok(chipMatches('0.5', '.5'));
  assert.ok(chipMatches('1/2', '.5'));
  assert.ok(chipMatches('1 1/2', '1.5'));
  assert.ok(!chipMatches('.75', '.5'));
  assert.ok(!chipMatches('', '.5'));
});

const SPECS = [
  { lines: [{ name: 'Moonpetal Gin' }, { name: 'Lemon juice' }, { name: 'Clover syrup' }], glass: 'Coupe', garnish: 'Lemon twist' },
  { lines: [{ name: 'Harbor Rum' }, { name: 'Lime juice' }, { name: 'Clover syrup' }], glass: 'Rocks, large cube', garnish: 'Mint sprig' },
  { lines: [{ name: 'Lemon verbena tea' }, { name: 'Lime juice' }], glass: 'Collins', garnish: '' },
];

test('suggestions: the whole list, so they never point at the answer', () => {
  const pool = suggestionPool(SPECS);
  // Every ingredient of every drink is there, each once, the right one included.
  for (const s of SPECS) for (const l of s.lines) assert.ok(pool.ingredients.includes(l.name), l.name);
  assert.equal(pool.ingredients.filter((x) => x === 'Clover syrup').length, 1);
  assert.ok(pool.glasses.includes('Rocks, large cube') && pool.glasses.includes('Rocks') && pool.glasses.includes('Coupe'));
  assert.ok(pool.garnishes.includes('Lemon twist') && pool.garnishes.includes('Mint sprig'));
  assert.ok(pool.methods.includes('Shake') && pool.methods.includes('Stir'));
  assert.ok(suggestionPool(SPECS, 'es').methods.includes('Agitar'));
  // The list a question draws from depends on its type only.
  assert.equal(poolFor(pool, 'specIngredient'), pool.ingredients);
  assert.equal(poolFor(pool, 'specGlass'), pool.glasses);
  assert.equal(poolFor(pool, 'specGarnish'), pool.garnishes);
  assert.equal(poolFor(pool, 'specMethod'), pool.methods);
  // "Le": everything that starts with it, then a word that does, whichever drink is being asked about.
  assert.deepEqual(suggestNames(pool.ingredients, 'le'), ['Lemon juice', 'Lemon verbena tea']);
  assert.deepEqual(suggestNames(pool.ingredients, 'ju'), ['Lemon juice', 'Lime juice']);
  assert.deepEqual(suggestNames(pool.ingredients, 'syr'), ['Clover syrup']);
  assert.deepEqual(suggestNames(pool.ingredients, ''), []);
  assert.deepEqual(suggestNames(pool.ingredients, 'Lime juice'), []); // already typed in full
  assert.equal(suggestNames(pool.ingredients, 'l', 2).length, 2);
  // Same list for two different right answers: the suggestions can't know which it is.
  const a = suggestNames(poolFor(pool, 'specIngredient'), 'li');
  const b = suggestNames(poolFor(suggestionPool(SPECS), 'specIngredient'), 'li');
  assert.deepEqual(a, b);
});

test('retry missed: graded on the device from the handed-in answers', () => {
  const choice = { key: 'a', choices: [{ id: 'a', text: '.75 oz' }, { id: 'b', text: '1 oz' }], correctId: 'b', correct: false, answerId: 'a' };
  assert.deepEqual(gradeRetry(choice, 'b'), { correct: true, right: '1 oz' });
  assert.equal(gradeRetry(choice, 'a').correct, false);
  const amount = { key: 'b', input: 'amount', unit: 'oz', rightText: '1.5 oz', correct: false };
  assert.ok(gradeRetry(amount, '1 1/2').correct);
  assert.ok(gradeRetry(amount, '1.5').correct);
  assert.ok(!gradeRetry(amount, '.75').correct);
  assert.ok(!gradeRetry(amount, '').correct);
  const glass = { key: 'c', input: 'text', type: 'specGlass', rightText: 'Rocks, large cube', correct: false };
  assert.ok(gradeRetry(glass, 'rocks').correct);
  assert.ok(!gradeRetry(glass, 'coupe').correct);
  const full = { key: 'd', input: 'lines', rightText: '1.5 oz Moonpetal Gin\n.75 oz Lemon juice', correct: false,
    lineResults: [{ id: 'l1', field: 'amount', right: '1.5' }, { id: 'l2', field: 'name', right: 'Lemon juice' }] };
  const g = gradeRetry(full, { l1: '1 1/2', l2: 'lemon juic' });
  assert.ok(g.correct);
  assert.deepEqual(g.lines.map((l) => l.correct), [true, true]);
  assert.deepEqual(gradeRetry(full, { l1: '2', l2: 'Lemon juice' }).lines.map((l) => l.correct), [false, true]);
  const att = { questions: [choice, { ...amount, correct: true }, full, { key: 'e', input: 'lines', correct: false }] };
  assert.deepEqual(missedQuestions(att).map((q) => q.key), ['a', 'd', 'e']);
  assert.deepEqual(retryableQuestions(att).map((q) => q.key), ['a', 'd']);
});

test('the phone app swipes the same way (mobile/src/lib/cardGestures.ts is a copy)', () => {
  const src = fs.readFileSync(new URL('../mobile/src/lib/cardGestures.ts', import.meta.url), 'utf8');
  const m = src.match(/export const SWIPE = (\{[^}]*\})/);
  assert.ok(m, 'SWIPE in cardGestures.ts');
  assert.deepEqual(Function(`return (${m[1]})`)(), SWIPE);
  // The function's body is the same as core's (types aside).
  const body = (s) => s.slice(s.indexOf('const ax ='), s.indexOf('return null;') + 12).replace(/\(d: number\)/g, '(d)').replace(/\s+/g, '');
  const core = fs.readFileSync(new URL('../core/study-phone.js', import.meta.url), 'utf8');
  assert.equal(body(src), body(core));
});
