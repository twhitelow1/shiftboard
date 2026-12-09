// Bar training (core/bar-training.js, core/spec-quiz.js): amounts and tolerant answers, spec cards, "Served at" per bar,
// the auto decks, the auto fill-in-the-blank quizzes graded on the server, the bar's printed recipe sheet
// (core/recipe-import.js), the AI prompt's format rules and the import_recipes connector tool. Every drink, room and
// brand here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MemoryStore } from '../core/store.js';
import { createService } from '../core/service.js';
import {
  readAmount, sameBarAmount, fmtAmount, sameText, acceptedTexts, methodVerb, nearAmounts, specLineText, specOf, specFromItem, specQuestions, gradeSpec,
} from '../core/spec-quiz.js';
import { servedAtBar } from '../core/bar-training.js';
import { readRecipeDoc, parseIngredientLine, splitColumns } from '../core/recipe-import.js';
import { systemPrompt, RECIPE_SHEET_RULES, recordsFromReply } from '../server/import-routes.js';
import { toolByName, runTool, createToolContext, READ, WRITE } from '../server/tools/index.js';

const NOW = new Date(2026, 10, 3, 12);
const ROOMS = ['Lobby Bar', 'Garden Bar', 'Dining Room'];
const ing = (amount, unit, name, note = '') => ({ amount, unit, name, note });

/** A small invented restaurant: a manager, a bartender, a server; three rooms. */
function world({ lang = 'en' } = {}) {
  const store = new MemoryStore();
  store.insert('settings', { id: 'settings', areas: ROOMS, departments: ['Bar', 'Floor'] });
  store.insert('jobCodes', { id: 'job_bar', name: 'Bartender', department: 'Bar', order: 1 });
  store.insert('jobCodes', { id: 'job_srv', name: 'Server', department: 'Floor', order: 2 });
  const person = (id, role, job, extra = {}) => store.insert('users', { id, name: id, role, order: 1, email: `${id}@test.local`, jobCodes: job ? [{ jobCodeId: job }] : [], active: true, availability: {}, ...extra });
  person('mgr', 'manager', null);
  person('bart', 'employee', 'job_bar', { language: lang });
  person('srv', 'employee', 'job_srv');
  const svc = createService(store, { now: () => NOW, random: () => 0.3 });
  const call = (id, m, a = {}) => svc.call(store.get('users', id), m, a);
  const recipe = (o) => call('mgr', 'recipes.save', { kind: 'beverage', section: 'Cocktails', ...o });
  const lantern = recipe({ name: 'Lantern Smash', glass: 'Rocks, large cube', garnish: 'Orange peel', method: ['Muddle the mint.', 'Shake and strain over a large cube.'],
    ingredients: [ing('1 1/2', 'oz', 'Dry gin'), ing('.5', 'oz', 'Pear liqueur'), ing('.75', 'oz', 'Fresh lime juice'), ing('.5', 'oz', 'Honey syrup'), ing('5', 'leaves', 'Mint', 'muddled')] });
  const fern = recipe({ name: 'Silver Fern', glass: 'Coupe', garnish: 'Lemon twist', method: ['Stir with ice and strain.'],
    ingredients: [ing('2', 'oz', 'Rye'), ing('.25', 'oz', 'Herbal liqueur'), ing('2', 'dash', 'Aromatic bitters')] });
  const garden = recipe({ name: 'Garden Fizz', section: 'Spirit-free', glass: 'Collins', garnish: 'Cucumber ribbon', method: ['Build over ice and top with soda.'],
    ingredients: [ing('1', 'oz', 'Cucumber cordial'), ing('.75', 'oz', 'Lemon juice'), ing('', 'top', 'Soda water')] });
  // A dish on the menu, and the fern on the menu (linked) with its own photo-less item.
  const dish = call('mgr', 'menu.save', { name: 'Charred Carrots', category: 'Starters', description: 'Carrots, whipped feta, dukkah.', keyIngredients: ['carrot', 'feta'] });
  const fernItem = call('mgr', 'menu.save', { name: 'Silver Fern', category: 'Cocktails', description: 'Rye, herbs, bitters.' });
  store.update('menuItems', fernItem.id, { recipeId: fern.id });
  store.update('recipes', fern.id, { menuItemId: fernItem.id });
  return { store, svc, call, lantern, fern, garden, dish, fernItem };
}

// ---------------------------------------------------------------- amounts and text

test('amounts: .5 = 0.5 = 1/2 = ½, 1 1/2 = 1½ = 1.5, with or without oz; formatted like a spec', () => {
  for (const [a, n] of [['.5', 0.5], ['0.5', 0.5], ['1/2', 0.5], ['½', 0.5], ['1 1/2', 1.5], ['1½', 1.5], ['1-1/2', 1.5], ['1.5 oz', 1.5], ['3/4 oz', 0.75], ['.25', 0.25], ['1/4', 0.25], ['2', 2], ['0,75', 0.75], ['1 ½ oz', 1.5]]) {
    assert.equal(readAmount(a), n, a);
  }
  assert.equal(readAmount('two'), null);
  assert.equal(readAmount('1.5 2'), null);
  assert.ok(sameBarAmount('3/4', '.75') && sameBarAmount('0.75 oz', '.75') && sameBarAmount('1½', '1 1/2') && sameBarAmount('1/2', '.5'));
  assert.ok(!sameBarAmount('1', '.75') && !sameBarAmount('', '.5'));
  assert.deepEqual(['1 1/2', '0.5', '.75', '2', '0.25', '1/3'].map(fmtAmount), ['1.5', '.5', '.75', '2', '.25', '1/3']);
  assert.equal(specLineText({ amount: '1 1/2', unit: 'oz', name: 'Dry gin' }), '1.5 oz Dry gin');
  assert.equal(specLineText({ amount: '5', unit: 'leaves', name: 'Mint', note: 'muddled' }), '5 leaves Mint, muddled');
  assert.deepEqual(nearAmounts('1.5', 'oz'), ['1.25', '1.75', '1']);
  assert.ok(!nearAmounts('.75', 'oz').includes('.75'));
  assert.deepEqual(nearAmounts('2', 'dash').sort(), ['1', '3', '4']);
});

test('tolerant text: case, accents, plurals, filler words, one typo on long words only', () => {
  assert.ok(sameText('pear liqueur', 'Pear Liqueur'));
  assert.ok(sameText('lime juice', 'Fresh lime juice'));
  assert.ok(sameText('Pear liqeur', 'Pear liqueur'), 'one letter off on a long word');
  assert.ok(sameText('limes', 'lime'), 'plural');
  assert.ok(sameText('rocks glass', 'Rocks'));
  assert.ok(!sameText('rye', 'rum'), 'short words need to be exact');
  assert.ok(!sameText('pear liqueor x', 'Pear liqueur'));
  assert.ok(sameText('Limón', 'limon'));
  assert.deepEqual(acceptedTexts('Rocks, large cube'), ['Rocks, large cube', 'Rocks']);
  assert.ok(acceptedTexts('Lemon twist or orange peel').includes('orange peel'));
  assert.equal(methodVerb(['Muddle the mint.', 'Shake and strain over a large cube.']), 'shake');
  assert.equal(methodVerb(['Build in a mug over ice.', 'Top with soda and stir once.']), 'build');
  assert.equal(methodVerb(['Garnish and serve.']), null);
});

test('spec cards: bar order, a menu item\'s own "How it\'s made" too', () => {
  const { lantern } = world();
  const s = specOf(lantern);
  assert.deepEqual(s.lines.map(specLineText), ['1.5 oz Dry gin', '.5 oz Pear liqueur', '.75 oz Fresh lime juice', '.5 oz Honey syrup', '5 leaves Mint, muddled']);
  assert.equal(s.glass, 'Rocks, large cube');
  const it = specFromItem({ ingredients: [{ qty: '2 oz', item: 'vodka' }, { qty: '0.75 oz', item: 'lime juice' }], steps: ['Build in a mug.', 'Glass: Copper mug', 'Garnish: Lime wheel'] });
  assert.deepEqual([it.glass, it.garnish, it.method], ['Copper mug', 'Lime wheel', ['Build in a mug.']]);
  assert.deepEqual(it.lines.map(specLineText), ['2 oz vodka', '.75 oz lime juice']);
});

// ---------------------------------------------------------------- questions and grading

test('blanks per type: amount, ingredient, glass, garnish, method; typed and multiple choice; quantities / ingredients / mixed', () => {
  const { lantern, fern, garden } = world();
  const specs = [lantern, fern, garden].map((r) => ({ key: `r:${r.id}`, name: r.name, recipeId: r.id, ...specOf(r) }));
  const one = (opts) => specQuestions(specs.slice(0, 1), { random: () => 0.9, ...opts }).map((x) => x.q);
  const typed = one({ mode: 'typed', blank: 'mixed' });
  const byType = (t) => typed.filter((q) => q.type === t);
  assert.equal(byType('specAmount')[0].prompt, 'Lantern Smash: ___ oz Dry gin');
  assert.equal(byType('specAmount')[0].input, 'amount');
  assert.equal(byType('specIngredient')[0].prompt, 'Lantern Smash: 1.5 oz ___');
  assert.ok(byType('specGlass').length && byType('specGarnish').length && byType('specMethod').length);
  assert.equal(byType('specMethod')[0].accept.method, 'shake');
  // Quantities only / ingredients only.
  assert.equal(one({ mode: 'typed', blank: 'amounts' }).filter((q) => q.type === 'specIngredient').length, 0);
  assert.equal(one({ mode: 'typed', blank: 'ingredients' }).filter((q) => q.type === 'specAmount').length, 0);
  // Glass / garnish / method can be switched off.
  assert.deepEqual([...new Set(one({ mode: 'typed', blank: 'amounts', types: ['specAmount', 'specIngredient'] }).map((q) => q.type))], ['specAmount']);
  // Multiple choice: the right one first here, plausible bar amounts around it.
  const mc = specQuestions(specs, { mode: 'choice', blank: 'amounts', random: () => 0.9 }).map((x) => x.q);
  const gin = mc.find((q) => q.prompt === 'Lantern Smash: ___ oz Dry gin');
  assert.equal(gin.choices[0], '1.5 oz');
  assert.ok(gin.choices.slice(1).every((c) => /^(1\.25|1\.75|1|2) oz$/.test(c)), gin.choices.join());
  const glass = mc.find((q) => q.type === 'specGlass' && q.itemName === 'Silver Fern');
  assert.equal(glass.choices[0], 'Coupe');
  assert.equal(new Set(glass.choices).size, glass.choices.length);
  // Two lines with the same amount: either name is right for "½ oz ___".
  const half = one({ mode: 'typed', blank: 'ingredients' }).find((q) => q.prompt === 'Lantern Smash: .5 oz ___');
  assert.ok(gradeSpec(half, 'honey syrup').ok && gradeSpec(half, 'pear liqueur').ok && !gradeSpec(half, 'gin').ok);
  // Full spec: every amount blank, or every name blank, graded per line.
  const [fullA] = specQuestions(specs.slice(0, 1), { mode: 'full', blank: 'amounts' }).map((x) => x.q);
  assert.ok(fullA.lines.every((l) => l.blank && l.field === 'amount'));
  const ids = fullA.lines.map((l) => l.id);
  const g = gradeSpec(fullA, { [ids[0]]: '1 1/2', [ids[1]]: '1/2', [ids[2]]: '3/4', [ids[3]]: '.5 oz', [ids[4]]: '4' });
  assert.deepEqual(g.lineResults.map((x) => x.correct), [true, true, true, true, false]);
  assert.equal(g.ok, false);
  const [fullN] = specQuestions(specs.slice(0, 1), { mode: 'full', blank: 'ingredients' }).map((x) => x.q);
  assert.ok(fullN.lines.every((l) => l.field === 'name'));
  assert.equal(fullN.prompt, 'Lantern Smash: fill in every ingredient');
  assert.ok(gradeSpec(fullN, Object.fromEntries(fullN.lines.map((l) => [l.id, l.name.toLowerCase()]))).ok);
  // Typed grading: with or without the unit, 1 typo on long words.
  const amt = byType('specAmount')[0];
  assert.ok(gradeSpec(amt, '1 1/2').ok && gradeSpec(amt, '1½ oz').ok && !gradeSpec(amt, '2').ok);
  assert.ok(gradeSpec(byType('specGlass')[0], 'rocks').ok);
  assert.ok(gradeSpec(byType('specGarnish')[0], 'orange peels').ok);
  assert.ok(gradeSpec(byType('specMethod')[0], 'shaken').ok && !gradeSpec(byType('specMethod')[0], 'stir').ok);
});

test('Spanish: the questions the app writes are in Spanish; ingredient names stay as entered', () => {
  const { lantern } = world();
  const specs = [{ key: 'r:x', name: lantern.name, ...specOf(lantern) }];
  const qs = specQuestions(specs, { mode: 'typed', blank: 'mixed', lang: 'es', random: () => 0.9 }).map((x) => x.q);
  assert.equal(qs.find((q) => q.type === 'specGlass').prompt, 'Lantern Smash: ¿qué vaso?');
  assert.equal(qs.find((q) => q.type === 'specGarnish').prompt, 'Lantern Smash: ¿cuál es la guarnición?');
  assert.equal(qs.find((q) => q.type === 'specMethod').rightText, 'Agitar');
  assert.ok(gradeSpec(qs.find((q) => q.type === 'specMethod'), 'agitar').ok);
  assert.equal(qs.find((q) => q.type === 'specAmount').prompt, 'Lantern Smash: ___ oz Dry gin');
  const [full] = specQuestions(specs, { mode: 'full', lang: 'es' }).map((x) => x.q);
  assert.equal(full.prompt, 'Lantern Smash: completa todas las medidas');
});

// ---------------------------------------------------------------- bars, decks, quizzes through the service

test('"Served at": per bar, unassigned = all bars, recipe and menu item kept in step, rooms checked, editors only', () => {
  const { call, store, lantern, fern, fernItem } = world();
  assert.deepEqual(call('srv', 'bars.get').bars, [], 'no bars until something names one');
  assert.throws(() => call('srv', 'bars.assign', { recipeIds: [lantern.id], rooms: ['Lobby Bar'] }), (e) => e.status === 403);
  assert.throws(() => call('mgr', 'bars.assign', { recipeIds: [lantern.id], rooms: ['Nowhere Bar'] }), (e) => e.status === 400 && /no room called/.test(e.message));
  call('mgr', 'bars.assign', { recipeIds: [lantern.id], rooms: ['lobby bar'] });
  call('mgr', 'bars.assign', { recipeIds: [fern.id], rooms: ['Garden Bar', 'Lobby Bar'] });
  assert.deepEqual(store.get('menuItems', fernItem.id).servedAt, ['Lobby Bar', 'Garden Bar'], 'the linked menu item follows, in the rooms\' order');
  call('mgr', 'bars.assign', { itemIds: [fernItem.id], rooms: ['Garden Bar'], mode: 'remove' });
  assert.deepEqual(store.get('recipes', fern.id).servedAt, ['Lobby Bar'], 'and the other way round');
  const b = call('srv', 'bars.get');
  assert.deepEqual(b.bars, ['Lobby Bar']);
  assert.equal(servedAtBar([], 'Garden Bar'), true, 'nothing listed: served everywhere');
  assert.equal(servedAtBar(['Lobby Bar'], 'Garden Bar'), false);
});

test('auto decks: Food, Cocktails, Mocktails and per bar, live, empty ones hidden; spec cards for recipe readers; managers can hide one', () => {
  const { call, store, lantern, fern, garden, dish } = world();
  call('mgr', 'bars.assign', { recipeIds: [lantern.id], rooms: ['Lobby Bar'] });
  call('mgr', 'bars.assign', { recipeIds: [garden.id], rooms: ['Garden Bar'] });
  const all = call('bart', 'study.auto');
  const ids = all.decks.map((d) => d.id);
  assert.deepEqual(ids, ['food', 'cocktails', 'mocktails', 'bar:Lobby Bar:cocktails', 'bar:Garden Bar:cocktails', 'bar:Garden Bar:mocktails']);
  assert.ok(!ids.includes('bar:Lobby Bar:mocktails'), 'empty decks are left out');
  const lobby = call('bart', 'study.autoDeck', { id: 'bar:Lobby Bar:cocktails' });
  assert.deepEqual(lobby.cards.map((c) => c.name).sort(), ['Lantern Smash', 'Silver Fern'], 'the fern is unassigned, so it is at every bar');
  const card = lobby.cards.find((c) => c.name === 'Lantern Smash');
  assert.deepEqual(card.spec.lines.map((l) => l.amount), ['1.5', '.5', '.75', '.5', '5']);
  assert.equal(card.spec.garnish, 'Orange peel');
  assert.deepEqual(call('bart', 'study.autoDeck', { id: 'food' }).cards.map((c) => c.itemId), [dish.id]);
  assert.deepEqual(call('bart', 'study.autoDeck', { id: 'mocktails' }).cards.map((c) => c.name), ['Garden Fizz']);
  // Live: a new recipe shows up at once.
  call('mgr', 'recipes.save', { name: 'Ember Sour', kind: 'beverage', section: 'Cocktails', ingredients: [ing('2', 'oz', 'Smoked whiskey')], glass: 'Coupe' });
  assert.equal(call('bart', 'study.auto').decks.find((d) => d.id === 'cocktails').cards, 3);
  // The bar filter: food filtered too; per-bar decks for that bar.
  assert.deepEqual(call('bart', 'study.auto', { bar: 'Garden Bar' }).decks.map((d) => d.id), ['bar:Garden Bar:food', 'bar:Garden Bar:cocktails', 'bar:Garden Bar:mocktails']);
  // Marks on spec cards, separate from the menu's.
  call('bart', 'study.mark', { key: card.key, status: 'mastered' });
  assert.equal(call('bart', 'study.autoDeck', { id: 'bar:Lobby Bar:cocktails' }).cards.find((c) => c.key === card.key).status, 'mastered');
  assert.equal(call('bart', 'study.auto').decks.find((d) => d.id === 'bar:Lobby Bar:cocktails').known, 1);
  // Without the Recipes feature, no specs: only the menu's own cards remain.
  store.update('settings', 'settings', { roleFeatures: { employee: { recipes: false } } });
  const noSpec = call('srv', 'study.autoDeck', { id: 'cocktails' });
  assert.ok(noSpec.cards.every((c) => !c.spec || c.spec.source === 'item'));
  assert.ok(!noSpec.cards.some((c) => c.name === 'Lantern Smash'), 'a recipe-only drink has no card without its spec');
  store.update('settings', 'settings', { roleFeatures: {} });
  // Hide for the restaurant.
  assert.throws(() => call('bart', 'study.autoHide', { id: 'mocktails', hidden: true }), (e) => e.status === 403);
  call('mgr', 'study.autoHide', { id: 'mocktails', hidden: true });
  assert.ok(!call('bart', 'study.auto').decks.some((d) => d.id === 'mocktails'));
  assert.ok(call('mgr', 'study.auto').decks.find((d) => d.id === 'mocktails').hidden, 'managers still see it, to show it again');
  assert.throws(() => call('bart', 'study.autoDeck', { id: 'mocktails' }), (e) => e.status === 404);
  void fern;
});

test('auto quizzes: listed per bar, typed and multiple choice graded on the server, answers never sent before answering', () => {
  const { call, store, lantern } = world();
  call('mgr', 'bars.assign', { recipeIds: [lantern.id], rooms: ['Lobby Bar'] });
  const list = call('bart', 'quiz.auto.list');
  assert.deepEqual(list.quizzes.map((q) => q.id), ['menu:food', 'menu:cocktails', 'menu:bar:Lobby Bar', 'spec', 'spec:bar:Lobby Bar']);
  assert.deepEqual(list.blanks, ['amounts', 'ingredients', 'mixed']);
  const att = call('bart', 'quiz.auto.start', { id: 'spec:bar:Lobby Bar', mode: 'typed', blank: 'amounts', extras: { glass: false, garnish: false, method: false } });
  assert.ok(att.questions.length > 0 && att.questions.every((q) => q.type === 'specAmount'), 'quantities only, the other blanks switched off');
  const raw = JSON.stringify(att);
  assert.ok(!raw.includes('accept') && !raw.includes('rightText') && !raw.includes('Orange peel'), 'nothing that gives the answer away');
  assert.deepEqual(att.auto, { id: 'spec:bar:Lobby Bar', kind: 'spec', bar: 'Lobby Bar', mode: 'typed', section: '', blank: 'amounts', extras: { glass: false, garnish: false, method: false } });
  const q = att.questions.find((x) => x.prompt === 'Lantern Smash: ___ oz Dry gin');
  const r = call('bart', 'quiz.answer', { attemptId: att.id, key: q.key, text: '1½ oz' });
  assert.deepEqual([r.correct, r.rightText], [true, '1.5 oz']);
  assert.throws(() => call('bart', 'quiz.answer', { attemptId: att.id, key: q.key, text: '2' }), (e) => e.status === 409);
  const other = att.questions.find((x) => x.key !== q.key);
  assert.throws(() => call('bart', 'quiz.answer', { attemptId: att.id, key: other.key, text: ' ' }), (e) => e.status === 400);
  call('bart', 'quiz.answer', { attemptId: att.id, key: other.key, text: '9' });
  const done = call('bart', 'quiz.submit', { attemptId: att.id, answers: {} });
  assert.equal(done.score, 1);
  assert.equal(done.total, att.questions.length);
  assert.ok(done.questions.find((x) => x.key === other.key).rightText);
  // A miss puts that drink's spec card on "Need practice".
  const keyOf = store.get('quizAttempts', att.id).questions.find((x) => x.key === other.key).specKey;
  assert.equal(store.get('deckProgress', 'bart').items[`specs:${keyOf}`].status, 'practice');
  // Multiple choice: choices, no right one marked until answered.
  const mc = call('bart', 'quiz.auto.start', { id: 'spec', mode: 'choice', blank: 'ingredients' });
  assert.ok(mc.questions.every((x) => x.choices.length >= 3 && !('correctId' in x)));
  const first = mc.questions[0];
  const stored = store.get('quizAttempts', mc.id).questions[0];
  const ans = call('bart', 'quiz.answer', { attemptId: mc.id, key: first.key, choiceId: stored.correctId });
  assert.equal(ans.correct, true);
  // Full spec: a point per line.
  const full = call('bart', 'quiz.auto.start', { id: 'spec:bar:Lobby Bar', mode: 'full', blank: 'amounts' });
  const fq = full.questions.find((x) => x.prompt.startsWith('Lantern Smash'));
  assert.ok(fq.lines.every((l) => l.amount === '' && l.name), 'the names show, the amounts are blank');
  const lines = Object.fromEntries(fq.lines.map((l, i) => [l.id, ['1.5', '.5', '.75', '.5', '1'][i]]));
  const fr = call('bart', 'quiz.answer', { attemptId: full.id, key: fq.key, lines });
  assert.deepEqual(fr.lineResults.map((x) => x.correct), [true, true, true, true, false]);
  const fdone = call('bart', 'quiz.submit', { attemptId: full.id });
  assert.equal(fdone.score, 4);
  // Ingredient names blank in the full spec: the names never go out.
  const fullN = call('bart', 'quiz.auto.start', { id: 'spec:bar:Lobby Bar', mode: 'full', blank: 'ingredients' });
  assert.ok(!JSON.stringify(fullN).includes('Pear liqueur'));
  // Menu auto quiz: the usual multiple choice.
  const menu = call('srv', 'quiz.auto.start', { id: 'menu:food' });
  assert.ok(menu.questions.length > 0 && menu.questions.every((x) => x.choices.length));
  assert.throws(() => call('srv', 'quiz.auto.start', { id: 'spec:bar:Nowhere' }), (e) => e.status === 404);
});

test('a published quiz can ask recipe questions: specScope kept, bar and blanks picked by the manager', () => {
  const { call, lantern } = world();
  call('mgr', 'bars.assign', { recipeIds: [lantern.id], rooms: ['Lobby Bar'] });
  const quiz = call('mgr', 'quiz.save', { title: 'Lobby specs', types: ['specAmount', 'specIngredient', 'specGlass'], specScope: { bar: 'Lobby Bar', mode: 'typed', blank: 'ingredients' }, jobCodeIds: ['job_bar'] });
  assert.deepEqual(quiz.specScope, { bar: 'Lobby Bar', section: '', mode: 'typed', blank: 'ingredients' });
  const att = call('bart', 'quiz.start', { quizId: quiz.id });
  assert.ok(att.questions.length && att.questions.every((q) => ['specIngredient', 'specGlass'].includes(q.type)));
  assert.ok(att.questions.every((q) => /^(Lantern Smash|Silver Fern|Garden Fizz):/.test(q.prompt)), 'the Lobby Bar\'s drinks (and the unassigned ones)');
  // A plain quiz is untouched.
  const plain = call('mgr', 'quiz.save', { title: 'Menu basics' });
  assert.equal('specScope' in plain, false);
});

// ---------------------------------------------------------------- the bar's printed recipe sheet

const SHEET = fs.readFileSync(new URL('./fixtures/bar-sheet.txt', import.meta.url), 'utf8');

test('the printed sheet: two columns, wrapped ingredient, counts, no-amount lines, methods, wrapped garnish, batch dashes, handwriting', () => {
  const { recipes, ignored, records } = readRecipeDoc(SHEET);
  assert.deepEqual(recipes.map((r) => r.name), ['Copper Lantern', 'Midnight Fern', 'Garden Gate', 'Quiet Harbor'], 'left column first, then the right');
  const [copper, fern, gate, harbor] = recipes;
  assert.deepEqual(copper.ingredients.map((i) => [i.amount, i.unit, i.name, i.note, !!i.batch]), [
    ['1.5', 'oz', 'Agave Spirit', '', true], ['.75', 'oz', 'Orange Cordial', 'Bitter Orange Liqueur', true], ['.75', 'oz', 'Lime Juice', '', false], ['.5', 'oz', 'Honey Syrup', '', false]]);
  assert.deepEqual(copper.method, ['Shake and strain over large cube']);
  assert.equal(copper.garnish, 'Dehydrated lime wheel and candied ginger', 'a garnish wrapping onto the next line');
  assert.deepEqual([copper.notes, copper.handwritten], ['Reposado', 'Reposado'], 'handwriting by the name: notes, flagged');
  assert.deepEqual([fern.method, fern.glass, fern.ingredients[2].unit], [['Stir and strain'], 'Nick & Nora', 'dash']);
  assert.deepEqual(gate.ingredients.slice(3).map((i) => [i.amount, i.unit, i.name, i.note]), [['6', 'leaves', 'mint', 'muddled'], ['', '', 'Egg White', '']]);
  assert.deepEqual(harbor.ingredients.slice(3).map((i) => [i.unit, i.name, i.note]), [['spray', 'Anise Spirit', ''], ['', 'Cacao Nib Syrup', 'drizzled on top']]);
  assert.deepEqual([harbor.method, harbor.garnish], [['Build over crushed ice'], 'Pineapple frond, cherry']);
  assert.deepEqual(ignored.map((x) => [x.text, x.why]), [['6 liters espresso', 'handwritten'], ['2 pts cream', 'handwritten']], 'margin tallies are not recipes');
  assert.equal(records[0].handwritten, 'Reposado');
  assert.match(records[0].values.ingredients, /1\.5 oz Agave Spirit \[batch\]/);
  // A counted tally after a drink's garnish, without brackets, is a note too.
  const more = readRecipeDoc('Ember Sour\n2 oz Smoked Whiskey\n.75 oz Lemon Juice\nShake and strain\nGlass: Coupe\nGarnish: Lemon peel\n12 bottles soda water');
  assert.deepEqual(more.ignored.map((x) => x.why), ['notes']);
  assert.equal(more.recipes[0].ingredients.length, 2);
  assert.deepEqual(parseIngredientLine('2 oz Dry Gin -'), { amount: '2', unit: 'oz', name: 'Dry Gin', note: '', flags: [], batch: true });
  assert.equal(splitColumns(['a', 'b']).length, 2, 'one column stays as it is');
});

test('the AI prompt describes the sheet; its extras come back as flags', () => {
  const p = systemPrompt('recipes');
  for (const rule of ['TWO COLUMNS', 'NAME on its own line', '5 basil leaves muddled', 'Egg White', 'Shake and strain', 'Glass: …', '[batch]', 'handwritten', '6 liters espresso', 'never guess or invent an amount']) {
    assert.ok(p.includes(rule), rule);
  }
  assert.ok(p.includes(RECIPE_SHEET_RULES));
  assert.ok(!systemPrompt('menu').includes('TWO COLUMNS'));
  const [rec] = recordsFromReply(JSON.stringify({ rows: [{ name: 'Night Owl', ingredients: '2 oz Rye', handwritten: 'Reposado', unsure: 'garnish, bogus' }], ignored: ['2 pts cream'] }), 'recipes');
  assert.deepEqual([rec.handwritten, rec.unsure, rec.values.notes], ['Reposado', ['garnish'], 'Reposado']);
});

test('import_recipes: preview, then confirm; the same name updates with field changes; "Served at" for the sheet; handwriting flagged', async () => {
  const w = world();
  const db = { store: w.store, run: (fn) => fn(w.store) };
  const ctx = (scopes = [READ, WRITE]) => createToolContext({ db, userId: 'mgr', has: () => true, scopes, via: 'claude', client: 'Test client' });
  // A recipe already saved under one of the sheet's names.
  w.call('mgr', 'recipes.save', { name: 'Midnight Fern', kind: 'beverage', section: 'Cocktails', glass: 'Coupe', ingredients: [ing('2', 'oz', 'Rye'), ing('.25', 'oz', 'Herbal Liqueur'), ing('2', 'dash', 'Aromatic Bitters')], method: ['Stir and strain'] });
  const tool = toolByName('import_recipes');
  assert.ok(tool && tool.preview && tool.write);
  const before = w.store.list('recipes').length;
  const prev = await runTool(tool, { text: SHEET, servedAt: ['Lobby Bar'], section: 'Cocktails' }, ctx());
  assert.equal(prev.ok, true, prev.error);
  assert.match(prev.summary, /Preview only, nothing saved: 3 new, 1 to update/);
  assert.deepEqual(prev.data.notesFoundNotImported, ['6 liters espresso', '2 pts cream']);
  const fernRow = prev.data.rows.find((r) => r.name === 'Midnight Fern');
  assert.equal(fernRow.status, 'update');
  assert.ok(fernRow.changes.some((c) => c.startsWith('glass: Coupe → Nick & Nora')), fernRow.changes.join(' | '));
  const copperRow = prev.data.rows.find((r) => r.name === 'Copper Lantern');
  assert.ok((copperRow.notes || []).some((n) => n.startsWith('recipeHandwritten')), JSON.stringify(copperRow));
  assert.equal(w.store.list('recipes').length, before, 'a preview saves nothing');
  const ro = await runTool(tool, { text: SHEET, confirm: true }, ctx([READ]));
  assert.equal(ro.ok, false);
  const done = await runTool(tool, { text: SHEET, servedAt: ['Lobby Bar'], section: 'Cocktails', confirm: true }, ctx());
  assert.equal(done.ok, true, done.error);
  assert.match(done.summary, /3 added, 1 updated/);
  const copper = w.store.list('recipes').find((r) => r.name === 'Copper Lantern');
  assert.deepEqual(copper.servedAt, ['Lobby Bar']);
  assert.equal(copper.ingredients[0].batch, true, 'the batch dash');
  assert.equal(copper.ingredients[2].batch, null, 'no dash: the default rule');
  assert.equal(w.store.list('recipes').find((r) => r.name === 'Midnight Fern').glass, 'Nick & Nora');
  // Structured recipes work too, and a row can go to another bar.
  const one = await runTool(tool, { recipes: [{ name: 'Dawn Patrol', section: 'Mocktails', ingredients: ['1 oz Citrus Cordial', { amount: '3', unit: 'oz', name: 'Tonic' }], glass: 'Highball', garnish: 'Grapefruit twist', method: 'Build over ice' }], servedAt: ['Garden Bar'], confirm: true }, ctx());
  assert.equal(one.ok, true, one.error);
  const dawn = w.store.list('recipes').find((r) => r.name === 'Dawn Patrol');
  assert.deepEqual([dawn.section, dawn.servedAt], ['Mocktails', ['Garden Bar']]);
  assert.ok(w.call('bart', 'study.autoDeck', { id: 'mocktails' }).cards.some((c) => c.name === 'Dawn Patrol'), 'a Mocktails section lands in the mocktail deck');
  // Per-row override through the RPC (the wizard's per-row bar and section).
  const rec = readRecipeDoc(SHEET).records;
  w.call('mgr', 'recipes.importApply', { records: rec, options: { servedAt: ['Lobby Bar'], rows: { [rec[2].row]: { servedAt: ['Garden Bar'], section: 'Mocktails' } } }, decisions: {}, exclude: [] });
  const gate = w.store.list('recipes').find((r) => r.name === 'Garden Gate');
  assert.deepEqual([gate.servedAt, gate.section], [['Garden Bar'], 'Mocktails']);
});

test('Ask ShiftBoard: a recipe sheet\'s text goes to Recipes without the word "recipes"', async () => {
  const { importTargets } = await import('../server/assistant/import-registry.js');
  const doc = { name: 'scan-0412.pdf', kind: 'pdf', text: SHEET, paragraphs: SHEET.split('\n') };
  const scores = importTargets().map((t) => [t.id, Number(t.detect(doc, { hint: 'can you add these' })) || 0]).sort((a, b) => b[1] - a[1]);
  assert.equal(scores[0][0], 'recipes', JSON.stringify(scores.slice(0, 3)));
  assert.ok(scores[0][1] >= 88);
  assert.ok(importTargets().find((t) => t.id === 'recipes').about.includes('two boxed columns'));
});
