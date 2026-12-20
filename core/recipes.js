// Recipes: food and beverage recipes for the kitchen and the bar, with the batch version of every cocktail.
// core/service.js merges these RPCs in; the web page is web/src/pages/Recipes.jsx, the phone's read view
// mobile/src/app/(app)/recipes. Importing a recipe document is recipes.import* (core/import-api.js, core/recipe-import.js).
//
// Plan feature: `training` (Menu training). Role features (core/role-features.js):
//   recipes      read every recipe and its batch (everyone by default)
//   recipesEdit  add, edit, delete and import recipes (managers and up by default; admins always). Checked here, not per
//                RPC, so turning it off never refuses a method.
//
// Collection `recipes`:
//   { id, name, kind: 'beverage' | 'food', section, prices: [number] (two for "$14/$26"), mark ('' or the symbol the
//     menu puts before the name), ingredients: [ingredient], method: [step], glass, garnish, notes, yield,
//     menuItemId (the menu study guide's item, core/training.js), createdAt, createdBy, updatedAt, updatedBy }
//   ingredient: { id, amount (as typed: ".75", "1 1/2"), unit ('oz', 'dash'… or ''), name, note ("bottom of glass"),
//     recipeId (a sub-recipe: a house syrup), productId (core/products.js), batch: true | false | null (a manager's
//     "in batch" tick; null: the default rule in core/recipe-batch.js) }
// A sub-recipe shows "Used in: …" (every recipe with an ingredient linked to it). Photos: the linked menu item's.
import { uid } from './store.js';
import { roleOf } from './roles.js';
import { roleAllows } from './role-features.js';
import { UNITS, unitOf, batchDefault, readLine, ouncesRecipe, computeBatch, BATCH_LITERS, QUART_LITERS } from './recipe-batch.js';
import { BEVERAGE_SECTIONS, FOOD_SECTIONS, SUB_SECTION, SECTION_ES, parsePrices, priceText, recipeKey, ingredientLine } from './recipe-import.js';
import { recipeStudyApi } from './recipe-study.js';

export const KINDS = ['beverage', 'food'];
export const MAX_INGREDIENTS = 60;
export const MAX_STEPS = 40;
export { BEVERAGE_SECTIONS, FOOD_SECTIONS, SECTION_ES, BATCH_LITERS };

/** May this person add, edit, delete and import recipes? (role feature recipesEdit; Super Admins always) */
export const canEditRecipes = (u, settings) => !!u && (roleOf(u) === 'super_admin' || roleAllows(u, settings).recipesEdit === true);
/** Is this a sub-recipe section (syrups, house-made, kitchen preps)? Those have no batch panel. */
export const isSubSection = (section) => [SUB_SECTION.beverage, SUB_SECTION.food].some((s) => recipeKey(s) === recipeKey(section));

const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const para = (v, max) => String(v ?? '').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').trim().slice(0, max);

export function recipesApi({ store, now, settings, fail, langOf = () => 'en' }) {
  const iso = () => now().toISOString();
  const needAuth = (a) => { if (!a) fail(401, 'Please sign in'); };
  const fresh = (a) => store.get('users', a.id) || a;
  const canEdit = (a) => canEditRecipes(fresh(a), settings());
  const needEdit = (a) => { needAuth(a); if (!canEdit(a)) fail(403, 'Only managers can edit recipes'); };
  const all = () => store.list('recipes');
  const get = (id) => (typeof id === 'string' ? store.get('recipes', id) : null);
  const product = (id) => (id ? store.get('products', id) : null);
  const productCategoryOf = (id) => product(id)?.category || '';
  const nameOf = (id) => (id ? store.get('users', id)?.name || '' : '');

  function cleanIngredient(raw, selfId) {
    if (!raw || typeof raw !== 'object') return null;
    const name = text(raw.name, 80);
    if (!name) return null;
    const unitRaw = text(raw.unit, 16);
    const unit = UNITS.includes(unitRaw) ? unitRaw : unitOf(unitRaw) || unitRaw.toLowerCase();
    const recipeId = typeof raw.recipeId === 'string' && raw.recipeId !== selfId && get(raw.recipeId) ? raw.recipeId : null;
    const p = typeof raw.productId === 'string' ? product(raw.productId) : null;
    return {
      id: typeof raw.id === 'string' && /^[\w-]{1,40}$/.test(raw.id) ? raw.id : uid('ing'), amount: text(raw.amount, 12), unit, name, note: text(raw.note, 80),
      recipeId, productId: p && p.status !== 'archived' ? p.id : null, batch: typeof raw.batch === 'boolean' ? raw.batch : null,
    };
  }
  /** A sub-recipe chain may not come back to the recipe itself. */
  function loops(selfId, ingredients) {
    const seen = new Set([selfId]);
    const walk = (id, depth) => {
      if (!id || depth > 12) return depth > 12;
      if (seen.has(id)) return true;
      seen.add(id);
      return (get(id)?.ingredients || []).some((i) => walk(i.recipeId, depth + 1));
    };
    return ingredients.some((i) => i.recipeId && walk(i.recipeId, 0));
  }
  function cleanRecipe(a, cur) {
    const name = text(a.name, 80);
    if (!name) fail(400, 'Give the recipe a name');
    const kind = KINDS.includes(a.kind) ? a.kind : cur?.kind || 'beverage';
    const ingredients = (Array.isArray(a.ingredients) ? a.ingredients : []).map((i) => cleanIngredient(i, cur?.id)).filter(Boolean);
    if (ingredients.length > MAX_INGREDIENTS) fail(400, `A recipe can have up to ${MAX_INGREDIENTS} ingredients`);
    const steps = (Array.isArray(a.method) ? a.method : String(a.method ?? '').split('\n')).map((s) => para(s, 600)).filter(Boolean);
    if (steps.length > MAX_STEPS) fail(400, `A recipe can have up to ${MAX_STEPS} steps`);
    const prices = Array.isArray(a.prices) ? a.prices.map(Number).filter((n) => Number.isFinite(n) && n >= 0 && n < 10000).slice(0, 4) : parsePrices(a.price);
    const menuItemId = typeof a.menuItemId === 'string' && store.get('menuItems', a.menuItemId) ? a.menuItemId : null;
    return {
      name, kind, section: text(a.section, 40) || (kind === 'food' ? 'Dishes' : 'Cocktails'), prices: prices.map((p) => Math.round(p * 100) / 100), mark: text(a.mark, 4),
      ingredients, method: steps, glass: text(a.glass, 80), garnish: text(a.garnish, 120), notes: para(a.notes, 1500), yield: text(a.yield, 60), menuItemId,
    };
  }

  const usedIn = (r) => all().filter((x) => x.id !== r.id && (x.ingredients || []).some((i) => i.recipeId === r.id)).map((x) => ({ id: x.id, name: x.name })).sort((a, b) => a.name.localeCompare(b.name));
  const batchable = (r) => r.kind === 'beverage' && !isSubSection(r.section) && (r.ingredients || []).length > 0;
  function summary(r) {
    return { id: r.id, name: r.name, kind: r.kind, section: r.section, prices: r.prices || [], mark: r.mark || '', glass: r.glass || '', ingredients: (r.ingredients || []).length,
      menuItemId: r.menuItemId || null, updatedAt: r.updatedAt || r.createdAt || null, batchable: batchable(r) };
  }
  function view(r, viewer) {
    if (!r) return null;
    const ounces = ouncesRecipe(r.ingredients || []);
    const item = r.menuItemId ? store.get('menuItems', r.menuItemId) : null;
    return {
      ...summary(r), method: r.method || [], garnish: r.garnish || '', notes: r.notes || '', yield: r.yield || '',
      ingredients: (r.ingredients || []).map((i) => {
        const sub = i.recipeId ? get(i.recipeId) : null;
        const p = i.productId ? product(i.productId) : null;
        const line = readLine(i, { ounces, productCategory: p?.category || '' });
        const def = batchDefault(i.name, p?.category || '');
        return { ...i, recipe: sub ? { id: sub.id, name: sub.name } : null, product: p ? { id: p.id, name: p.name, category: p.category || 'other' } : null,
          inBatch: line.include && line.ml != null, batchByDefault: def.include, batchWhy: line.why, assumedOz: line.assumedOz };
      }),
      usedIn: usedIn(r), menuItem: item ? { id: item.id, name: item.name, photoId: item.photos?.[0]?.id || null } : null,
      updatedBy: r.updatedBy ? { id: r.updatedBy, name: nameOf(r.updatedBy) } : null, canEdit: !!viewer && canEdit(viewer),
    };
  }
  function sections() {
    const used = all().map((r) => [r.kind, r.section]);
    const out = { beverage: [...BEVERAGE_SECTIONS], food: [...FOOD_SECTIONS] };
    for (const [k, s] of used) if (s && out[k] && !out[k].some((x) => recipeKey(x) === recipeKey(s))) out[k].push(s);
    return out;
  }
  /** Link ingredients without a sub-recipe to the recipe with the same name (an import, a new syrup). */
  function linkByName(ids) {
    const byKey = new Map(all().map((r) => [recipeKey(r.name), r]));
    for (const id of ids) {
      const r = get(id);
      if (!r) continue;
      let changed = false;
      const ingredients = (r.ingredients || []).map((i) => {
        if (i.recipeId) return i;
        const sub = byKey.get(recipeKey(i.name));
        if (!sub || sub.id === r.id || loops(r.id, [{ recipeId: sub.id }])) return i;
        changed = true;
        return { ...i, recipeId: sub.id };
      });
      if (changed) store.update('recipes', r.id, { ingredients });
    }
  }

  const methods = {
    'recipes.list': (actor, a = {}) => {
      needAuth(actor);
      const q = recipeKey(a.q);
      const list = all().filter((r) => (!KINDS.includes(a.kind) || r.kind === a.kind) && (!q || recipeKey(`${r.name} ${(r.ingredients || []).map((i) => i.name).join(' ')}`).includes(q)))
        .sort((x, y) => x.kind.localeCompare(y.kind) || String(x.section).localeCompare(String(y.section)) || x.name.localeCompare(y.name)).map(summary);
      return { recipes: list, sections: sections(), canEdit: canEdit(actor), batchLiters: BATCH_LITERS, lang: langOf(fresh(actor)) };
    },
    'recipes.get': (actor, a = {}) => {
      needAuth(actor);
      const r = get(a.id);
      if (!r) fail(404, 'Recipe not found');
      return view(r, actor);
    },
    'recipes.save': (actor, a = {}) => {
      needEdit(actor);
      const cur = a.id ? get(a.id) : null;
      if (a.id && !cur) fail(404, 'Recipe not found');
      const doc = cleanRecipe(a, cur);
      if (cur && loops(cur.id, doc.ingredients)) fail(400, 'A recipe can’t use itself, even through another recipe');
      const clash = all().find((r) => r.id !== cur?.id && recipeKey(r.name) === recipeKey(doc.name));
      if (clash) fail(409, 'There’s already a recipe with that name');
      const saved = cur ? store.update('recipes', cur.id, { ...doc, updatedAt: iso(), updatedBy: actor.id })
        : store.insert('recipes', { id: uid('rcp'), ...doc, createdAt: iso(), createdBy: actor.id, updatedAt: iso(), updatedBy: actor.id });
      return view(saved, actor);
    },
    'recipes.delete': (actor, a = {}) => {
      needEdit(actor);
      const r = get(a.id);
      if (!r) fail(404, 'Recipe not found');
      // Recipes that used it keep the ingredient's name, without the link.
      for (const x of all()) if ((x.ingredients || []).some((i) => i.recipeId === r.id)) store.update('recipes', x.id, { ingredients: x.ingredients.map((i) => (i.recipeId === r.id ? { ...i, recipeId: null } : i)) });
      store.remove('recipes', r.id);
      return { ok: true, id: r.id };
    },
    /** The batch version: { id, drinks } or { id, liters }. Read-only; anyone who can read the recipe. */
    'recipes.batch': (actor, a = {}) => {
      needAuth(actor);
      const r = get(a.id);
      if (!r) fail(404, 'Recipe not found');
      const liters = Number(a.liters), drinks = Number(a.drinks);
      if (a.liters != null && !(liters > 0 && liters <= 200)) fail(400, 'Pick a batch size from 0.1 to 200 liters');
      if (a.drinks != null && !(Number.isInteger(drinks) && drinks >= 1 && drinks <= 5000)) fail(400, 'Pick from 1 to 5000 drinks');
      // equal: every oz becomes 1 L; quart: a quart container filled to the top
      const size = a.equal ? { equal: true } : a.quart ? { liters: QUART_LITERS, fill: true } : a.liters != null ? { liters } : { drinks: a.drinks != null ? drinks : 1 };
      return { id: r.id, name: r.name, glass: r.glass || '', garnish: r.garnish || '', method: r.method || [], ...computeBatch(r, size, { productCategoryOf }) };
    },
    /** What the editor can link to: menu items, catalog products, other recipes (sub-recipes). */
    'recipes.links': (actor) => {
      needEdit(actor);
      return {
        menuItems: store.list('menuItems').map((i) => ({ id: i.id, name: i.name, category: i.category || '' })).sort((a, b) => a.name.localeCompare(b.name)),
        products: store.list('products', (p) => p.status !== 'archived' && !p.mergedInto).map((p) => ({ id: p.id, name: p.name, category: p.category || 'other' })).sort((a, b) => a.name.localeCompare(b.name)),
        recipes: all().map((r) => ({ id: r.id, name: r.name, section: r.section, kind: r.kind })).sort((a, b) => a.name.localeCompare(b.name)),
        units: UNITS,
      };
    },
  };
  // Recipe study (fill in the measurements; 3 passes = mastered): recipes.study.* (core/recipe-study.js).
  Object.assign(methods, recipeStudyApi({ store, now, fail }).methods);
  return { methods, linkByName, canEdit, view };
}

/** A recipe's ingredients as one line each (the import's text form; matching an import against what's saved). */
export const ingredientsText = (ings) => (ings || []).map(ingredientLine).join('\n');
export { priceText };
