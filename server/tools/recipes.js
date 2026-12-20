// Recipes (core/recipes.js): look a recipe up, and the batch version of a cocktail in liters. Read-only: recipes are
// added and edited in the app (Recipes page), where a manager sees the whole editor.
import { z } from 'zod';
import { defineTool } from './registry.js';
import { fmtLiters } from '../../core/recipe-batch.js';
import { ingredientLine } from '../../core/recipe-import.js';

const norm = (s) => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const key = (s) => norm(s).replace(/[^a-z0-9]/g, '');

/** The recipe a name means: the same name, else the only one that contains it. */
async function find(ctx, { id, name }) {
  const list = (await ctx.read('recipes.list')).recipes;
  const partial = list.filter((r) => key(r.name).includes(key(name)));
  const hit = (id && list.find((r) => r.id === id)) || list.find((r) => key(r.name) === key(name)) || (partial.length === 1 ? partial[0] : null);
  return { hit, list };
}
const notFound = (name, list) => ({ summary: `No recipe called “${name}”.${list.length ? ` Some recipes: ${list.slice(0, 8).map((r) => r.name).join(', ')}.` : ''}`, data: { recipe: null } });
const brief = (r) => ({
  id: r.id, name: r.name, kind: r.kind, section: r.section, prices: r.prices, glass: r.glass || undefined, garnish: r.garnish || undefined,
  ingredients: r.ingredients.map((i) => ({ line: ingredientLine(i), ...(i.recipe ? { subRecipe: i.recipe.name } : {}), inBatch: i.inBatch })),
  method: r.method, notes: r.notes || undefined, yield: r.yield || undefined, usedIn: r.usedIn.length ? r.usedIn.map((x) => x.name) : undefined,
});

export default [
  defineTool({
    name: 'search_recipes',
    title: 'Search recipes',
    description: 'Find food and beverage recipes (cocktails, syrups and house-made, kitchen preps) by name or ingredient. Returns names, sections and prices; use get_recipe for one recipe in full.',
    input: {
      query: z.string().max(80).optional().describe('A name or an ingredient, e.g. "sour" or "mezcal"'),
      kind: z.enum(['beverage', 'food']).optional().describe('Only drinks or only food'),
    },
    feature: 'training', consent: 'menu',
    async handler(user, args, ctx) {
      const { recipes } = await ctx.read('recipes.list', { q: args.query || '', ...(args.kind ? { kind: args.kind } : {}) });
      const out = recipes.slice(0, 25).map((r) => ({ id: r.id, name: r.name, kind: r.kind, section: r.section, prices: r.prices, batchable: r.batchable }));
      return { summary: `${recipes.length} recipe(s)${args.query ? ` for “${args.query}”` : ''}.`, data: { recipes: out } };
    },
  }),
  defineTool({
    name: 'get_recipe',
    title: 'Get a recipe',
    description: 'One recipe in full: ingredients (amount, unit, name, note, sub-recipe, whether it goes in the batch), method, glass, garnish, notes, and which recipes use it.',
    input: { name: z.string().min(1).max(80).describe('The recipe\'s name, e.g. "Lantern Sour"'), id: z.string().max(40).optional() },
    feature: 'training', consent: 'menu',
    async handler(user, args, ctx) {
      const { hit, list } = await find(ctx, args);
      if (!hit) return notFound(args.name, list);
      const r = await ctx.read('recipes.get', { id: hit.id });
      return { summary: `${r.name}: ${r.ingredients.map(ingredientLine).join('; ')}.`, data: { recipe: brief(r) } };
    },
  }),
  defineTool({
    name: 'get_batch',
    title: 'Batch a cocktail',
    description: 'The batch version of a cocktail: only spirits and liqueurs, the same ratios, in milliliters and liters, for a number of drinks or a target volume '
      + '(e.g. 1, 1.75 or 3 liters, or a quart container filled full), plus what to pour per drink and the fresh ingredients to add to each drink.',
    input: {
      name: z.string().min(1).max(80).describe('The cocktail\'s name'),
      liters: z.number().positive().max(200).optional().describe('Target batch volume in liters, e.g. 1.75'),
      drinks: z.number().int().min(1).max(5000).optional().describe('Or: how many drinks'),
      quart: z.boolean().optional().describe('Or: fill a quart container (32 oz) to the top; amounts round down so it never overflows'),
      equal: z.boolean().optional().describe('oz → L: every ounce in the recipe becomes a liter (2 oz → 2 L). The default when no liters or drinks are given.'),
      id: z.string().max(40).optional(),
    },
    feature: 'training', consent: 'menu',
    async handler(user, args, ctx) {
      const { hit, list } = await find(ctx, args);
      if (!hit) return notFound(args.name, list);
      const b = await ctx.read('recipes.batch', { id: hit.id, ...(args.drinks ? { drinks: args.drinks } : args.quart ? { quart: true } : args.liters ? { liters: args.liters } : { equal: true }) });
      if (b.empty) return { summary: `${b.name} has nothing to batch (no spirits or liqueurs with an amount).`, data: b };
      const lines = b.lines.map((l) => `${l.name} ${l.ml} ml`).join(', ');
      const fresh = b.fresh.map((f) => ingredientLine(f)).join(', ');
      return {
        summary: `${b.name}, ${fmtLiters(b.totalLiters)} (${b.drinks} drinks): ${lines}. Per drink: pour ${b.perDrinkMl} ml of batch${fresh ? `, then add ${fresh}` : ''}.`,
        data: b,
      };
    },
  }),
];
