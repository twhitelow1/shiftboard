// Recipes (core/recipes.js, core/recipe-batch.js, core/recipe-import.js):
//   - permissions: everyone reads, managers and up edit by default, employees and supervisors can't (Roles & features)
//   - batch math: ratios, liters, rounding, what's in and out (keywords, the catalog, a manager's tick), fractions, missing units
//   - sub-recipes: linking, "Used in", no loops, deleting keeps the name
//   - the import: an invented recipe document in the same shape as a bar's cocktail sheet (Word, a layout table), the
//     preview (flags, duplicates by name → update vs add), nothing saved before apply, sub-recipes linked on apply
//   - the Claude tools and Ask ShiftBoard's file drop
// Every drink, brand and person here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { MemoryStore } from '../core/store.js';
import { createService } from '../core/service.js';
import { seedDemo } from '../core/seed.js';
import { translateError } from '../core/errors.js';
import { roleAllows, featuresForMethod } from '../core/role-features.js';
import { featureForMethod } from '../server/platform/plans.js';
import { parseAmount, unitOf, batchDefault, readLine, computeBatch, roundMl, OZ_ML, QUART_ML, QUART_LITERS } from '../core/recipe-batch.js';
import { parseIngredientLine, parseTitle, parseSubTitle, parseRecipeLines, readRecipeDoc, docxLines, recipeRecords } from '../core/recipe-import.js';
import { TARGETS, FIELDS } from '../core/smart-import.js';
import { toolByName, runTool, createToolContext } from '../server/tools/index.js';
import { importTarget } from '../server/assistant/import-registry.js';

const NOW = new Date(2026, 8, 27, 12);

function demo() {
  const store = new MemoryStore();
  seedDemo(store, { now: NOW });
  const svc = createService(store, { now: () => NOW });
  const role = (r, n = 0) => store.list('users', (u) => u.role === r && u.active !== false).sort((a, b) => a.order - b.order)[n];
  const call = (u, m, a = {}) => svc.call(store.get('users', u.id), m, a);
  return { store, svc, role, call };
}
const refused = (fn, status) => assert.throws(fn, (e) => e.status === status);

const COCKTAIL = {
  name: 'Lantern Sour', kind: 'beverage', section: 'Cocktails', prices: [14], glass: 'Coupe', garnish: 'Lemon twist', method: ['Dry shake', 'Shake with ice and double strain'],
  ingredients: [
    { amount: '2', unit: 'oz', name: 'Rye whiskey' },
    { amount: '.75', unit: 'oz', name: 'Lemon juice' },
    { amount: '.5', unit: 'oz', name: 'Orange liqueur' },
    { amount: '.5', unit: 'oz', name: 'Honey syrup' },
    { amount: '', unit: '', name: 'Egg white' },
    { amount: '2', unit: 'dash', name: 'Aromatic bitters' },
  ],
};

// ---------------------------------------------------------------- permissions

test('everyone reads recipes; managers and admins edit; employees and supervisors can’t (and the message is in Spanish too)', () => {
  const { call, role, svc, store } = demo();
  const mgr = role('manager'), emp = role('employee'), sup = role('supervisor'), admin = role('admin');
  const saved = call(mgr, 'recipes.save', COCKTAIL);
  assert.equal(saved.name, 'Lantern Sour');
  assert.equal(saved.canEdit, true);
  for (const u of [emp, sup]) {
    const list = call(u, 'recipes.list');
    assert.equal(list.canEdit, false);
    assert.ok(list.recipes.some((r) => r.id === saved.id));
    assert.equal(call(u, 'recipes.get', { id: saved.id }).canEdit, false);
    assert.equal(call(u, 'recipes.batch', { id: saved.id, liters: 1 }).empty, false, 'staff can batch');
    refused(() => call(u, 'recipes.save', { ...COCKTAIL, id: saved.id, name: 'Changed' }), 403);
    refused(() => call(u, 'recipes.delete', { id: saved.id }), 403);
    refused(() => call(u, 'recipes.importPreview', { records: [] }), 403);
    refused(() => call(u, 'recipes.links'), 403);
  }
  assert.equal(call(admin, 'recipes.save', { ...saved, notes: 'Can be made spirit-free' }).notes, 'Can be made spirit-free');
  assert.equal(translateError('Only managers can edit recipes', 'es'), 'Solo los gerentes pueden editar recetas');
  // Roles & features: recipesEdit is a switch; on for employees, they can edit; off for managers, they can't.
  const settings = svc.settings();
  assert.equal(roleAllows(emp, settings).recipes, true);
  assert.equal(roleAllows(emp, settings).recipesEdit, false);
  assert.equal(roleAllows(mgr, settings).recipesEdit, true);
  store.update('settings', 'settings', { roleFeatures: { employee: { recipesEdit: true }, manager: { recipesEdit: false } } });
  assert.equal(call(emp, 'recipes.save', { ...COCKTAIL, id: saved.id }).name, 'Lantern Sour');
  refused(() => call(mgr, 'recipes.save', { ...COCKTAIL, id: saved.id }), 403);
  // Recipes off for employees: the whole namespace is refused.
  store.update('settings', 'settings', { roleFeatures: { employee: { recipes: false } } });
  refused(() => call(emp, 'recipes.list'), 403);
});

test('recipes need Menu training in the plan (the server refuses the namespace) and the Recipes role feature', () => {
  assert.equal(featureForMethod('recipes.list'), 'training');
  assert.equal(featureForMethod('recipes.importApply'), 'training');
  assert.deepEqual(featuresForMethod('recipes.save'), ['recipes']);
});

// ---------------------------------------------------------------- batch math

test('amounts, units and fractions', () => {
  assert.equal(parseAmount('.75'), 0.75);
  assert.equal(parseAmount('1 1/2'), 1.5);
  assert.equal(parseAmount('1-1/2'), 1.5);
  assert.equal(parseAmount('½'), 0.5);
  assert.equal(parseAmount('1½'), 1.5);
  assert.equal(parseAmount('3/4'), 0.75);
  assert.equal(parseAmount('1,5'), 1.5);
  assert.equal(parseAmount('two'), null);
  assert.equal(parseAmount(''), null);
  assert.equal(unitOf('Ounces'), 'oz');
  assert.equal(unitOf('dashes'), 'dash');
  assert.equal(unitOf('bsp'), 'barspoon');
  assert.equal(roundMl(42.4), 42);
  assert.equal(roundMl(1277), 1275);
  assert.equal(roundMl(1278), 1280);
});

test('what goes in the batch: spirits and liqueurs in; juices, syrups, fortified wines, egg, bitters, tops out', () => {
  for (const n of ['Rye whiskey', 'London dry gin', 'Blanco tequila', 'Joven mezcal', 'Aged rum', 'VS cognac', 'Orange liqueur', 'Crème de cassis', 'Triple sec', 'Elderflower St-Germain', 'Amaro', 'Campari', 'Cappelletti', 'Tea-infused gin', 'Coffee liqueur']) {
    assert.equal(batchDefault(n).include, true, n);
  }
  for (const n of ['Lemon juice', 'Honey syrup', 'Peach nectar', 'Egg white', 'Aromatic bitters', 'Sparkling wine', 'Sweet vermouth', 'Junmai sake', 'Fino sherry', 'Grand quinquina', 'Bourbon syrup', 'Chamomile tea', 'Soda water', 'Blanco vermouth']) {
    assert.equal(batchDefault(n).include, false, n);
  }
  assert.equal(batchDefault('Sweet vermouth').why, 'fortified');
  // The linked product's catalog category wins over the words.
  assert.equal(batchDefault('House pour', 'spirits').include, true);
  assert.equal(batchDefault('Rye whiskey', 'mixers').include, false);
  // A manager's tick wins over everything.
  assert.equal(readLine({ amount: '.5', unit: 'oz', name: 'Sweet vermouth', batch: true }).include, true);
  assert.equal(readLine({ amount: '2', unit: 'oz', name: 'Rye whiskey', batch: false }).include, false);
});

test('batch for a quart container: filled to the top, never over it', () => {
  const b = computeBatch(COCKTAIL, { liters: QUART_LITERS, fill: true });
  assert.equal(Math.round(QUART_ML), 946); // 32 oz
  const [rye, liq] = b.lines;
  assert.equal(rye.ml, 755); // 4/5 of 946.4 ml = 757.1, rounded down to 5 ml
  assert.equal(liq.ml, 185); // 1/5 = 189.3, rounded down
  assert.ok(b.totalMl <= QUART_ML && b.totalMl > QUART_ML - 15, `${b.totalMl} ml fills the quart`);
  // Rounded to the nearest instead, the same batch could come out over the container.
  const odd = { ingredients: [{ amount: '1.5', unit: 'oz', name: 'Gin' }, { amount: '.75', unit: 'oz', name: 'Orange liqueur' }, { amount: '.75', unit: 'oz', name: 'Aperitivo' }] };
  for (const recipe of [COCKTAIL, odd]) assert.ok(computeBatch(recipe, { liters: QUART_LITERS, fill: true }).totalMl <= QUART_ML);
});

test('batch by liters: same ratios, rounded lines, total, per-drink pour and the fresh ingredients', () => {
  const b = computeBatch(COCKTAIL, { liters: 1.75 });
  // Per drink: 2 oz rye + .5 oz liqueur = 2.5 oz = 73.93 ml.
  assert.equal(b.perDrinkMl, 74);
  assert.equal(b.perDrinkOz, 2.5);
  const drinks = 1750 / (2.5 * OZ_ML);
  assert.equal(b.drinks, Math.round(drinks * 10) / 10);
  assert.equal(b.drinksWhole, Math.floor(drinks));
  assert.deepEqual(b.lines.map((l) => l.name), ['Rye whiskey', 'Orange liqueur']);
  const rye = b.lines[0], liq = b.lines[1];
  assert.equal(rye.ml, 1400); // 2/2.5 of 1750 ml
  assert.equal(liq.ml, 350);
  assert.equal(rye.liters, 1.4);
  assert.equal(b.totalMl, 1750);
  assert.equal(b.totalLiters, 1.75);
  // The ratio holds: rye is 4× the liqueur.
  assert.equal(rye.ml / liq.ml, 4);
  assert.deepEqual(b.fresh.map((f) => f.name), ['Lemon juice', 'Honey syrup', 'Egg white', 'Aromatic bitters']);
  assert.deepEqual(b.warnings, []);
});

test('batch by drinks, a manager’s tick, missing units read as oz (flagged), counts left fresh', () => {
  const r = { ingredients: [
    { amount: '1 1/2', unit: 'oz', name: 'Silver rum' },
    { amount: '½', unit: '', name: 'Velvet liqueur' }, // no unit in an ounce recipe: oz, flagged
    { amount: '.5', unit: 'oz', name: 'Bianco vermouth', batch: true }, // ticked in
    { amount: '1', unit: '', name: 'Chamomile tea bag' }, // a count
    { amount: '1', unit: 'barspoon', name: 'Maraschino liqueur' },
    { amount: '', unit: 'top', name: 'Soda' },
  ] };
  const b = computeBatch(r, { drinks: 12 });
  assert.deepEqual(b.lines.map((l) => [l.name, l.ml]), [['Silver rum', roundMl(1.5 * OZ_ML * 12)], ['Velvet liqueur', roundMl(0.5 * OZ_ML * 12)], ['Bianco vermouth', roundMl(0.5 * OZ_ML * 12)], ['Maraschino liqueur', 60]]);
  assert.equal(b.drinks, 12);
  assert.deepEqual(b.warnings, [{ code: 'assumedOz', name: 'Velvet liqueur' }]);
  assert.deepEqual(b.fresh.map((f) => f.name), ['Chamomile tea bag', 'Soda']);
  assert.equal(b.totalMl, b.lines.reduce((t, l) => t + l.ml, 0));
  // A dash is about 0.9 ml.
  const d = computeBatch({ ingredients: [{ amount: '2', unit: 'oz', name: 'Gin' }, { amount: '3', unit: 'dash', name: 'Orange liqueur' }] }, { drinks: 10 });
  assert.equal(d.lines[1].ml, 27);
  // An included spirit with no amount can't batch: flagged.
  assert.deepEqual(computeBatch({ ingredients: [{ amount: '2', unit: 'oz', name: 'Gin' }, { amount: '', unit: '', name: 'Absinthe' }] }, { drinks: 2 }).warnings, [{ code: 'noAmount', name: 'Absinthe' }]);
});

test('the batch RPC checks the size; the catalog category of a linked product decides', () => {
  const { call, role, store } = demo();
  const mgr = role('manager');
  store.insert('products', { id: 'prd_test_house', name: 'House pour', category: 'spirits', status: 'active' });
  const r = call(mgr, 'recipes.save', { ...COCKTAIL, ingredients: [...COCKTAIL.ingredients, { amount: '.25', unit: 'oz', name: 'Bar mix', productId: 'prd_test_house' }] });
  const b = call(role('employee'), 'recipes.batch', { id: r.id, drinks: 10 });
  assert.ok(b.lines.some((l) => l.name === 'Bar mix'));
  refused(() => call(mgr, 'recipes.batch', { id: r.id, liters: 0 }), 400);
  refused(() => call(mgr, 'recipes.batch', { id: r.id, drinks: 1.5 }), 400);
  refused(() => call(mgr, 'recipes.batch', { id: 'nope', liters: 1 }), 404);
});

// ---------------------------------------------------------------- sub-recipes

test('sub-recipes: link, Used in, no loops, deleting keeps the name', () => {
  const { call, role } = demo();
  const mgr = role('manager');
  const syrup = call(mgr, 'recipes.save', { name: 'Honey syrup', kind: 'beverage', section: 'Syrups & house-made', ingredients: [{ amount: '1', unit: 'cup', name: 'Honey' }, { amount: '1', unit: 'cup', name: 'Hot water' }], method: ['Stir until dissolved'] });
  const sour = call(mgr, 'recipes.save', { ...COCKTAIL, ingredients: COCKTAIL.ingredients.map((i) => (i.name === 'Honey syrup' ? { ...i, recipeId: syrup.id } : i)) });
  assert.equal(sour.ingredients.find((i) => i.name === 'Honey syrup').recipe.name, 'Honey syrup');
  assert.deepEqual(call(mgr, 'recipes.get', { id: syrup.id }).usedIn.map((x) => x.name), ['Lantern Sour']);
  assert.equal(call(mgr, 'recipes.get', { id: syrup.id }).batchable, false, 'a syrup has no batch panel');
  refused(() => call(mgr, 'recipes.save', { ...call(mgr, 'recipes.get', { id: syrup.id }), ingredients: [{ amount: '1', unit: 'oz', name: 'Loop', recipeId: sour.id }] }), 400);
  refused(() => call(mgr, 'recipes.save', { ...COCKTAIL, name: 'lantern  sour' }), 409);
  call(mgr, 'recipes.delete', { id: syrup.id });
  const after = call(mgr, 'recipes.get', { id: sour.id }).ingredients.find((i) => i.name === 'Honey syrup');
  assert.equal(after.recipeId, null);
  assert.equal(after.name, 'Honey syrup');
});

// ---------------------------------------------------------------- import

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const p = (t) => `<w:p><w:r><w:t xml:space="preserve">${esc(t).replace(/\t/g, '</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t xml:space="preserve">')}</w:t></w:r></w:p>`;
/** An invented Word document: paragraphs inside a two-cell layout table, like a bar's cocktail sheet. */
function makeDocx(cells, after = []) {
  const body = `<w:tbl><w:tr>${cells.map((lines) => `<w:tc>${lines.map(p).join('')}</w:tc>`).join('')}</w:tr></w:tbl>${after.map(p).join('')}`;
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
  return zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'word/document.xml': strToU8(xml) });
}
const DOC = makeDocx([
  ['', '@Lantern Sour  \t$14', '2 oz Rye whiskey', '.75 oz lemon juice', '.5 oz Orange liqueur (bottom of glass)', '.5 Honey Syrup', 'Egg white', 'Dry shake, then shake with ice and double strain', 'Glass: Coupe', 'Garnish: Lemon twist', '', '',
    'Harbor Light (Can be made spirit-free)   $13/$24', '1 1/2 oz London dry gin', '1 oz St-Germain', '½ oz lime juice', '1 Chamomile Tea Bag', 'Top with soda', 'Glass: Collins', 'Garnish: Mint sprig', '', '',
    'Honey Syrup:', '1 cup honey', '1 cup hot water', 'Stir until the honey dissolves. Label, date and refrigerate up to two weeks.'],
  ['Night Garden     $15', '1oz Blanco tequila', '1oz Joven mezcal', '.5 oz Sweet vermouth', '.5 Foamer', 'Stir and strain over a large rock', 'Glass: Rocks', 'Garnish: Orange peel', '', '',
    'Pours (1 oz):', 'House rye – three ages   $30'],
], ['', 'House Cocktail Menu']);

test('the reader: titles, prices, marks, notes, ingredients with notes and flags, method, labels, sub-recipes, what it ignores', () => {
  assert.deepEqual(parseTitle('@Lantern Sour  \t$14'), { name: 'Lantern Sour', mark: '@', note: '', prices: [14] });
  assert.deepEqual(parseTitle('Harbor Light (Can be made spirit-free)   $13/$24'), { name: 'Harbor Light', mark: '', note: 'Can be made spirit-free', prices: [13, 24] });
  assert.equal(parseTitle('2 oz Rye whiskey'), null);
  assert.equal(parseSubTitle('Honey Syrup:'), 'Honey Syrup');
  assert.equal(parseSubTitle('Glass: Coupe'), null);
  assert.deepEqual(parseIngredientLine('.5 oz Orange liqueur (bottom of glass)'), { amount: '.5', unit: 'oz', name: 'Orange liqueur', note: 'bottom of glass', flags: [] });
  assert.deepEqual(parseIngredientLine('1oz Blanco tequila'), { amount: '1', unit: 'oz', name: 'Blanco tequila', note: '', flags: [] });
  assert.deepEqual(parseIngredientLine('.25 oz of agave'), { amount: '.25', unit: 'oz', name: 'agave', note: '', flags: [] });
  assert.deepEqual(parseIngredientLine('.5 Honey Syrup').flags, ['noUnit']);
  assert.deepEqual(parseIngredientLine('1 Chamomile Tea Bag').flags, [], 'a count is not a missing unit');
  assert.deepEqual(parseIngredientLine('Top with soda'), { amount: '', unit: 'top', name: 'soda', note: '', flags: [] });
  assert.deepEqual(parseIngredientLine('Spray of rose water'), { amount: '', unit: 'spray', name: 'rose water', note: '', flags: [] });
  assert.deepEqual(parseIngredientLine('Foamer').flags, ['noAmount']);

  const { lines } = docxLines(DOC);
  const { recipes, ignored } = parseRecipeLines(lines);
  assert.deepEqual(recipes.map((r) => r.name), ['Lantern Sour', 'Harbor Light', 'Honey Syrup', 'Night Garden']);
  const [sour, light, syrup, garden] = recipes;
  assert.equal(sour.mark, '@');
  assert.deepEqual(sour.method, ['Dry shake, then shake with ice and double strain']);
  assert.equal(sour.glass, 'Coupe');
  assert.equal(sour.garnish, 'Lemon twist');
  assert.equal(sour.ingredients.length, 5);
  assert.equal(sour.ingredients.find((i) => i.name === 'Honey Syrup').subRecipe, 'Honey Syrup');
  assert.deepEqual(light.prices, [13, 24]);
  assert.equal(light.notes, 'Can be made spirit-free');
  assert.equal(syrup.sub, true);
  assert.equal(syrup.section, 'Syrups & house-made');
  assert.equal(syrup.method.length, 2);
  assert.equal(garden.section, 'Cocktails');
  assert.equal(garden.kind, 'beverage');
  assert.deepEqual(ignored.map((x) => x.why).sort(), ['noIngredients', 'noIngredients', 'outside']);
  // Batch of the imported shape: the unit-less honey syrup is fresh, the liqueur with a note batches.
  const b = computeBatch(sour, { liters: 1 });
  assert.deepEqual(b.lines.map((l) => l.name), ['Rye whiskey', 'Orange liqueur']);
});

test('a real recipe table is read row by row; text works too', () => {
  const table = zipSync({ 'word/document.xml': strToU8(`<w:document xmlns:w="w"><w:body><w:tbl>${[['Name', 'Ingredients', 'Method', 'Glass'], ['Quiet Harbor', '2 oz gin; .75 oz lime juice', 'Shake', 'Coupe']]
    .map((r) => `<w:tr>${r.map((c) => `<w:tc>${p(c)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl></w:body></w:document>`) });
  const t = readRecipeDoc(table);
  assert.equal(t.source, 'table');
  assert.equal(t.records[0].values.name, 'Quiet Harbor');
  const txt = readRecipeDoc('Copper Line  $12\n2 oz bourbon\n.75 oz lemon juice\nShake and strain');
  assert.equal(txt.records.length, 1);
  assert.equal(txt.records[0].values.ingredients, '2 oz bourbon\n.75 oz lemon juice');
  assert.ok(TARGETS.includes('recipes') && FIELDS.recipes.some((f) => f.key === 'ingredients'));
});

test('import preview: flags, nothing saved, duplicates by name (update vs add, a near name to check), apply links sub-recipes', () => {
  const { call, role, store } = demo();
  const mgr = role('manager');
  call(mgr, 'recipes.save', { ...COCKTAIL, name: 'Lantern Sour', prices: [12], ingredients: COCKTAIL.ingredients.map((i) => (i.name === 'Rye whiskey' ? { ...i, batch: false } : i)) });
  call(mgr, 'recipes.save', { name: 'Night Gardens', kind: 'beverage', ingredients: [{ amount: '2', unit: 'oz', name: 'Gin' }] });
  const before = store.list('recipes').length;
  const { records } = readRecipeDoc(DOC);
  const prev = call(mgr, 'recipes.importPreview', { records });
  assert.equal(store.list('recipes').length, before, 'nothing saved by the preview');
  const by = Object.fromEntries(prev.rows.map((r) => [r.label, r]));
  assert.equal(by['Lantern Sour'].status, 'update');
  assert.ok(by['Lantern Sour'].changes.some((c) => c.field === 'price' && c.after === '$14'));
  assert.ok(by['Lantern Sour'].notes.some((n) => n.code === 'recipeNoUnit'), 'the missing unit is flagged');
  assert.equal(by['Lantern Sour'].recipe.ingredients.find((i) => i.name === 'Honey Syrup').links, 'Honey Syrup');
  assert.equal(by['Harbor Light'].status, 'new');
  assert.equal(by['Honey Syrup'].status, 'new');
  assert.equal(by['Night Garden'].status, 'check', 'a near name is a possible duplicate');
  assert.ok(by['Night Garden'].notes.some((n) => n.code === 'recipeNoAmount' || n.code === 'recipeNoUnit'));
  refused(() => call(mgr, 'recipes.importApply', { records }), 409);
  const garden = by['Night Garden'];
  const out = call(mgr, 'recipes.importApply', { records, decisions: { [garden.key]: { action: 'new' } }, fileName: 'invented.docx' });
  assert.equal(out.created, 3);
  assert.equal(out.updated, 1);
  const all = call(mgr, 'recipes.list').recipes;
  const sour = call(mgr, 'recipes.get', { id: all.find((r) => r.name === 'Lantern Sour').id });
  assert.deepEqual(sour.prices, [14]);
  assert.equal(sour.ingredients.find((i) => i.name === 'Rye whiskey').batch, false, 'a manager’s tick survives the update');
  const syrup = all.find((r) => r.name === 'Honey Syrup');
  assert.equal(sour.ingredients.find((i) => i.name === 'Honey Syrup').recipeId, syrup.id, 'linked to the sub-recipe');
  assert.deepEqual(call(mgr, 'recipes.get', { id: syrup.id }).usedIn.map((x) => x.name), ['Lantern Sour']);
  assert.equal(call(mgr, 'recipes.get', { id: syrup.id }).section, 'Syrups & house-made');
  // The same file again changes nothing.
  const again = call(mgr, 'recipes.importPreview', { records, decisions: { [garden.key]: { action: 'new' } } });
  assert.equal(again.counts.new + again.counts.update, 0);
  assert.ok(recipeRecords([]).length === 0);
});

// ---------------------------------------------------------------- tools and Ask ShiftBoard

test('Claude tools: search_recipes, get_recipe, get_batch (staff can read)', async () => {
  const { store, call, role } = demo();
  call(role('manager'), 'recipes.save', COCKTAIL);
  const emp = store.get('users', role('employee').id);
  const db = { store, run: async (fn) => fn(store) };
  const ctx = createToolContext({ db, userId: emp.id, v: emp.sessionVersion || 0, scopes: ['shiftboard.read'], has: () => true, now: () => NOW.getTime() });
  const found = await runTool(toolByName('search_recipes'), { query: 'rye' }, ctx);
  assert.equal(found.ok, true, found.error);
  assert.equal(found.data.recipes[0].name, 'Lantern Sour');
  const one = await runTool(toolByName('get_recipe'), { name: 'lantern sour' }, ctx);
  assert.equal(one.data.recipe.ingredients.length, 6);
  const b = await runTool(toolByName('get_batch'), { name: 'Lantern Sour', liters: 1.75 }, ctx);
  assert.equal(b.data.totalMl, 1750);
  assert.match(b.summary, /1\.75 L/);
  const q = await runTool(toolByName('get_batch'), { name: 'Lantern Sour', quart: true }, ctx); // a quart container, filled full
  assert.equal(q.data.totalMl, 940);
  assert.deepEqual(q.data.lines.map((l) => l.ml), [755, 185]);
});

test('Ask ShiftBoard: a dropped recipe document is detected and read as recipes', async () => {
  const t = importTarget('recipes');
  assert.ok(t, 'registered');
  const { lines } = docxLines(DOC);
  const doc = { name: 'bar-specs.docx', kind: 'doc', text: lines.join('\n'), sheets: [] };
  assert.ok(t.detect(doc, {}) >= 80);
  const menuScore = importTarget('menu').detect(doc, {});
  assert.ok(t.detect(doc, {}) > menuScore, 'a recipe sheet is recipes, not a menu');
  const parsed = await t.parse(doc, { ai: { available: false }, lang: 'en' });
  assert.equal(parsed.payload.records.length, 4);
});

test('batch default oz → L: every ounce becomes a liter, only liquor and liqueurs', async () => {
  const { computeBatch } = await import('../core/recipe-batch.js');
  const r = { ingredients: [{ amount: '2', unit: 'oz', name: 'Rye whiskey' }, { amount: '.75', unit: 'oz', name: 'Orange liqueur' }, { amount: '.75', unit: 'oz', name: 'Lemon juice' }] };
  const b = computeBatch(r, { equal: true });
  assert.equal(b.mode, 'equal');
  assert.deepEqual(b.lines.map((l) => [l.name, l.ml, l.liters]), [['Rye whiskey', 2000, 2], ['Orange liqueur', 750, 0.75]]);
  assert.equal(b.totalLiters, 2.75);
  assert.equal(b.perDrinkOz, 2.75);
  assert.ok(b.fresh.some((f) => f.name === 'Lemon juice'), 'juice stays fresh');
});
