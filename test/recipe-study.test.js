// Recipe study (core/recipe-study.js): blanks, number matching, 3 passes = mastered, reset. Drinks are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../core/store.js';
import { createService } from '../core/service.js';
import { seedDemo } from '../core/seed.js';
import { sameAmount } from '../core/recipe-study.js';

const NOW = new Date(2026, 8, 27, 12);
function demo() {
  const store = new MemoryStore();
  seedDemo(store, { now: NOW });
  const svc = createService(store, { now: () => NOW });
  const role = (r) => store.list('users', (u) => u.role === r && u.active !== false).sort((a, b) => a.order - b.order)[0];
  const call = (u, m, a = {}) => svc.call(store.get('users', u.id), m, a);
  return { store, role, call };
}

test('amounts match as numbers', () => {
  assert.ok(sameAmount('3/4', '.75'));
  assert.ok(sameAmount('0,75', '.75'));
  assert.ok(sameAmount('1 1/2', '1.5'));
  assert.ok(!sameAmount('1', '.75'));
  assert.ok(!sameAmount('', '.75'));
});

test('fill in the blanks: amounts hidden, 3 passes masters, reset clears', () => {
  const { role, call } = demo();
  const mgr = role('manager') || role('admin'), emp = role('employee');
  const saved = call(mgr, 'recipes.save', { name: 'Study Sour', kind: 'beverage', section: 'Cocktails', glass: 'Coupe',
    ingredients: [{ amount: '2', unit: 'oz', name: 'Rye whiskey' }, { amount: '.75', unit: 'oz', name: 'Lemon juice' }, { amount: '', unit: 'top', name: 'Soda' }] });
  const d = call(emp, 'recipes.study.get').drinks.find((x) => x.id === saved.id);
  assert.ok(d, 'the drink is in the study list');
  assert.equal(JSON.stringify(d).includes('.75'), false, 'amounts never reach the client');
  const [rye, lemon, soda] = d.ingredients;
  assert.equal(soda.blank, false);
  const miss = call(emp, 'recipes.study.check', { id: d.id, answers: { [rye.id]: '2', [lemon.id]: '1' } });
  assert.equal(miss.passed, false); assert.equal(miss.passes, 0);
  for (let n = 1; n <= 3; n++) {
    const r = call(emp, 'recipes.study.check', { id: d.id, answers: { [rye.id]: '2', [lemon.id]: '3/4' } });
    assert.equal(r.passed, true); assert.equal(r.passes, n); assert.equal(r.mastered, n === 3); assert.equal(r.justMastered, n === 3);
  }
  assert.equal(call(emp, 'recipes.study.get').drinks.find((x) => x.id === d.id).mastered, true);
  assert.equal(call(mgr, 'recipes.study.get').drinks.find((x) => x.id === d.id).mastered, false, 'progress is per person');
  call(emp, 'recipes.study.reset', { id: d.id });
  assert.equal(call(emp, 'recipes.study.get').drinks.find((x) => x.id === d.id).passes, 0);
  call(emp, 'recipes.study.check', { id: d.id, answers: { [rye.id]: '2', [lemon.id]: '.75' } });
  const all = call(emp, 'recipes.study.reset');
  assert.equal(all.mastered, 0); assert.ok(all.drinks.every((x) => x.passes === 0));
});
