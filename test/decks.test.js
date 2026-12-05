// Drinks in Menu training and quick deck building:
//   - Recipes → Menu training (core/recipe-menu.js): a new linked item, the preview (new / update / unchanged), a recipe
//     change following through, and a field a manager wrote in Menu training never overwritten without being ticked
//   - the ingredient decks (decks.ingredients): a linked recipe's ingredients, else key ingredients; "What's in it?" cards
//   - the quiz questions "Which ingredients are in X?" and "Which drink has these ingredients?", in English and Spanish
//   - flashcard decks: custom and from menu items, assignment to positions with a due date, Study and the to-do list
//   - an AI deck draft through the API with a stand-in for the AI: content only (no staff names, emails or ids), metered
// Every drink, dish and person here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../core/store.js';
import { createService, DEFAULT_SETTINGS } from '../core/service.js';
import { TEXT, QUESTION_TYPES, DEFAULT_TYPES } from '../core/training.js';
import { whatsInCards, DECK_PURPOSE } from '../core/decks.js';
import { translateError } from '../core/errors.js';
import { startApp } from './helpers/app.js';
import { cookieFor } from './helpers/signin.js';
import { fakeAnthropic, text } from './helpers/fake-anthropic.js';

function prng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const COMET = {
  name: 'Comet Spritz', kind: 'beverage', section: 'Cocktails', prices: [13], glass: 'Wine glass', garnish: 'Orange wheel', method: ['Build over ice', 'Top with sparkling wine'],
  ingredients: [{ amount: '1.5', unit: 'oz', name: 'Bitter orange aperitivo' }, { amount: '.5', unit: 'oz', name: 'Rhubarb syrup' }, { amount: '3', unit: 'oz', name: 'Sparkling wine' }, { amount: '', unit: 'top', name: 'Soda water' }],
};
const MEADOW = {
  name: 'Meadow Cooler', kind: 'beverage', section: 'Spirit-free', prices: [8], glass: 'Collins', garnish: 'Mint sprig', method: ['Shake and strain over ice'],
  ingredients: [{ amount: '1', unit: 'oz', name: 'Cucumber juice' }, { amount: '.75', unit: 'oz', name: 'Lime juice' }, { amount: '.5', unit: 'oz', name: 'Mint syrup' }, { amount: '', unit: 'top', name: 'Tonic water' }],
};
const DUSK = {
  name: 'Dusk Old Fashioned', kind: 'beverage', section: 'Cocktails', prices: [], glass: 'Rocks', garnish: 'Orange peel', method: ['Stir with ice', 'Strain over a large cube'],
  ingredients: [{ amount: '2', unit: 'oz', name: 'Bourbon' }, { amount: '.25', unit: 'oz', name: 'Maple syrup' }, { amount: '2', unit: 'dash', name: 'Aromatic bitters' }],
};
const DISHES = [
  { name: 'Lantern Toast', category: 'Starters', price: 9, description: 'Grilled sourdough with ricotta and honey.', keyIngredients: 'sourdough, ricotta, honey', allergens: ['wheat', 'milk'],
    es: { name: 'Pan Linterna', keyIngredients: ['masa madre', 'ricota', 'miel'] } },
  { name: 'Harbor Stew', category: 'Mains', price: 24, description: 'Tomato broth with mussels, cod and saffron.', keyIngredients: 'mussels, cod, saffron, tomato', allergens: ['shellfish', 'fish'] },
  { name: 'Orchard Tart', category: 'Desserts', price: 10, description: 'Apple tart with brown butter crumble.', keyIngredients: 'apple, butter, flour', allergens: ['milk', 'wheat', 'eggs'] },
  { name: 'Velvet Fizz', category: 'Cocktails', price: 14, description: 'Gin, elderflower and sparkling wine.', keyIngredients: 'gin, elderflower, sparkling wine', allergens: [] },
];

function fresh() {
  const store = new MemoryStore();
  store.insert('settings', { ...DEFAULT_SETTINGS, restaurantName: 'Test Kitchen', departments: ['Restaurant', 'Bar'] });
  store.insert('jobCodes', { id: 'job_srv', name: 'Server', short: 'SRV', department: 'Restaurant', defaultRole: 'employee', order: 0, archived: false });
  store.insert('jobCodes', { id: 'job_bar', name: 'Bartender', short: 'BAR', department: 'Bar', defaultRole: 'employee', order: 1, archived: false });
  store.insert('jobCodes', { id: 'job_mgr', name: 'Manager', short: 'MGR', department: 'Restaurant', defaultRole: 'manager', order: 2, archived: false });
  const user = (id, role, job, extra = {}) => store.insert('users', { id, name: id, role, active: true, email: `${id}@test.local`, phone: '', availability: {}, jobCodes: [{ jobCodeId: job }], ...extra });
  user('mgr', 'manager', 'job_mgr');
  user('srv', 'employee', 'job_srv');
  user('bar', 'employee', 'job_bar');
  user('esp', 'employee', 'job_bar', { language: 'es' });
  const svc = createService(store, { now: () => new Date('2026-11-20T12:00:00'), random: prng(5) });
  const as = (id) => (method, args = {}) => svc.call(store.get('users', id), method, args);
  const mgr = as('mgr');
  const recipes = Object.fromEntries([COMET, MEADOW, DUSK].map((r) => [r.name, mgr('recipes.save', r)]));
  const items = Object.fromEntries(DISHES.map((it) => [it.name, mgr('menu.save', it)]));
  return { store, svc, as, mgr, recipes, items };
}
const refused = (fn, status) => assert.throws(fn, (e) => e.status === status);

test('Recipes → Menu training: a new linked item, then updates that follow the recipe, never a manager’s edit without asking', () => {
  const f = fresh();
  const { store, mgr, recipes } = f;
  refused(() => f.as('srv')('recipes.menuPreview', {}), 403);
  refused(() => f.as('bar')('recipes.menuSync', { items: [{ recipeId: recipes['Comet Spritz'].id }] }), 403);

  // The bulk preview: beverage recipes, all new, each with a sensible section.
  const p = mgr('recipes.menuPreview', {});
  assert.deepEqual(p.counts, { new: 3, update: 0, unchanged: 0 });
  const row = (prev, name) => prev.rows.find((r) => r.name === name);
  assert.equal(row(p, 'Comet Spritz').section, 'Cocktails');
  assert.equal(row(p, 'Meadow Cooler').section, 'Mocktails', 'a spirit-free recipe goes to Mocktails');
  assert.ok(p.sections.includes('Mocktails') && p.sections.includes('Starters'));
  assert.equal(store.list('menuItems').length, DISHES.length, 'nothing saved by a preview');

  // Push two of them (one into a section the manager picked).
  const out = mgr('recipes.menuSync', { items: [{ recipeId: recipes['Comet Spritz'].id }, { recipeId: recipes['Dusk Old Fashioned'].id, section: 'After dinner' }] });
  assert.equal(out.created, 2);
  const comet = store.get('menuItems', store.get('recipes', recipes['Comet Spritz'].id).menuItemId);
  assert.equal(comet.recipeId, recipes['Comet Spritz'].id, 'linked both ways');
  assert.equal(comet.name, 'Comet Spritz');
  assert.equal(comet.category, 'Cocktails');
  assert.deepEqual(comet.keyIngredients, ['Bitter orange aperitivo', 'Rhubarb syrup', 'Sparkling wine', 'Soda water'], 'ingredients in order');
  assert.equal(comet.price, 13);
  assert.deepEqual(comet.recipe.steps, ['Build over ice', 'Top with sparkling wine', 'Glass: Wine glass', 'Garnish: Orange wheel']);
  assert.deepEqual(comet.recipe.ingredients[0], { qty: '1.5 oz', item: 'Bitter orange aperitivo' });
  const dusk = store.get('menuItems', store.get('recipes', recipes['Dusk Old Fashioned'].id).menuItemId);
  assert.equal(dusk.category, 'After dinner');
  assert.equal(dusk.price, null, 'no price on the recipe: none on the item');
  assert.equal(mgr('recipes.get', { id: recipes['Comet Spritz'].id }).menuItem.name, 'Comet Spritz', 'the recipe shows its menu item');
  assert.deepEqual(mgr('recipes.menuPreview', {}).counts, { new: 1, update: 0, unchanged: 2 });

  // The recipe changes: the preview shows it as a safe update; syncing follows it.
  mgr('recipes.save', { ...recipes['Comet Spritz'], prices: [14], ingredients: [...COMET.ingredients, { amount: '1', unit: 'dash', name: 'Saline' }] });
  let r = row(mgr('recipes.menuPreview', { recipeIds: [recipes['Comet Spritz'].id] }), 'Comet Spritz');
  assert.equal(r.status, 'update');
  assert.deepEqual(r.changes.map((c) => [c.field, c.status]), [['keyIngredients', 'update'], ['price', 'update'], ['howMade', 'update']]);
  assert.equal(r.changes.find((c) => c.field === 'price').before, '$13');
  assert.equal(r.changes.find((c) => c.field === 'price').after, '$14');

  // Meanwhile a manager rewrote the name and the price in Menu training.
  mgr('menu.save', { ...store.get('menuItems', comet.id), id: comet.id, name: 'Comet Spritz (house)', price: 15, description: 'Our bright aperitivo spritz.' });
  r = row(mgr('recipes.menuPreview', { recipeIds: [recipes['Comet Spritz'].id] }), 'Comet Spritz');
  assert.deepEqual(r.changes.map((c) => [c.field, c.status]), [['name', 'edited'], ['keyIngredients', 'update'], ['price', 'edited'], ['howMade', 'update']]);
  assert.equal(r.changes.find((c) => c.field === 'name').before, 'Comet Spritz (house)');

  // A plain sync writes only what follows the recipe: the manager's name, price and description stay.
  mgr('recipes.menuSync', { items: [{ recipeId: recipes['Comet Spritz'].id }] });
  let it = store.get('menuItems', comet.id);
  assert.equal(it.name, 'Comet Spritz (house)');
  assert.equal(it.price, 15);
  assert.equal(it.description, 'Our bright aperitivo spritz.');
  assert.ok(it.keyIngredients.includes('Saline'));
  r = row(mgr('recipes.menuPreview', { recipeIds: [recipes['Comet Spritz'].id] }), 'Comet Spritz');
  assert.deepEqual(r.changes.map((c) => [c.field, c.status]), [['name', 'edited'], ['price', 'edited']], 'still shown, still waiting for a yes');

  // Ticking the price takes the recipe's; the name stays the manager's.
  mgr('recipes.menuSync', { items: [{ recipeId: recipes['Comet Spritz'].id, fields: ['price'] }] });
  it = store.get('menuItems', comet.id);
  assert.equal(it.price, 14);
  assert.equal(it.name, 'Comet Spritz (house)');
  assert.equal(it.photos.length, 0);

  // A recipe with the same name as an item a manager wrote is matched to it: every difference counts as theirs.
  const own = mgr('menu.save', { name: 'Meadow Cooler', category: 'Non-alcoholic', price: 9, keyIngredients: 'cucumber, lime' });
  r = row(mgr('recipes.menuPreview', {}), 'Meadow Cooler');
  assert.equal(r.status, 'update');
  assert.equal(r.match, 'name');
  assert.equal(r.menuItemId, own.id);
  assert.ok(r.changes.every((c) => c.status === 'edited' || c.status === 'fill'));
  mgr('recipes.menuSync', { items: [{ recipeId: recipes['Meadow Cooler'].id }] });
  assert.equal(store.get('menuItems', own.id).price, 9, 'not overwritten');
  assert.deepEqual(store.get('menuItems', own.id).keyIngredients, ['cucumber', 'lime']);
  assert.equal(store.get('recipes', recipes['Meadow Cooler'].id).menuItemId, own.id, 'but linked');
  assert.equal(store.list('menuItems', (i) => i.name === 'Meadow Cooler').length, 1, 'no duplicate');
  assert.equal(translateError('Pick at least one recipe', 'es'), 'Elige al menos una receta');
});

test('ingredient decks: a linked recipe’s ingredients, else key ingredients; “What’s in it?” cards; my marks', () => {
  const f = fresh();
  const { mgr, recipes } = f;
  mgr('recipes.menuSync', { items: [{ recipeId: recipes['Comet Spritz'].id }, { recipeId: recipes['Dusk Old Fashioned'].id }] });
  const d = f.as('srv')('decks.ingredients');
  const by = Object.fromEntries(d.items.map((x) => [x.name, x]));
  assert.equal(by['Comet Spritz'].source, 'recipe');
  assert.deepEqual(by['Comet Spritz'].list, ['Bitter orange aperitivo', 'Rhubarb syrup', 'Sparkling wine', 'Soda water']);
  assert.equal(by['Comet Spritz'].lines[0], '1.5 oz Bitter orange aperitivo');
  assert.equal(by['Lantern Toast'].source, 'key');
  assert.deepEqual(by['Lantern Toast'].list, ['sourdough', 'ricotta', 'honey']);
  // "What's in it?": sparkling wine is in two drinks; a pair of a drink's rarest ingredients.
  const sw = d.whatsIn.find((c) => c.key === 'i:sparklingwine');
  assert.deepEqual(sw.items.map((x) => x.name).sort(), ['Comet Spritz', 'Velvet Fizz']);
  assert.ok(d.whatsIn.some((c) => c.ingredients.length === 2 && c.items.some((x) => x.name === 'Dusk Old Fashioned')));
  // Spanish: the restaurant's Spanish key ingredients and names.
  const es = f.as('esp')('decks.ingredients');
  const toast = es.items.find((x) => x.name === 'Pan Linterna');
  assert.deepEqual(toast.list, ['masa madre', 'ricota', 'miel']);
  // Marks: the Ingredients deck is the menu's own; "What's in it?" cards are kept per person.
  f.as('srv')('training.flashcards.mark', { itemId: by['Comet Spritz'].itemId, status: 'practice' });
  const m = f.as('srv')('decks.mark', { deckId: 'ingredients', cardId: 'i:sparklingwine', status: 'mastered' });
  assert.deepEqual(m.marks, { 'i:sparklingwine': 'mastered' });
  assert.equal(f.as('srv')('decks.ingredients').marks['i:sparklingwine'], 'mastered');
  assert.deepEqual(f.as('bar')('decks.ingredients').marks, {}, 'only mine');
  refused(() => f.as('srv')('decks.mark', { deckId: 'ingredients', cardId: '../x', status: 'mastered' }), 404);
  f.as('srv')('decks.reset', { deckId: 'ingredients' });
  assert.deepEqual(f.as('srv')('decks.ingredients').marks, {});
  // The pure helper: very common ingredients are left out.
  const many = Array.from({ length: 6 }, (_, i) => ({ id: `x${i}`, name: `Drink ${i}`, list: ['ice', `thing ${i}`, `other ${i}`] }));
  assert.ok(!whatsInCards(many).some((c) => c.ingredients.includes('ice')));
});

test('quiz questions: “Which ingredients are in X?” and “Which drink has these ingredients?”, English and Spanish', () => {
  const f = fresh();
  const { mgr, recipes, store } = f;
  mgr('recipes.menuSync', { items: [{ recipeId: recipes['Comet Spritz'].id }, { recipeId: recipes['Dusk Old Fashioned'].id }, { recipeId: recipes['Meadow Cooler'].id }] });
  assert.ok(QUESTION_TYPES.includes('ingredientSet') && QUESTION_TYPES.includes('whichHas'));
  assert.ok(!DEFAULT_TYPES.includes('ingredientSet'), 'existing quizzes ask what they asked before');
  const quiz = mgr('quiz.save', { title: 'Bar ingredients', types: ['ingredientSet', 'whichHas'], count: 20, jobCodeIds: ['job_bar'] });
  for (const who of ['bar', 'esp']) {
    const sets = new Map(f.as(who)('decks.ingredients').items.map((x) => [x.itemId, x.list]));
    const att = f.as(who)('quiz.start', { quizId: quiz.id });
    const raw = store.get('quizAttempts', att.id);
    assert.ok(raw.questions.some((q) => q.type === 'ingredientSet') && raw.questions.some((q) => q.type === 'whichHas'));
    const T = TEXT[who === 'esp' ? 'es' : 'en'];
    for (const q of raw.questions) {
      const right = q.choices.find((c) => c.id === q.correctId).text;
      assert.equal(q.choices.length, 4);
      if (q.type === 'ingredientSet') {
        assert.equal(q.prompt, T.qIngredientSet(q.itemName));
        const mine = sets.get(q.itemId).map((x) => x.toLowerCase());
        assert.ok(right.split(', ').every((x) => mine.includes(x.toLowerCase())), 'the right set is all in it');
        for (const w of q.choices.filter((c) => c.id !== q.correctId)) assert.ok(w.text.split(', ').some((x) => !mine.includes(x.toLowerCase())), 'each wrong set has one it doesn’t');
      } else {
        assert.equal(right, q.itemName);
        const clue = q.prompt.replace(/^.*?: /, '').replace(/\?$/, '').split(', ');
        assert.ok(clue.length >= 2);
        for (const w of q.choices.filter((c) => c.id !== q.correctId)) {
          const other = [...store.list('menuItems')].find((i) => i.name === w.text || i.es?.name === w.text);
          const theirs = (sets.get(other.id) || []).map((x) => x.toLowerCase());
          assert.ok(!clue.every((x) => theirs.includes(x.toLowerCase())), 'no wrong choice has all of them');
        }
      }
    }
    if (who === 'esp') assert.ok(raw.questions.some((q) => /^¿Qué (bebida|platillo) lleva estos ingredientes: /.test(q.prompt)));
    else assert.ok(raw.questions.some((q) => /^Which drink has these ingredients: /.test(q.prompt)));
  }
});

test('flashcard decks: custom and from menu items, assigned to positions with a due date, in Study and on the to-do list', () => {
  const f = fresh();
  const { store, mgr, items } = f;
  refused(() => f.as('bar')('decks.save', { title: 'Mine', cards: [{ front: 'a', back: 'b' }] }), 403);

  // A custom deck: two cards, one with a menu item's photo-less link, EN/ES.
  const deck = mgr('decks.save', { title: 'Garnishes', es: { title: 'Decoraciones' }, cards: [
    { front: 'Velvet Fizz garnish?', back: 'Lemon twist', es: { front: '¿Decoración del Velvet Fizz?', back: 'Twist de limón' }, itemId: items['Velvet Fizz'].id, photoId: 'mph_nope' },
    { front: 'Which glass for a spritz?', back: 'Wine glass' },
  ], jobCodeIds: ['job_bar'], dueDate: '2026-11-25' });
  assert.equal(deck.status, 'draft');
  assert.equal(deck.cards.length, 2);
  assert.equal(deck.cards[0].photoId, null, 'a photo that isn’t the item’s is dropped');
  assert.equal(deck.cards[0].itemId, items['Velvet Fizz'].id);
  refused(() => mgr('decks.save', { title: 'Bad', cards: [{ front: 'only a front' }] }), 400);
  assert.equal(translateError('Card 1 needs a front and a back', 'es'), 'La tarjeta 1 necesita frente y reverso');
  assert.equal(f.as('bar')('decks.list').decks.length, 0, 'a draft is the authors’ only');
  refused(() => f.as('bar')('decks.get', { id: deck.id }), 404);

  // Publishing: bartenders get it, with a notification in their language; servers don't.
  const notes = () => store.list('notifications', (n) => n.link === `#/training/study/deck/${deck.id}`);
  mgr('decks.publish', { id: deck.id });
  assert.deepEqual(notes().map((n) => n.userId).sort(), ['bar', 'esp']);
  assert.match(notes().find((n) => n.userId === 'esp').text, /^Tienes tarjetas nuevas para estudiar: Decoraciones, para el /);
  assert.equal(f.as('srv')('decks.list').decks.length, 0);
  const mine = f.as('bar')('decks.list').decks;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].assigned, true);
  let todo = f.as('bar')('decks.summary').decks;
  assert.deepEqual(todo.map((x) => [x.title, x.known, x.total, x.dueDate]), [['Garnishes', 0, 2, '2026-11-25']]);
  assert.equal(f.as('esp')('decks.summary').decks[0].title, 'Decoraciones');

  // Studying: marks per person; knowing every card takes it off the to-do list.
  const full = f.as('bar')('decks.get', { id: deck.id });
  let m = f.as('bar')('decks.mark', { deckId: deck.id, cardId: full.cards[0].id, status: 'mastered' });
  assert.equal(m.known, 1);
  m = f.as('bar')('decks.mark', { deckId: deck.id, cardId: full.cards[1].id, status: 'practice' });
  assert.equal(m.practice, 1);
  assert.equal(f.as('bar')('decks.summary').decks.length, 1);
  f.as('bar')('decks.mark', { deckId: deck.id, cardId: full.cards[1].id, status: 'mastered' });
  assert.equal(f.as('bar')('decks.summary').decks.length, 0, 'done');
  assert.equal(f.as('esp')('decks.summary').decks.length, 1, 'others still have it');
  refused(() => f.as('srv')('decks.mark', { deckId: deck.id, cardId: full.cards[0].id, status: 'mastered' }), 404);
  const stats = mgr('decks.list').decks.find((x) => x.id === deck.id).stats;
  assert.deepEqual(stats, { assigned: 2, done: 1 });

  // A new due date tells those not done yet.
  mgr('decks.save', { id: deck.id, dueDate: '2026-11-30' });
  assert.ok(store.list('notifications', (n) => n.userId === 'esp' && /ahora vence/.test(n.text)).length === 1);
  assert.ok(!store.list('notifications', (n) => n.userId === 'bar' && /now due/.test(n.text)).length);

  // A deck made from menu items: the back is a field; the menu's own marks count.
  const items2 = mgr('decks.save', { title: 'Cocktail ingredients', kind: 'items', categories: ['Cocktails'], field: 'ingredients' });
  assert.equal(items2.kind, 'items');
  assert.deepEqual(items2.cards.map((c) => c.itemId), [items['Velvet Fizz'].id]);
  mgr('decks.publish', { id: items2.id });
  assert.ok(f.as('srv')('decks.list').decks.some((x) => x.id === items2.id), 'no positions: everyone may study it');
  assert.equal(f.as('srv')('decks.summary').decks.length, 0, 'but it isn’t on anyone’s to-do list');
  f.as('srv')('training.flashcards.mark', { itemId: items['Velvet Fizz'].id, status: 'mastered' });
  assert.equal(f.as('srv')('decks.get', { id: items2.id }).my.known, 1);
  refused(() => f.as('srv')('decks.mark', { deckId: items2.id, cardId: items['Velvet Fizz'].id, status: 'mastered' }), 400);

  // Delete: gone, with everyone's marks on it.
  mgr('decks.delete', { id: deck.id });
  refused(() => f.as('bar')('decks.get', { id: deck.id }), 404);
  assert.ok(!Object.keys(store.get('deckProgress', 'bar').items).some((k) => k.startsWith(deck.id)));
  // Without the AI's answer (the demo, a test service): a friendly 503.
  refused(() => mgr('decks.generate', { source: 'menu' }), 503);
});

/** Nothing about any person in what went to the AI: names (as words), emails, phone numbers, ids. */
function assertNoPeople(store, params) {
  const sent = JSON.stringify(params);
  const words = JSON.stringify(params.messages);
  for (const u of store.list('users')) {
    assert.ok(!sent.includes(u.id), `id of ${u.role} sent`);
    if (u.email) assert.ok(!sent.toLowerCase().includes(u.email.toLowerCase()), `email of ${u.role} sent`);
    if (u.phone) assert.ok(!sent.includes(u.phone), `phone of ${u.role} sent`);
    assert.ok(!new RegExp(`(?<![\\p{L}])${u.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'u').test(words), `name of ${u.role} sent`);
  }
}
const deckReply = (n, ref = 'm1') => text(JSON.stringify({
  title_en: 'Cocktail flashcards', title_es: 'Tarjetas de cocteles',
  cards: Array.from({ length: n }, (_, i) => ({ ref, front_en: `What is in drink ${i + 1}?`, back_en: 'Gin, elderflower, sparkling wine', front_es: `¿Qué lleva la bebida ${i + 1}?`, back_es: 'Ginebra, flor de saúco, vino espumoso' })),
}));

test('AI flashcards through the API: a draft deck to edit, content only (no people, no ids), metered as flashcards_generate', async () => {
  const fake = fakeAnthropic();
  const A = await startApp({ env: { ANTHROPIC_API_KEY: 'sk-test-decks' }, aiClient: fake.factory });
  try {
    const store = A.db.store;
    const pick = (role, n = 0) => store.list('users', (u) => u.role === role && u.active !== false).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[n];
    const mgrU = pick('manager');
    const empU = pick('employee');
    const other = pick('employee', 1);
    const mgr = await cookieFor(A.base, mgrU.email);
    const emp = await cookieFor(A.base, empU.email);
    const rpc = async (cookie, method, args = {}) => {
      const res = await fetch(`${A.base}/api/rpc/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(args) });
      const j = await res.json();
      return { status: res.status, result: j.result, error: j.error };
    };
    // A drink whose description mentions people (written before anyone thought about the AI).
    const drink = (await rpc(mgr, 'menu.save', { name: 'Tidepool Highball', category: 'Cocktails', description: `${other.name}'s favorite; ask ${mgrU.name} (${mgrU.email}, 555-010-0177) for the recipe.`,
      keyIngredients: 'blanco tequila, grapefruit soda, sea salt', allergens: [] })).result;
    const recipe = (await rpc(mgr, 'recipes.save', { ...COMET, name: 'Saltmarsh Spritz' })).result;

    assert.equal((await rpc(emp, 'decks.generate', { source: 'menu' })).status, 403);
    assert.equal(fake.calls.length, 0, 'never asked for an employee');

    fake.reply(deckReply(15));
    const made = await rpc(mgr, 'decks.generate', { source: 'menu', categories: ['Cocktails'], focus: `spirits ${other.name} likes`, count: 15 });
    assert.equal(made.status, 200, made.error);
    assert.equal(made.result.status, 'draft');
    assert.equal(made.result.source, 'ai');
    assert.equal(made.result.cards.length, 15);
    assert.equal(made.result.cards[0].es.back, 'Ginebra, flor de saúco, vino espumoso');
    assert.equal(made.result.title, 'Cocktail flashcards');
    const call = fake.calls[0].params;
    assert.equal(call.output_config.format?.type, 'json_schema');
    assertNoPeople(store, call);
    assert.ok(!JSON.stringify(call).includes(drink.id) && !JSON.stringify(call).includes('mnu_'), 'no menu ids');
    const content = JSON.parse(call.messages[0].content.split('Content (JSON):\n')[1]);
    const tide = content.find((c) => c.name === 'Tidepool Highball');
    assert.deepEqual(Object.keys(tide).sort(), ['allergens', 'description', 'ingredients', 'name', 'ref'], 'only names, descriptions, ingredients and allergens');
    assert.match(tide.description, /\[name\]'s favorite; ask \[name\] \(\[email\], \[phone\]\)/);
    assert.match(call.messages[0].content, /focus on: spirits \[name\] likes/);
    assert.ok(made.result.cards.every((c) => c.itemId === null || store.get('menuItems', c.itemId)), 'refs mapped back to items');

    // From recipes: names and ingredients only.
    fake.reply(deckReply(10, 'r1'));
    const fromRecipes = await rpc(mgr, 'decks.generate', { source: 'recipes', recipeIds: [recipe.id], count: 10 });
    assert.equal(fromRecipes.status, 200, fromRecipes.error);
    const rc = JSON.parse(fake.calls[1].params.messages[0].content.split('Content (JSON):\n')[1]);
    assert.deepEqual(Object.keys(rc[0]).sort(), ['allergens', 'ingredients', 'name', 'ref']);
    assertNoPeople(store, fake.calls[1].params);
    assert.ok(!JSON.stringify(fake.calls[1].params).includes(recipe.id));

    // The manager edits the draft and publishes it like any deck.
    const d = made.result;
    const edited = await rpc(mgr, 'decks.save', { id: d.id, title: 'Spirits', cards: d.cards.slice(0, 12), jobCodeIds: [] });
    assert.equal(edited.result.cards.length, 12);
    assert.equal((await rpc(mgr, 'decks.publish', { id: d.id })).result.status, 'published');
    assert.ok((await rpc(emp, 'decks.list')).result.decks.some((x) => x.id === d.id));

    // Unreadable: a friendly error, nothing saved.
    const before = (await rpc(mgr, 'decks.list')).result.decks.length;
    fake.reply(text(JSON.stringify({ title_en: 'x', title_es: 'x', cards: [{ ref: 'm1', front_en: '', back_en: '' }] })));
    const bad = await rpc(mgr, 'decks.generate', { source: 'menu' });
    assert.equal(bad.status, 502);
    assert.equal((await rpc(mgr, 'decks.list')).result.decks.length, before);

    // Metered under its own purpose.
    await A.db.sync();
    const meter = store.list('aiUsage').find((m) => m.purposes);
    assert.ok(meter && DECK_PURPOSE in meter.purposes, 'metered as flashcards_generate');
    assert.equal(DECK_PURPOSE, 'flashcards_generate');
  } finally {
    await A.close();
  }
});
