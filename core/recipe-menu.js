// Recipes → Menu training: a recipe becomes (or updates) a menu study guide item, so drinks get flashcards, quizzes and
// the ingredient decks like dishes do. core/service.js merges these RPCs in (new RPCs only: no existing answer changes).
//
//   recipes.menuPreview  { recipeIds? | kind?, sections?: { [recipeId]: section } }  → what a sync would do, per recipe:
//                        new | update | unchanged, with every field's before → after and whether a manager wrote it
//   recipes.menuSync     { items: [{ recipeId, section?, fields?: [field] }] }        → does it, answers the preview again
//
// Managers and up (the same rule as editing menu items: menu.save). What a recipe fills in on its item:
//   name            the recipe's name
//   category        the menu section: picked in the preview; by default the menu's section with the recipe's section name,
//                   else Mocktails (spirit-free and zero-proof sections) / Beer / Wine / Cocktails, or Mains for food
//   keyIngredients  the recipe's ingredient names, in its order ("What's in it" on the item, the memory cues)
//   price           the recipe's first price, when it has one
//   howMade         the item's recipe group ("How it's made", for the kitchen and bar by default): the ingredients with
//                   amounts, the method's steps, then "Glass: …" and "Garnish: …"
// Recipes have no photos of their own (a recipe shows its menu item's), so nothing to copy there.
//
// The link is kept both ways: recipeId on the menu item, menuItemId on the recipe. The item also keeps recipeSync
// { recipeId, at, by, values: { [field]: what the last sync wrote } }. A field whose value is still what the last sync
// wrote (or empty) follows the recipe; a field someone changed in Menu training since ('edited') is only written when the
// manager ticks it in the preview, which shows the change first. A recipe with no link whose name matches an existing
// menu item is matched to it, every differing field counting as manager-written. Nothing is ever overwritten silently.
import { isSubSection } from './recipes.js';
import { priceText } from './training.js';

export const SYNC_FIELDS = ['name', 'category', 'keyIngredients', 'price', 'howMade'];
const SAFE = new Set(['fill', 'update']);

const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const key = (v) => String(v ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const same = (a, b) => !!key(a) && key(a) === key(b);
const uniq = (arr) => arr.filter((x, i) => x && arr.findIndex((y) => same(x, y)) === i);
const eq = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length)
  || (typeof v === 'object' && !Array.isArray(v) && !v.yield && !(v.ingredients || []).length && !(v.steps || []).length);

/** A recipe's "How it's made" as the menu item stores it (the same limits menu.save keeps). */
export function howMadeOf(r) {
  const ingredients = (r.ingredients || []).map((g) => ({ qty: text([g.amount, g.unit].filter(Boolean).join(' '), 30), item: text(g.note ? `${g.name} (${g.note})` : g.name, 80) }))
    .filter((g) => g.item).slice(0, 60);
  const steps = [...(r.method || []), r.glass ? `Glass: ${r.glass}` : '', r.garnish ? `Garnish: ${r.garnish}` : ''].map((s) => text(s, 600)).filter(Boolean).slice(0, 40);
  return { yield: text(r.yield, 80), ingredients, steps };
}
/** The menu item's own "How it's made", in the same shape. */
const itemHowMade = (it) => ({ yield: text(it.recipe?.yield, 80), ingredients: (it.recipe?.ingredients || []).map((g) => ({ qty: text(g.qty, 30), item: text(g.item, 80) })), steps: (it.recipe?.steps || []).map((s) => text(s, 600)) });
const howText = (h) => [h.yield, ...h.ingredients.map((g) => [g.qty, g.item].filter(Boolean).join(' ')), ...h.steps].filter(Boolean).join('\n');
/** A field's value as people read it in the preview. */
function shown(field, v) {
  if (v == null) return '';
  if (field === 'price') return priceText(v);
  if (field === 'keyIngredients') return (v || []).join(', ');
  if (field === 'howMade') return howText(v);
  return String(v);
}

export function recipeMenuApi({ store, api, fail, now, isMgr, helpers }) {
  const iso = () => now().toISOString();
  const needMgr = (a) => { if (!a) fail(401, 'Please sign in'); if (!isMgr(a)) fail(403, 'Managers only'); };
  const recipe = (id) => (typeof id === 'string' ? store.get('recipes', id) : null);

  /** Every section a drink can go in: the menu's own, then the usual ones. */
  function sections() {
    const items = store.list('menuItems');
    return uniq([...helpers.categoriesOf(items), ...helpers.config().categoryOrder, 'Cocktails', 'Mocktails']).map((c) => text(c, 40));
  }
  function defaultSection(r, cats = sections()) {
    // The menu's own sections first (a section only in the default order isn't on this menu yet).
    const used = helpers.categoriesOf(store.list('menuItems'));
    const find = (...names) => [...used, ...cats].find((c) => names.some((n) => same(c, n)));
    const findUsed = (...names) => used.find((c) => names.some((n) => same(c, n)));
    const own = find(r.section);
    if (own) return own;
    const sec = String(r.section || '');
    if (r.kind === 'food') return find('Mains', 'Entrees', 'Dishes') || 'Mains';
    if (/mocktail|spirit.?free|zero.?proof|non.?alc|alcohol.?free|sin alcohol/i.test(sec)) return findUsed('Mocktails', 'Non-alcoholic', 'Spirit-free', 'Zero proof') || 'Mocktails';
    if (/beer|cerveza/i.test(sec)) return find('Beer') || 'Beer';
    if (/wine|vino/i.test(sec)) return find('Wine') || 'Wine';
    return find('Cocktails') || 'Cocktails';
  }
  /** The item a recipe is linked to (or, unlinked, the one with its name). { item, match: 'link' | 'name' | null } */
  function itemFor(r) {
    const linked = (r.menuItemId && store.get('menuItems', r.menuItemId)) || store.list('menuItems', (i) => i.recipeId === r.id)[0];
    if (linked) return { item: linked, match: 'link' };
    const byName = store.list('menuItems', (i) => same(i.name, r.name) && (!i.recipeId || !recipe(i.recipeId)))[0];
    return byName ? { item: byName, match: 'name' } : { item: null, match: null };
  }
  /** What the recipe would put in each field. */
  function proposal(r, item, section) {
    const cat = text(section, 40) || (item ? item.category : defaultSection(r));
    return {
      name: text(r.name, 80), category: cat,
      keyIngredients: uniq((r.ingredients || []).map((g) => text(g.name, 60))).slice(0, 30),
      price: (r.prices || []).length ? Math.round(Number(r.prices[0]) * 100) / 100 : null,
      howMade: howMadeOf(r),
    };
  }
  const currentOf = (it) => ({ name: it.name, category: it.category, keyIngredients: it.keyIngredients || [], price: it.price ?? null, howMade: itemHowMade(it) });

  /** One recipe's row in the preview. */
  function rowFor(r, section) {
    const { item, match } = itemFor(r);
    const next = proposal(r, item, section);
    const base = { recipeId: r.id, name: r.name, kind: r.kind, recipeSection: r.section, section: next.category, menuItemId: item?.id || null, match };
    if (!item) {
      return { ...base, status: 'new', changes: SYNC_FIELDS.filter((f) => !isEmpty(next[f])).map((f) => ({ field: f, status: 'fill', before: '', after: shown(f, next[f]) })) };
    }
    const cur = currentOf(item);
    const snap = item.recipeSync?.recipeId === r.id ? item.recipeSync.values || {} : null;
    const changes = [];
    for (const f of SYNC_FIELDS) {
      if (f === 'category' && !text(section, 40)) continue; // an item stays in its section unless the manager picks another
      if (f === 'price' && next.price == null) continue; // a recipe without a price never clears the menu's
      if (eq(cur[f], next[f])) continue;
      const status = isEmpty(cur[f]) ? 'fill' : snap && f in snap && eq(cur[f], snap[f]) ? 'update' : 'edited';
      changes.push({ field: f, status, before: shown(f, cur[f]), after: shown(f, next[f]) });
    }
    return { ...base, status: changes.length ? 'update' : 'unchanged', changes };
  }
  function pickRecipes(a) {
    const ids = Array.isArray(a.recipeIds) ? a.recipeIds.filter((x) => typeof x === 'string').slice(0, 300) : null;
    if (ids?.length) return ids.map(recipe).filter(Boolean);
    const kind = a.kind === 'food' ? 'food' : 'beverage';
    return store.list('recipes', (r) => r.kind === kind && !isSubSection(r.section)).sort((x, y) => String(x.name).localeCompare(String(y.name)));
  }
  const preview = (a = {}) => {
    const picked = a.sections && typeof a.sections === 'object' ? a.sections : {};
    const rows = pickRecipes(a).map((r) => rowFor(r, picked[r.id]));
    return { rows, sections: sections(), counts: { new: rows.filter((x) => x.status === 'new').length, update: rows.filter((x) => x.status === 'update').length, unchanged: rows.filter((x) => x.status === 'unchanged').length } };
  };

  const methods = {
    'recipes.menuPreview': (actor, a = {}) => {
      needMgr(actor);
      return preview(a);
    },
    'recipes.menuSync': (actor, a = {}) => {
      needMgr(actor);
      const asks = (Array.isArray(a.items) ? a.items : []).slice(0, 300);
      if (!asks.length) fail(400, 'Pick at least one recipe');
      const out = { created: 0, updated: 0, unchanged: 0 };
      for (const ask of asks) {
        const r = recipe(ask?.recipeId);
        if (!r) fail(404, 'Recipe not found');
        const section = text(ask.section, 40);
        const row = rowFor(r, section);
        const { item } = itemFor(r);
        const next = proposal(r, item, section);
        const wanted = Array.isArray(ask.fields) ? new Set(ask.fields.filter((f) => SYNC_FIELDS.includes(f))) : null;
        let saved;
        const values = { ...(item?.recipeSync?.recipeId === r.id ? item.recipeSync.values : {}) };
        if (!item) {
          saved = api['menu.save'](actor, { name: next.name, category: next.category, keyIngredients: next.keyIngredients, price: next.price, recipe: next.howMade, description: '' });
          for (const f of SYNC_FIELDS) values[f] = next[f];
          out.created++;
        } else {
          // Safe changes go unless the manager unticked them; a manager-written field only when ticked.
          const write = row.changes.filter((c) => (wanted ? wanted.has(c.field) : SAFE.has(c.status)));
          for (const f of SYNC_FIELDS) if (eq(currentOf(item)[f], next[f])) values[f] = next[f];
          if (write.length) {
            const patch = Object.fromEntries(write.map((c) => (c.field === 'howMade' ? ['recipe', next.howMade] : [c.field, next[c.field]])));
            saved = api['menu.save'](actor, { ...item, ...patch, id: item.id });
            for (const c of write) values[c.field] = next[c.field];
            out.updated++;
          } else out.unchanged++;
        }
        const id = saved?.id || item.id;
        store.update('menuItems', id, { recipeId: r.id, recipeSync: { recipeId: r.id, at: iso(), by: actor.id, values } });
        if (r.menuItemId !== id) store.update('recipes', r.id, { menuItemId: id });
      }
      return { ...out, ...preview({ recipeIds: asks.map((x) => x.recipeId) }) };
    },
  };
  return { methods, defaultSection, howMadeOf };
}
