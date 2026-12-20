// Recipes: amounts, units and the batch version of a cocktail. Pure functions, no I/O: the server (core/recipes.js,
// the recipes.batch RPC and the get_batch tool), the web page (web/src/pages/Recipes.jsx) and the tests share them.
//
// Amounts are kept as typed (".75", "1 1/2", "½") and read with parseAmount. Units are normalized with unitOf ("oz",
// "ounces" → oz; "dashes" → dash; "bsp" → barspoon…). Volumes convert to milliliters: 1 oz = 29.5735 ml, a dash ≈ 0.9 ml,
// a barspoon ≈ 5 ml, tsp 4.93, tbsp 14.79, cup 236.59, cl 10, L 1000.
//
// The batch (spirits and liqueurs only, the same ratios, in metric):
//   - what goes in: an ingredient's own "in batch" tick wins (a manager's override, both ways); otherwise the linked
//     product's catalog category (Spirits → in, anything else → out); otherwise the words in its name: spirits (vodka, gin,
//     rum, tequila, mezcal, whisk(e)y, bourbon, rye, scotch, brandy, cognac, pisco…) and liqueurs / amari / aperitivo
//     liqueurs (liqueur, crème de, triple sec, Cointreau, St-Germain, Chartreuse, amaro, Campari, Aperol, Cappelletti,
//     Fernet…) go in. Wine-based and fortified bottles (vermouth, sake, sherry, port, quinquina, Lillet…) stay out by
//     default, like juices, syrups, nectars, purées, egg white, cream, foams, sparkling tops, sodas, bitters, tea and
//     garnish. When a spirit word and a mixer word are both in the name, the last one wins ("tea-infused gin" is gin,
//     "bourbon syrup" is a syrup).
//   - only volumes batch: a count (an egg white, a tea bag) is a fresh ingredient unless it's ticked.
//   - a missing unit in a cocktail whose other lines are ounces is read as oz and flagged (".5 Sage Syrup").
//   - size: a number of drinks, or a target volume in liters (the number of drinks it makes is worked out).
//   - rounding: each batch line to the nearest 1 ml under 100 ml, to the nearest 5 ml from 100 ml up; the total is the
//     sum of the rounded lines; liters to 3 decimals. Per drink: pour X ml of batch (to the ml), then the fresh ingredients
//     in their own units.

export const OZ_ML = 29.5735;
/** Milliliters in one of each volume unit. */
export const VOLUME_ML = { oz: OZ_ML, ml: 1, cl: 10, l: 1000, dash: 0.9, barspoon: 5, tsp: 4.92892, tbsp: 14.7868, cup: 236.588, drop: 0.05, qt: 946.353, pt: 473.176, gal: 3785.41 };
/** Units the editor offers (stored ids). */
export const UNITS = ['oz', 'ml', 'cl', 'l', 'dash', 'barspoon', 'tsp', 'tbsp', 'cup', 'drop', 'g', 'kg', 'lb', 'each', 'leaf', 'sprig', 'slice', 'wedge', 'bag', 'spray', 'top', 'rinse', 'pinch', 'qt', 'pt', 'gal'];
const UNIT_WORDS = {
  oz: ['oz', 'oz.', 'ozs', 'ounce', 'ounces', 'fl oz', 'fl. oz', 'fl.oz', 'onza', 'onzas'], ml: ['ml', 'mls', 'milliliter', 'milliliters', 'millilitre', 'millilitres', 'mililitro', 'mililitros'],
  cl: ['cl', 'centiliter', 'centiliters'], l: ['l', 'lt', 'ltr', 'liter', 'liters', 'litre', 'litres', 'litro', 'litros'],
  dash: ['dash', 'dashes', 'ds', 'dsh', 'chorrito', 'chorritos'], barspoon: ['barspoon', 'barspoons', 'bar spoon', 'bar spoons', 'bsp', 'bsps', 'b/s'],
  tsp: ['tsp', 'tsps', 'teaspoon', 'teaspoons', 'cucharadita', 'cucharaditas'], tbsp: ['tbsp', 'tbsps', 'tablespoon', 'tablespoons', 'cucharada', 'cucharadas'],
  cup: ['cup', 'cups', 'c', 'taza', 'tazas'], drop: ['drop', 'drops', 'gota', 'gotas'], g: ['g', 'gr', 'gram', 'grams', 'gramo', 'gramos'], kg: ['kg', 'kgs', 'kilo', 'kilos'],
  lb: ['lb', 'lbs', 'pound', 'pounds', 'libra', 'libras'], each: ['each', 'ea', 'pc', 'pcs', 'piece', 'pieces', 'pieza', 'piezas'], leaf: ['leaf', 'leaves', 'hoja', 'hojas'],
  sprig: ['sprig', 'sprigs', 'ramita', 'ramitas'], slice: ['slice', 'slices', 'rebanada', 'rebanadas'], wedge: ['wedge', 'wedges', 'gajo', 'gajos'], bag: ['bag', 'bags', 'bolsita', 'bolsitas'],
  spray: ['spray', 'sprays', 'spritz', 'mist', 'atomizer'], top: ['top', 'top with', 'topped with', 'top off with', 'completar con'], rinse: ['rinse', 'rinsed'], pinch: ['pinch', 'pinches', 'pizca', 'pizcas'],
  qt: ['qt', 'qts', 'quart', 'quarts'], pt: ['pt', 'pts', 'pint', 'pints'], gal: ['gal', 'gals', 'gallon', 'gallons', 'galon', 'galones'],
};
const UNIT_OF = new Map(Object.entries(UNIT_WORDS).flatMap(([id, ws]) => ws.map((w) => [w, id])));
/** A unit as written → its id ('' when it isn't one). */
export const unitOf = (v) => UNIT_OF.get(String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ')) || '';
/** Words that can start an ingredient line as its unit, longest first (for the import's reader). */
export const UNIT_PHRASES = [...UNIT_OF.keys()].sort((a, b) => b.length - a.length);
export const isVolume = (unit) => unit in VOLUME_ML;

const FRACTIONS = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875, '⅕': 0.2 };
/** An amount as typed → a number, or null. ".75", "1 1/2", "1-1/2", "1½", "½", "3/4", "1,5", "2". */
export function parseAmount(v) {
  let s = String(v ?? '').trim().replace(/⁄/g, '/');
  if (!s) return null;
  let total = 0;
  const frac = s.match(/[½¼¾⅓⅔⅛⅜⅝⅞⅕]$/);
  if (frac) { total += FRACTIONS[frac[0]]; s = s.slice(0, -1).replace(/[\s-]+$/, ''); if (!s) return round4(total); }
  let m;
  if ((m = s.match(/^(\d+)(?:\s+|-)(\d+)\/(\d+)$/))) return +m[3] ? round4(total + +m[1] + +m[2] / +m[3]) : null;
  if ((m = s.match(/^(\d+)\/(\d+)$/))) return +m[2] ? round4(total + +m[1] / +m[2]) : null;
  if ((m = s.match(/^(\d*)[.,](\d+)$/))) return round4(total + Number(`${m[1] || '0'}.${m[2]}`));
  if ((m = s.match(/^\d+$/))) return round4(total + Number(s));
  return null;
}
const round4 = (n) => Math.round(n * 10000) / 10000;

const fold = (v) => String(v ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
// Liqueurs, amari and aperitivo liqueurs: in the batch whatever else the name says.
const LIQUEUR = ['liqueur', 'liquore', 'licor', 'creme de', 'triple sec', 'curacao', 'cointreau', 'grand marnier', 'st germain', 'st-germain', 'st. germain', 'saint germain',
  'chartreuse', 'benedictine', 'maraschino', 'luxardo', 'amaretto', 'kahlua', 'frangelico', 'drambuie', 'galliano', 'strega', 'chambord', 'midori', 'allspice dram', 'pimento dram',
  'amaro', 'amari', 'aperitivo', 'aperol', 'campari', 'cappelletti', 'fernet', 'cynar', 'averna', 'montenegro', 'nonino', 'ramazzotti', 'suze', 'salers', 'limoncello', 'pastis',
  'pernod', 'ricard', 'kummel', 'ancho reyes', 'licor 43', 'jagermeister', 'falernum liqueur', 'absinthe', 'absinthe', 'sambuca', 'ouzo', 'schnapps', 'kirsch'];
// Spirits: in the batch unless a mixer word comes after them in the name.
const SPIRIT = ['vodka', 'gin', 'genever', 'rum', 'rhum', 'ron', 'cachaca', 'tequila', 'mezcal', 'sotol', 'raicilla', 'blanco', 'reposado', 'anejo', 'whisky', 'whiskey', 'bourbon',
  'rye', 'scotch', 'brandy', 'cognac', 'armagnac', 'calvados', 'applejack', 'pisco', 'grappa', 'eau de vie', 'aquavit', 'akvavit', 'baijiu', 'soju', 'shochu', 'arak', 'overproof',
  'liquor', 'spirit', 'spirits'];
// Wine-based and fortified: out by default (a manager can tick them in).
const FORTIFIED = ['vermouth', 'vermut', 'sake', 'sherry', 'jerez', 'port', 'porto', 'madeira', 'marsala', 'quinquina', 'lillet', 'cocchi', 'americano', 'wine', 'vino', 'mirin', 'dubonnet'];
// Mixers and the rest: out.
const MIXER = ['juice', 'jugo', 'zumo', 'syrup', 'sirope', 'jarabe', 'nectar', 'puree', 'shrub', 'cordial', 'soda', 'tonic', 'sparkling', 'champagne', 'prosecco', 'cava', 'cream', 'milk',
  'egg', 'eggs', 'aquafaba', 'foam', 'water', 'agua', 'tea', 'te', 'coffee', 'espresso', 'cola', 'ginger beer', 'ginger ale', 'beer', 'bitters', 'saline', 'salt', 'sugar', 'honey',
  'agave', 'garnish', 'ice', 'oleo', 'oleo saccharum', 'brine', 'leaves', 'leaf', 'bag', 'bags'];

/** Where the last of these words is in a folded name (-1 when none): whole words, multi-word phrases as phrases. */
function lastHit(name, words) {
  let at = -1;
  for (const w of words) {
    const re = new RegExp(`(^|[^a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-z])`, 'g');
    for (let m; (m = re.exec(name));) at = Math.max(at, m.index + m[1].length);
  }
  return at;
}

/**
 * Does this ingredient go in the batch by default (before a manager's tick)? → { include, why }
 * why: 'product' (the linked product's category) | 'liqueur' | 'spirit' | 'fortified' | 'mixer' | 'none'.
 * productCategory: the linked catalog product's category id ('spirits', 'wine', …) or its name, or ''.
 */
export function batchDefault(name, productCategory = '') {
  const cat = fold(productCategory);
  if (cat) {
    const spirit = /spirit|liquor|liqueur|licor|amaro/.test(cat);
    return { include: spirit, why: 'product' };
  }
  const n = fold(name).replace(/[’'`]/g, '');
  if (lastHit(n, LIQUEUR) >= 0) return { include: true, why: 'liqueur' };
  const mixer = lastHit(n, MIXER);
  const fortified = lastHit(n, FORTIFIED);
  const spirit = lastHit(n, SPIRIT);
  if (spirit >= 0 && spirit > Math.max(mixer, fortified)) return { include: true, why: 'spirit' };
  if (mixer >= 0 || fortified >= 0) return { include: false, why: fortified > mixer ? 'fortified' : 'mixer' };
  return { include: false, why: 'none' };
}

// Ingredients counted, not measured, when they have no unit ("1 tea bag", "12 mint leaves", "egg white").
const COUNT_WORDS = /\b(bags?|egg|eggs|egg whites?|yolks?|leaf|leaves|sprigs?|wedges?|slices?|wheels?|peels?|twists?|cherr(y|ies)|olives?|cubes?|pieces?|berr(y|ies)|pods?|sticks?|cloves?|stars?|hojas?)\b/i;
export const isCountName = (name) => COUNT_WORDS.test(String(name || ''));

/** Does a cocktail measure in ounces (most of its lines with a unit are oz)? Then a line without a unit is oz too. */
export function ouncesRecipe(ingredients = []) {
  const units = ingredients.map((i) => unitOf(i.unit) || i.unit).filter(Boolean);
  const oz = units.filter((u) => u === 'oz').length;
  return oz > 0 && oz >= units.length / 2;
}

/**
 * One ingredient line, read: { qty, unit, ml (per drink, null when it isn't a volume), assumedOz, include, why, override }.
 * opts: { ounces (the recipe measures in oz), productCategory }
 */
export function readLine(ing, { ounces = false, productCategory = '' } = {}) {
  const qty = parseAmount(ing.amount);
  let unit = unitOf(ing.unit) || (UNITS.includes(ing.unit) ? ing.unit : '');
  let assumedOz = false;
  if (!unit && qty != null && ounces && !isCountName(ing.name) && qty <= 6) { unit = 'oz'; assumedOz = true; }
  const ml = qty != null && isVolume(unit) ? qty * VOLUME_ML[unit] : null;
  const def = batchDefault(ing.name, productCategory);
  const override = typeof ing.batch === 'boolean' ? ing.batch : null;
  const include = override ?? (def.include && (ml != null || qty == null)); // an included word with no amount is flagged below
  return { qty, unit, ml, assumedOz, include, why: override !== null ? 'override' : ml == null && qty != null && def.include ? 'count' : def.why, override, byDefault: def.include };
}

/** Round a batch line: to 1 ml under 100 ml, to 5 ml from 100 ml up. */
export const roundMl = (ml) => (ml < 100 ? Math.round(ml) : Math.round(ml / 5) * 5);
/** Liters to 3 decimals (no trailing zeros). */
export const litersOf = (ml) => Math.round(ml) / 1000;
const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;

/** Batch sizes the panel offers. */
export const BATCH_LITERS = [1, 1.75, 3];
/** A quart container (a deli quart, 32 US fl oz), batched to fill it to the top. */
export const QUART_ML = 32 * OZ_ML;
export const QUART_LITERS = QUART_ML / 1000;
/** Rounded down, like roundMl: a batch that fills a container never comes out over it. */
const floorMl = (ml) => (ml < 100 ? Math.floor(ml + 1e-9) : Math.floor((ml + 1e-9) / 5) * 5);

/**
 * The batch version of a cocktail.
 * recipe: { ingredients: [{ amount, unit, name, note, batch?, productId? }] }
 * size: { equal: true } (the default view: every ounce becomes a liter, so 2 oz → 2 L), { drinks } or { liters }
 *   ({ liters, fill: true }: to fill a container, so each line rounds down and the batch never overflows it)
 * productCategoryOf(productId) → the linked product's category (or '')
 * → { mode, drinks, drinksWhole, liters, lines: [{ name, perDrinkMl, ml, liters, oz }], totalMl, totalLiters,
 *     perDrinkMl, perDrinkOz, fresh: [{ amount, unit, name, note }], warnings: [{ code, name }], empty }
 */
export function computeBatch(recipe, size = {}, { productCategoryOf = () => '' } = {}) {
  const ings = Array.isArray(recipe?.ingredients) ? recipe.ingredients : [];
  const ounces = ouncesRecipe(ings);
  const read = ings.map((ing) => ({ ing, r: readLine(ing, { ounces, productCategory: ing.productId ? productCategoryOf(ing.productId) : '' }) }));
  const warnings = [];
  for (const { ing, r } of read) {
    if (r.assumedOz) warnings.push({ code: 'assumedOz', name: ing.name });
    if (r.include && r.ml == null) warnings.push({ code: r.qty == null ? 'noAmount' : 'notVolume', name: ing.name });
  }
  const batch = read.filter(({ r }) => r.include && r.ml != null);
  const perDrink = batch.reduce((t, { r }) => t + r.ml, 0);
  const wantLiters = Number(size.liters);
  const wantDrinks = Number(size.drinks);
  const mode = size.equal ? 'equal' : wantLiters > 0 ? 'liters' : 'drinks';
  // oz → L: the same number, in liters (1 L ÷ 1 oz ≈ 33.8 drinks), so each batch line reads like the recipe card.
  let drinks = mode === 'equal' ? 1000 / OZ_ML : mode === 'liters' ? (perDrink > 0 ? (wantLiters * 1000) / perDrink : 0) : wantDrinks > 0 ? wantDrinks : 1;
  drinks = Math.min(drinks, 100000);
  const lines = batch.map(({ ing, r }) => {
    const ml = mode === 'equal' && r.unit === 'oz' ? Math.round((r.ml / OZ_ML) * 1000) : (mode === 'liters' && size.fill ? floorMl : roundMl)(r.ml * drinks);
    return { name: ing.name, note: ing.note || '', amount: ing.amount, unit: r.unit, perDrinkMl: r2(r.ml), ml, liters: litersOf(ml), oz: r1(ml / OZ_ML) };
  });
  const totalMl = lines.reduce((t, l) => t + l.ml, 0);
  const fresh = read.filter(({ r }) => !(r.include && r.ml != null)).map(({ ing, r }) => ({ amount: ing.amount || '', unit: r.assumedOz ? 'oz' : ing.unit || '', name: ing.name, note: ing.note || '', ...(r.assumedOz ? { assumedOz: true } : {}) }));
  return {
    mode, drinks: r1(drinks), drinksWhole: Math.floor(drinks + 1e-9), liters: mode === 'liters' ? wantLiters : litersOf(totalMl),
    lines, totalMl, totalLiters: litersOf(totalMl), perDrinkMl: Math.round(perDrink), perDrinkOz: r2(perDrink / OZ_ML), fresh, warnings, empty: !lines.length,
  };
}

/** "1.75 L" / "1,75 L" */
export const fmtLiters = (l, lang = 'en') => `${String(Math.round(l * 1000) / 1000).replace('.', lang === 'es' ? ',' : '.')} L`;
