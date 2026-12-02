// Menu training flashcards: each person's "I know it" / "Need practice" marks (training.flashcards.*), the review
// deck, quiz misses going on the needs-practice list, and the price and description quiz questions (English and Spanish).
// Every menu item here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { MemoryStore } from '../core/store.js';
import { createService, DEFAULT_SETTINGS } from '../core/service.js';
import { reviewDeck, priceText, TEXT, QUESTION_TYPES } from '../core/training.js';
import { translateError } from '../core/errors.js';
import { DocDb, openConnection } from '../server/db.js';
import { openPglite } from '../server/pglite.js';
import { createApp } from '../server/app.js';
import { cookieFor } from './helpers/signin.js';

function prng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const ITEMS = [
  { name: 'Lantern Toast', category: 'Starters', price: 9, description: 'Grilled sourdough with whipped ricotta and Lantern Toast honey.', keyIngredients: 'sourdough, ricotta, honey', allergens: ['wheat', 'milk'], dietary: ['vegetarian'],
    selling: { notes: 'Say it is our sharable warm-up.' }, es: { name: 'Pan Linterna', description: 'Pan de masa madre a la parrilla con ricota batida y miel.' } },
  { name: 'Comet Salad', category: 'Starters', price: 12.5, description: 'Little gems, shaved fennel and citrus vinaigrette.', keyIngredients: 'little gem, fennel, orange', allergens: [], dietary: ['vegan', 'gluten-free'] },
  { name: 'Harbor Stew', category: 'Mains', price: 24, description: 'Tomato broth with mussels, cod and saffron.', keyIngredients: 'mussels, cod, saffron', allergens: ['shellfish', 'fish'] },
  { name: 'Orchard Tart', category: 'Desserts', price: 10, description: 'Apple tart with brown butter crumble.', keyIngredients: 'apple, butter, flour', allergens: ['milk', 'wheat', 'eggs'] },
  { name: 'Velvet Fizz', category: 'Upstairs Lounge Cocktails', price: 14, description: 'Gin, elderflower and sparkling wine.', keyIngredients: 'gin, elderflower, sparkling wine', allergens: [] },
  { name: 'Gone Special', category: 'Mains', price: 30, description: 'No longer served.', allergens: [], eightySixed: true },
];

function fresh() {
  const store = new MemoryStore();
  store.insert('settings', { ...DEFAULT_SETTINGS, restaurantName: 'Test Kitchen', departments: ['Restaurant', 'Kitchen'] });
  store.insert('jobCodes', { id: 'job_srv', name: 'Server', short: 'SRV', department: 'Restaurant', defaultRole: 'employee', order: 0, archived: false });
  store.insert('jobCodes', { id: 'job_mgr', name: 'Manager', short: 'MGR', department: 'Restaurant', defaultRole: 'manager', order: 1, archived: false });
  const user = (id, role, extra = {}) => store.insert('users', { id, name: id, role, active: true, email: `${id}@test.local`, phone: '', availability: {},
    jobCodes: [{ jobCodeId: role === 'employee' ? 'job_srv' : 'job_mgr' }], ...extra });
  user('mgr', 'manager');
  user('srv', 'employee');
  user('srv2', 'employee');
  user('esp', 'employee', { language: 'es' });
  const svc = createService(store, { now: () => new Date('2026-11-20T12:00:00'), random: prng(11) });
  const as = (id) => (method, args) => svc.call(store.get('users', id), method, args);
  const items = Object.fromEntries(ITEMS.map((it) => [it.name, as('mgr')('menu.save', it)]));
  return { store, svc, as, items };
}

test('flashcard progress: mark, change, clear and reset your own cards; managers can look, staff can’t look at others', () => {
  const f = fresh();
  const srv = f.as('srv');
  const { items } = f;
  const empty = srv('training.flashcards.get');
  assert.deepEqual([empty.mastered, empty.practice, empty.quizPct, empty.total], [[], [], null, 5], 'nothing yet; 86’d items aren’t counted');

  srv('training.flashcards.mark', { itemId: items['Harbor Stew'].id, status: 'mastered' });
  srv('training.flashcards.mark', { itemId: items['Lantern Toast'].id, status: 'practice' });
  let p = srv('training.flashcards.mark', { itemId: items['Comet Salad'].id, status: 'practice' });
  assert.deepEqual(p.mastered, [items['Harbor Stew'].id]);
  assert.deepEqual(p.practice, [items['Lantern Toast'].id, items['Comet Salad'].id], 'menu order');
  assert.equal(p.marks[items['Comet Salad'].id].from, 'card');

  // "I know it" moves an item off the needs-practice list.
  p = srv('training.flashcards.mark', { itemId: items['Lantern Toast'].id, status: 'mastered' });
  assert.deepEqual(p.practice, [items['Comet Salad'].id]);
  assert.deepEqual(p.mastered, [items['Lantern Toast'].id, items['Harbor Stew'].id]);
  p = srv('training.flashcards.mark', { itemId: items['Harbor Stew'].id, status: 'clear' });
  assert.deepEqual(p.mastered, [items['Lantern Toast'].id]);

  // Per person, stored on the server.
  assert.deepEqual(f.as('srv2')('training.flashcards.get').mastered, []);
  assert.deepEqual(f.store.get('flashcardProgress', 'srv').userId, 'srv');
  assert.deepEqual(f.as('mgr')('training.flashcards.get', { userId: 'srv' }).practice, [items['Comet Salad'].id], 'a manager can look');
  assert.throws(() => f.as('srv2')('training.flashcards.get', { userId: 'srv' }), /Managers only/);
  assert.throws(() => srv('training.flashcards.get', { userId: 'nobody' }), /Managers only/);
  assert.throws(() => f.as('mgr')('training.flashcards.get', { userId: 'nobody' }), /Person not found/);

  // Bad input.
  assert.throws(() => srv('training.flashcards.mark', { itemId: items['Comet Salad'].id, status: 'meh' }), (e) => e.status === 400);
  assert.throws(() => srv('training.flashcards.mark', { itemId: 'mnu_nope', status: 'mastered' }), /Menu item not found/);
  assert.equal(translateError('Pick “I know it” or “Need practice”', 'es'), 'Elige “Me lo sé” o “Necesito practicar”');

  // A deleted item drops off the lists.
  f.as('mgr')('menu.delete', { id: items['Comet Salad'].id });
  assert.deepEqual(srv('training.flashcards.get').practice, []);

  // Reset one list, then everything.
  srv('training.flashcards.mark', { itemId: items['Orchard Tart'].id, status: 'practice' });
  p = srv('training.flashcards.reset', { status: 'mastered' });
  assert.deepEqual([p.mastered, p.practice], [[], [items['Orchard Tart'].id]]);
  p = srv('training.flashcards.reset');
  assert.deepEqual([p.mastered, p.practice], [[], []]);
});

test('review deck: only needs-practice items, in menu order, without 86’d items, by section', () => {
  const f = fresh();
  const srv = f.as('srv');
  const { items } = f;
  for (const n of ['Velvet Fizz', 'Lantern Toast', 'Gone Special', 'Harbor Stew']) srv('training.flashcards.mark', { itemId: items[n].id, status: 'practice' });
  srv('training.flashcards.mark', { itemId: items['Harbor Stew'].id, status: 'mastered' }); // "I know it" takes it out of review
  const progress = srv('training.flashcards.get');
  const menu = srv('menu.list').items;
  assert.deepEqual(reviewDeck(menu, progress).map((i) => i.name), ['Lantern Toast', 'Velvet Fizz']);
  assert.deepEqual(reviewDeck(menu, progress, { category: 'upstairs lounge cocktails' }).map((i) => i.name), ['Velvet Fizz'], 'a section (any case)');
  assert.deepEqual(reviewDeck(menu, null), []);
});

test('a quiz’s misses go on the needs-practice list; right answers leave the lists alone; the quiz score shows', () => {
  const f = fresh();
  const srv = f.as('srv');
  const quiz = f.as('mgr')('quiz.save', { title: 'Sections', types: ['category'], count: 10, feedback: 'end' });
  const att = srv('quiz.start', { quizId: quiz.id });
  const truth = f.store.get('quizAttempts', att.id).questions;
  const [miss, ...rest] = truth;
  srv('training.flashcards.mark', { itemId: rest[0].itemId, status: 'mastered' });
  const answers = Object.fromEntries(rest.map((q) => [q.key, q.correctId]));
  answers[miss.key] = miss.choices.find((c) => c.id !== miss.correctId).id;
  const done = srv('quiz.submit', { attemptId: att.id, answers });
  assert.deepEqual(Object.keys(done).sort(), ['feedback', 'id', 'lang', 'passed', 'passingScore', 'pct', 'questions', 'quizId', 'score', 'startedAt', 'submittedAt', 'title', 'total', 'userId'], 'the quiz answer keeps its shape');
  const p = srv('training.flashcards.get');
  assert.deepEqual(p.practice, [miss.itemId]);
  assert.equal(p.marks[miss.itemId].from, 'quiz');
  assert.deepEqual(p.mastered, [rest[0].itemId], 'a right answer doesn’t change a mark');
  assert.equal(p.quizPct, Math.round(((truth.length - 1) * 100) / truth.length));
  assert.equal(p.quizAnswered, truth.length);
  // The leaderboard's numbers are the quiz's, as before.
  const me = srv('leaderboard.get').me;
  assert.deepEqual([me.answered, me.correct], [truth.length, truth.length - 1]);
});

test('price and description questions: four choices, one right, no item name giving it away; Spanish too', () => {
  const f = fresh();
  assert.ok(QUESTION_TYPES.includes('price') && QUESTION_TYPES.includes('description'));
  const quiz = f.as('mgr')('quiz.save', { title: 'Prices and descriptions', types: ['price', 'description'], count: 50 });
  assert.deepEqual(quiz.types, ['price', 'description']);
  const att = f.as('srv')('quiz.start', { quizId: quiz.id });
  const truth = f.store.get('quizAttempts', att.id).questions;
  const prices = truth.filter((q) => q.type === 'price');
  const descs = truth.filter((q) => q.type === 'description');
  assert.equal(prices.length, 5, 'every item with a price, 86’d left out');
  assert.equal(descs.length, 5);
  for (const q of truth) {
    assert.equal(q.choices.length, 4, q.prompt);
    assert.equal(new Set(q.choices.map((c) => c.text.toLowerCase())).size, 4, `no duplicate answers: ${q.prompt}`);
  }
  const salad = prices.find((q) => q.prompt === 'What is the price of Comet Salad?');
  assert.equal(salad.choices.find((c) => c.id === salad.correctId).text, '$12.50');
  assert.ok(salad.choices.every((c) => /^\$\d+(\.\d\d)?$/.test(c.text)));
  const toast = descs.find((q) => q.prompt === 'Which description matches Lantern Toast?');
  const right = toast.choices.find((c) => c.id === toast.correctId).text;
  assert.equal(right, 'Grilled sourdough with whipped ricotta and ___ honey.', 'the item’s own name is blanked out');
  assert.ok(!att.questions.some((q) => 'correctId' in q), 'answers stay on the server');

  // Spanish: the question in Spanish and the Spanish description where there is one.
  const es = f.as('esp')('quiz.start', { quizId: quiz.id });
  const esTruth = f.store.get('quizAttempts', es.id).questions;
  const pan = esTruth.find((q) => q.prompt === '¿Qué descripción corresponde a Pan Linterna?');
  assert.ok(pan, esTruth.map((q) => q.prompt).join(' | '));
  assert.equal(pan.choices.find((c) => c.id === pan.correctId).text, 'Pan de masa madre a la parrilla con ricota batida y miel.');
  assert.ok(esTruth.find((q) => q.prompt === '¿Cuál es el precio de Pan Linterna?'));
  assert.equal(TEXT.es.qPrice('X'), '¿Cuál es el precio de X?');
  assert.equal(TEXT.en.qDescription('X'), 'Which description matches X?');

  // With one priced item, nearby prices fill in.
  const g = fresh();
  for (const it of Object.values(g.items)) if (it.name !== 'Harbor Stew') g.as('mgr')('menu.delete', { id: it.id });
  const one = g.as('mgr')('quiz.save', { title: 'One', types: ['price', 'description'], count: 5 });
  const solo = g.store.get('quizAttempts', g.as('srv')('quiz.start', { quizId: one.id }).id).questions;
  assert.equal(solo.length, 1, 'no description question without other descriptions to pick from');
  assert.deepEqual(solo[0].choices.map((c) => c.text).sort(), ['$22', '$24', '$26', '$28'].sort());
  assert.equal(priceText(7.5), '$7.50');
  assert.equal(priceText(null), '');
});

// PGlite, or a real Postgres with TEST_DATABASE_URL set (in a schema of its own, dropped after).
test('HTTP: flashcard progress over the API, stored in the database, per signed-in person', async () => {
  const PG = process.env.TEST_DATABASE_URL;
  const schema = `flashcards_test_${process.pid}`;
  const conn = PG ? openConnection({ DATABASE_URL: PG }) : await openPglite();
  const db = PG ? new DocDb(conn, { schema }) : new DocDb(conn);
  const app = createApp({ db, env: { SEED_DEMO: 'true' } });
  await app.locals.ready();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const rpc = async (cookie, method, args = {}) => {
    const res = await fetch(`${base}/api/rpc/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(args) });
    return { status: res.status, body: await res.json() };
  };
  try {
    const alex = await cookieFor(base, 'alexd@demo.shiftboard');
    const other = await cookieFor(base, 'styves@demo.shiftboard');
    const item = (await rpc(alex, 'menu.list')).body.result.items[0];
    const marked = await rpc(alex, 'training.flashcards.mark', { itemId: item.id, status: 'mastered' });
    assert.equal(marked.status, 200, JSON.stringify(marked.body));
    assert.ok(marked.body.result.mastered.includes(item.id));
    assert.ok(!(await rpc(other, 'training.flashcards.get')).body.result.mastered.includes(item.id), 'someone else’s cards are their own');
    assert.equal((await rpc(other, 'training.flashcards.get', { userId: marked.body.result.userId })).status, 403);
    // Saved in the database, not just in memory.
    const { rows } = await db.query(`SELECT data FROM ${db.S}.docs WHERE col = 'flashcardProgress' AND id = $1 AND NOT deleted`, [marked.body.result.userId]);
    assert.equal(rows[0]?.data?.items?.[item.id]?.status, 'mastered', 'stored in the database');
  } finally {
    server.close();
    if (PG) await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.close();
  }
});
