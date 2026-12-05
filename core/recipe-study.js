// Recipe study: fill-in-the-blank drills on the bar's drink recipes. Each drink is shown with its glass, garnish,
// method and ingredient names, and every measured amount is a blank. Get every blank right and that's a pass; three
// passes and the drink is mastered. Anyone can start over on one drink or on all of them.
// core/service.js merges these RPCs in (after recipes.*); the web page is web/src/pages/RecipeStudy.jsx (#/recipes/study).
//
// Collection `recipeStudy` (one per person, id = their user id):
//   { userId, items: { [recipeId]: { passes, tries, lastPct, at, masteredAt } }, updatedAt }
// Answers are checked here, not in the browser, so passes can't be faked. Amounts compare as numbers ("3/4" = ".75" =
// "0.75"; Spanish "0,75" too), using the same reader as the batch math (core/recipe-batch.js).
import { parseAmount } from './recipe-batch.js';
import { isSubSection } from './recipes.js';

export const STUDY_PASSES = 3; // passes to master a drink

/** The ingredients of a recipe that become blanks: the ones with an amount that reads as a number. */
export const blanksOf = (r) => (r?.ingredients || []).filter((i) => parseAmount(i.amount) != null);
/** Is this answer the same amount? */
export const sameAmount = (answer, amount) => {
  const a = parseAmount(String(answer ?? '').trim()), b = parseAmount(amount);
  return a != null && b != null && Math.abs(a - b) < 0.001;
};
/** Can this recipe be studied? Beverage, not a sub-recipe, at least one measured ingredient. */
export const studiable = (r) => !!r && r.kind === 'beverage' && !isSubSection(r.section) && blanksOf(r).length > 0;

export function recipeStudyApi({ store, now, fail }) {
  const needAuth = (a) => { if (!a) fail(401, 'Please sign in'); };
  const iso = () => now().toISOString();
  const progressOf = (userId) => store.get('recipeStudy', userId)?.items || {};
  function save(userId, items) {
    const doc = { userId, items, updatedAt: iso() };
    if (store.get('recipeStudy', userId)) store.update('recipeStudy', userId, doc); else store.insert('recipeStudy', { id: userId, ...doc });
  }
  const stateOf = (p) => ({ passes: Math.min(p?.passes || 0, STUDY_PASSES), tries: p?.tries || 0, lastPct: p?.lastPct ?? null, mastered: (p?.passes || 0) >= STUDY_PASSES, at: p?.at || null });
  /** A drink as a drill: amounts left out, everything else shown. */
  const drill = (r, p) => ({
    id: r.id, name: r.name, section: r.section, glass: r.glass || '', garnish: r.garnish || '', method: r.method || [],
    ingredients: (r.ingredients || []).map((i) => {
      const blank = parseAmount(i.amount) != null;
      return { id: i.id, name: i.name, unit: i.unit || '', note: i.note || '', blank, amount: blank ? '' : i.amount || '' };
    }),
    ...stateOf(p),
  });
  function view(userId) {
    const prog = progressOf(userId);
    const drinks = store.list('recipes', studiable).sort((a, b) => a.section.localeCompare(b.section) || a.name.localeCompare(b.name)).map((r) => drill(r, prog[r.id]));
    return { passesToMaster: STUDY_PASSES, drinks, total: drinks.length, mastered: drinks.filter((d) => d.mastered).length };
  }

  const methods = {
    /** Every drink to study, with your progress. Amounts are never sent. */
    'recipes.study.get': (actor) => { needAuth(actor); return view(actor.id); },
    /** Hand in one try: answers is { [ingredientId]: "1 1/2" }. Every blank right is a pass. Shows the right amounts after. */
    'recipes.study.check': (actor, { id, answers } = {}) => {
      needAuth(actor);
      const r = typeof id === 'string' ? store.get('recipes', id) : null;
      if (!studiable(r)) fail(404, 'Recipe not found');
      const given = answers && typeof answers === 'object' ? answers : {};
      const results = blanksOf(r).map((i) => ({ id: i.id, answer: String(given[i.id] ?? '').slice(0, 12), amount: i.amount, unit: i.unit || '', correct: sameAmount(given[i.id], i.amount) }));
      const right = results.filter((x) => x.correct).length;
      const passed = right === results.length;
      const items = { ...progressOf(actor.id) };
      const cur = items[r.id] || { passes: 0, tries: 0 };
      const wasMastered = (cur.passes || 0) >= STUDY_PASSES;
      const passes = passed ? Math.min((cur.passes || 0) + 1, STUDY_PASSES) : cur.passes || 0;
      items[r.id] = { passes, tries: (cur.tries || 0) + 1, lastPct: Math.round((right / results.length) * 100), at: iso(), masteredAt: passes >= STUDY_PASSES ? cur.masteredAt || iso() : null };
      save(actor.id, items);
      return { id: r.id, passed, right, total: results.length, results, ...stateOf(items[r.id]), justMastered: !wasMastered && passes >= STUDY_PASSES };
    },
    /** Start over: one drink (id) or every drink. Only your own progress. */
    'recipes.study.reset': (actor, { id } = {}) => {
      needAuth(actor);
      const items = { ...progressOf(actor.id) };
      if (id) delete items[id]; else for (const k of Object.keys(items)) delete items[k];
      save(actor.id, items);
      return view(actor.id);
    },
  };
  return { methods };
}
