// Inventory control: the pure math (no I/O). core/inventory.js (the RPCs), server/inventory-routes.js (AI reading,
// the inventory helper), the tools and test/inventory.test.js share it.
//
// Units. Every product has a base unit: ml for anything with a volume size (liquor, wine, beer, mixers: "750 ml",
// "1 L", "24 × 12 oz" is a case of 12 oz cans → 354.9 ml each), else 'each'. A counted unit (a bottle, a can, an
// each) holds `perUnit` base units (750 for a 750 ml bottle, 1 for an each). Counts are kept in base units; screens
// show counted units (bottles, with partials in tenths: 3.4 bottles).
//
// Money is integer cents everywhere. Costs per base unit are kept as fractional cents (a 750 ml bottle at $21.00 is
// 2.8 cents per ml) and rounded only for display.
//
// Theoretical usage. Items sold (Toast's item mix, or an imported Product Mix / Item Selection Details export) are
// mapped to recipes (core/recipes.js). One item sold uses each ingredient's amount (oz → ml at 29.5735 ml/oz, dashes,
// barspoons… as core/recipe-batch.js converts them), times the mapping's multiplier (a "double" modifier is ×2). A
// sub-recipe (a house syrup, a batched cocktail) is used in proportion to its yield: 0.5 oz of a batch whose
// ingredients add up to 1 L uses 14.8/1000 of each of its ingredients. Ingredients link to library products by their
// productId, else by a sure name match (core/products.js sureMatch).
//
// Variance, per product, between two counts A → B:
//   expected = A + received (after A, up to B) − theoretical usage (sales after A, up to B)
//   variance = B − expected            (negative: missing — over-pouring, comps not rung, waste, theft)
//   variance % = variance ÷ theoretical usage;  variance $ = variance × the latest cost per base unit
// Expected on hand now = the last count + received since − usage since.
import { parseAmount, unitOf, VOLUME_ML, ouncesRecipe } from './recipe-batch.js';
import { parseSize } from './upc.js';
import { productLikeness, itemKey } from './smart-import.js';

export const OZ = 29.5735;
const fold = (v) => String(v ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
export const DAY = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------- money

/** "$1,234.50", "1234.5", 12.3, "(4.00)" → cents (integer), or null. */
export function toCents(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  let s = String(v).trim();
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s);
  s = s.replace(/[()$€£\s-]/g, '');
  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.'); // 1.234,50
  s = s.replace(/,/g, '');
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const c = Math.round(Number(s) * 100);
  return neg ? -c : c;
}
export const dollars = (cents) => (cents == null ? '' : `$${(cents / 100).toFixed(2)}`);
/** A number from a cell: "3.4", "3,4", "12" → number, or null. */
export function toNum(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).trim().replace(/\s/g, '').replace(/^(\d+),(\d{1,2})$/, '$1.$2').replace(/,/g, '');
  return /^-?\d*\.?\d+$/.test(s) ? Number(s) : null;
}

// ---------------------------------------------------------------- units

/**
 * A pack as written on an invoice or a product: "12/750ml", "12 x 750 ML", "6/1L", "24/12oz", "1.75L", "CS 12/750",
 * "24 × 12 oz" → { packQty, unitMl } (unitMl null when there's no volume; packQty 1 when no pack).
 */
export function parsePack(text) {
  const s = fold(text).replace(/,(\d)/g, '.$1');
  if (!s.trim()) return { packQty: 1, unitMl: null };
  const m = s.match(/(\d+)\s*(?:\/|x|×|\*|pk|pack|ct)\s*(\d+(?:\.\d+)?)\s*(ml|cl|l|lt|ltr|oz|fl\.?\s*oz)?(?![a-z])/);
  if (m) {
    const qty = Number(m[1]);
    let ml = null;
    if (m[3]) ml = parseSize(`${m[2]} ${m[3]}`)?.sizeMl || null;
    else if (Number(m[2]) >= 50) ml = Number(m[2]); // "12/750": ml
    return { packQty: qty > 0 && qty <= 500 ? qty : 1, unitMl: ml };
  }
  const only = s.match(/^(?:cs|case|pk|pack)?\s*(\d+)\s*(?:pk|pack|ct|count|cs)\b/);
  const size = parseSize(s);
  return { packQty: only ? Math.max(1, Number(only[1])) : 1, unitMl: size?.sizeMl || null };
}

/** A product's units: { base: 'ml' | 'each', perUnit, unitMl, packQty }. Overrides (core/inventory.js) win. */
export function unitInfo(product, override = null) {
  if (override?.unitMl > 0) return { base: 'ml', perUnit: override.unitMl, unitMl: override.unitMl, packQty: override.packQty || 1 };
  if (override?.base === 'each') return { base: 'each', perUnit: 1, unitMl: null, packQty: override.packQty || 1 };
  const pack = parsePack(product?.size || '');
  if (pack.unitMl) return { base: 'ml', perUnit: pack.unitMl, unitMl: pack.unitMl, packQty: pack.packQty };
  return { base: 'each', perUnit: 1, unitMl: null, packQty: pack.packQty };
}
/** Base units → counted units (bottles, cans, each), to a tenth. */
export const toUnits = (qtyBase, info) => round1((Number(qtyBase) || 0) / (info?.perUnit || 1));
/** Counted units (3.4 bottles) → base units. */
export const fromUnits = (units, info) => round1((Number(units) || 0) * (info?.perUnit || 1));
/** A partial bottle by weight: (gross g − empty bottle g) ÷ (full g − empty g), to a tenth. null when not enough to go on. */
export function partialByWeight(grossG, emptyG, fullG) {
  const g = Number(grossG), e = Number(emptyG), f = Number(fullG);
  if (!(g > 0) || !(e > 0) || !(f > e)) return null;
  return Math.max(0, Math.min(1, round1((g - e) / (f - e))));
}

// ---------------------------------------------------------------- recipes → product usage

/** A recipe's yield in ml from its text ("1 L", "750 ml", "About 3 cups", "1 quart"), or null. */
export function yieldMl(text) {
  const s = fold(text).replace(/about|approx\.?|approximately|makes|yields?|~/g, ' ').trim();
  const m = s.match(/(\d+(?:[.,]\d+)?(?:\s+\d+\/\d+)?|\d+\/\d+)\s*([a-z. ]+)/);
  if (!m) return null;
  const amount = parseAmount(m[1].replace(',', '.'));
  const word = m[2].trim().split(/\s+/)[0].replace(/\.$/, '');
  const unit = unitOf(word) || unitOf(m[2].trim());
  if (amount == null || !VOLUME_ML[unit]) return null;
  return round1(amount * VOLUME_ML[unit]);
}

/** One ingredient's amount in ml (volume units; a missing unit in an ounces recipe is oz), or null. */
export function ingredientMl(ing, ozRecipe = false) {
  const amount = parseAmount(ing?.amount);
  if (amount == null) return null;
  const unit = unitOf(ing.unit) || ing.unit || (ozRecipe ? 'oz' : '');
  return VOLUME_ML[unit] ? amount * VOLUME_ML[unit] : null;
}

/**
 * Product usage for `factor` servings of a recipe: Map(productId → base units), plus what couldn't be counted.
 * recipes: Map or object id → recipe. productOf(ing) → product or null (productId, else a sure name match).
 * infoOf(product) → unitInfo. Sub-recipes are followed (12 deep at most).
 */
export function recipeUsage(recipe, factor, { recipes, productOf, infoOf }, out = { usage: new Map(), missing: [] }, depth = 0) {
  if (!recipe || depth > 12 || !(factor > 0)) return out;
  const get = (id) => (recipes instanceof Map ? recipes.get(id) : recipes?.[id]);
  const oz = ouncesRecipe(recipe.ingredients || []);
  for (const ing of recipe.ingredients || []) {
    const ml = ingredientMl(ing, oz);
    if (ing.recipeId && get(ing.recipeId)) {
      const sub = get(ing.recipeId);
      const subMl = yieldMl(sub.yield) || batchVolume(sub);
      if (ml != null && subMl > 0) recipeUsage(sub, factor * (ml / subMl), { recipes, productOf, infoOf }, out, depth + 1);
      else if (ml == null && parseAmount(ing.amount) != null && unitOf(ing.unit) === 'each') recipeUsage(sub, factor * parseAmount(ing.amount), { recipes, productOf, infoOf }, out, depth + 1);
      else out.missing.push({ recipe: recipe.name, ingredient: ing.name, why: 'subYield' });
      continue;
    }
    const p = productOf(ing);
    if (!p) continue; // juice, egg white, garnish not in the library: not tracked
    const info = infoOf(p);
    let base = null;
    if (info.base === 'ml' && ml != null) base = ml * factor;
    else if (info.base === 'each') {
      const n = parseAmount(ing.amount);
      if (n != null && (!ing.unit || ['each', 'slice', 'wedge', 'leaf', 'sprig', 'bag'].includes(unitOf(ing.unit) || ing.unit))) base = n * factor;
    }
    if (base == null) { out.missing.push({ recipe: recipe.name, ingredient: ing.name, why: 'unit' }); continue; }
    out.usage.set(p.id, (out.usage.get(p.id) || 0) + base);
  }
  return out;
}
/** A sub-recipe's volume when its yield isn't written: its volume ingredients added up (ml), or 0. */
export function batchVolume(recipe) {
  const oz = ouncesRecipe(recipe?.ingredients || []);
  return (recipe?.ingredients || []).reduce((s, i) => s + (ingredientMl(i, oz) || 0), 0);
}

/** "Double", "Dbl", "x2", "Make it a double" → the multiplier a modifier applies (from the restaurant's rules), else 1. */
export function modifierMultiplier(name, rules = DEFAULT_MODIFIERS) {
  const n = fold(name);
  for (const r of rules) if (r.match && new RegExp(`\\b${r.match.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(n)) return Number(r.multiplier) > 0 ? Number(r.multiplier) : 1;
  return 1;
}
export const DEFAULT_MODIFIERS = [{ match: 'double', multiplier: 2 }, { match: 'dbl', multiplier: 2 }, { match: 'triple', multiplier: 3 }, { match: 'neat 3 oz', multiplier: 1.5 }];

/**
 * Theoretical usage from item sales: Map(productId → base units) and the items that aren't mapped.
 * sales: [{ item, qty, modifiers?: { name: qty } }]; mapOf(item) → { recipeId, multiplier, ignore } | null.
 */
export function usageFromSales(sales, { mapOf, recipes, productOf, infoOf, modifierRules = DEFAULT_MODIFIERS }) {
  const out = { usage: new Map(), missing: [] };
  const unmapped = new Map();
  const get = (id) => (recipes instanceof Map ? recipes.get(id) : recipes?.[id]);
  for (const s of sales) {
    const m = mapOf(s.item);
    if (m?.ignore) continue;
    const recipe = m?.recipeId ? get(m.recipeId) : null;
    if (!recipe) { const k = itemKey(s.item); const u = unmapped.get(k) || { item: s.item, qty: 0, salesCents: 0 }; u.qty += Number(s.qty) || 0; u.salesCents += Number(s.salesCents) || 0; unmapped.set(k, u); continue; }
    const qty = Number(s.qty) || 0;
    let extra = 0; // servings added by modifiers: 3 doubles out of 10 → 3 more servings
    for (const [name, n] of Object.entries(s.modifiers || {})) { const x = modifierMultiplier(name, modifierRules); if (x !== 1) extra += (Number(n) || 0) * (x - 1); }
    recipeUsage(recipe, qty * (Number(m.multiplier) > 0 ? Number(m.multiplier) : 1) + extra, { recipes, productOf, infoOf }, out);
  }
  return { usage: out.usage, missing: out.missing, unmapped: [...unmapped.values()].sort((a, b) => b.qty - a.qty) };
}

// ---------------------------------------------------------------- variance

/**
 * One product's variance between two counts. All quantities in base units; costPerBase in cents.
 * → { start, received, usage, expected, actual, variance, pct, valueCents }
 */
export function varianceOf({ start, received = 0, usage = 0, actual, costPerBase = 0 }) {
  const expected = (Number(start) || 0) + (Number(received) || 0) - (Number(usage) || 0);
  const variance = actual == null ? null : Number(actual) - expected;
  return {
    start: round1(start), received: round1(received), usage: round1(usage), expected: round1(expected), actual: actual == null ? null : round1(actual),
    variance: variance == null ? null : round1(variance),
    pct: variance == null || !(usage > 0) ? null : round1((variance / usage) * 100),
    valueCents: variance == null ? null : Math.round(variance * (costPerBase || 0)),
  };
}

/** What a variance might mean, for the dashboard's flags: 'short' (likely over-pouring, comps, waste or theft), 'over', or null. */
export function varianceFlag(v, { pct = 10, cents = 2500 } = {}) {
  if (v?.variance == null) return null;
  if (v.variance < 0 && ((v.pct != null && v.pct <= -pct) || Math.abs(v.valueCents || 0) >= cents)) return 'short';
  if (v.variance > 0 && v.pct != null && v.pct >= pct * 2 && (v.valueCents || 0) >= cents / 2) return 'over';
  return null;
}

/** Cost % (cost of goods used ÷ sales), to a tenth, or null without sales. */
export const costPct = (costCents, salesCents) => (salesCents > 0 ? round1((costCents / salesCents) * 100) : null);

// ---------------------------------------------------------------- dates, deliveries

export const addDaysStr = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const dowOf = (d) => new Date(`${d}T12:00:00Z`).getUTCDay();
export const daysApart = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
/** Monday of the week a date is in. */
export const weekOf = (d) => addDaysStr(d, -((dowOf(d) + 6) % 7));

/**
 * The next delivery for an order placed from `today`: the first order day on or after today, then the first delivery day
 * at least leadDays after it. → { orderDate, deliveryDate, days (today → delivery) }.
 */
export function nextDelivery(today, { orderDays = [], deliveryDays = [], leadDays = 1 } = {}) {
  const od = orderDays.length ? orderDays : [0, 1, 2, 3, 4, 5, 6];
  let orderDate = today;
  for (let i = 0; i < 7; i++) { const d = addDaysStr(today, i); if (od.includes(dowOf(d))) { orderDate = d; break; } }
  const dd = deliveryDays.length ? deliveryDays : [0, 1, 2, 3, 4, 5, 6];
  let deliveryDate = addDaysStr(orderDate, Math.max(0, leadDays));
  for (let i = 0; i < 8; i++) { const d = addDaysStr(orderDate, Math.max(0, leadDays) + i); if (dd.includes(dowOf(d))) { deliveryDate = d; break; } }
  return { orderDate, deliveryDate, days: daysApart(today, deliveryDate) };
}

/**
 * The suggested order for one product, in cases and counted units:
 *   need (units) = max(par, daily use × cycle days) − expected on hand at delivery
 * where expected at delivery = on hand now − daily use × days until this delivery, and cycle days = the days this delivery
 * has to last (until the next one). Rounded up to whole cases.
 * → { needUnits, cases, units, costCents } (cases 0 when nothing is needed).
 */
export function suggestOrder({ onHandUnits, parUnits = 0, dailyUnits = 0, daysToDelivery = 0, cycleDays = 7, packQty = 1, casePriceCents = 0, unitPriceCents = null }) {
  const atDelivery = Math.max(0, (Number(onHandUnits) || 0) - dailyUnits * daysToDelivery);
  const target = Math.max(Number(parUnits) || 0, dailyUnits * cycleDays); // par is the floor; a fast mover needs a whole cycle's worth
  const needUnits = round1(Math.max(0, target - atDelivery));
  const pack = Math.max(1, Number(packQty) || 1);
  const cases = needUnits > 0 ? Math.ceil(needUnits / pack - 1e-9) : 0;
  const per = casePriceCents || (unitPriceCents != null ? unitPriceCents * pack : 0);
  return { needUnits, atDeliveryUnits: round1(atDelivery), cases, units: cases * pack, costCents: cases * per };
}

// ---------------------------------------------------------------- matching names

const STOP = new Set(['the', 'and', 'of', 'de', 'la', 'el', 'cs', 'case', 'btl', 'bottle', 'ea', 'each', 'pk', 'pack', 'ml', 'l', 'lt', 'ltr', 'oz', 'fl', 'x', 'ct']);
const words = (s) => fold(s).replace(/(\d+(?:\.\d+)?)\s*(ml|l|lt|ltr|oz|cl)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w && !STOP.has(w) && !/^\d+$/.test(w));
/** How alike two product names are, 0–100: the smart import's rules, else shared words (sizes and pack words ignored). */
export function nameScore(a, b) {
  const strict = productLikeness(a, b).score || 0;
  const wa = new Set(words(a)), wb = new Set(words(b));
  if (!wa.size || !wb.size) return strict;
  let both = 0;
  for (const w of wa) if (wb.has(w) || [...wb].some((x) => (x.length >= 4 && w.length >= 4) && (x.startsWith(w) || w.startsWith(x)))) both++;
  const overlap = Math.round((both / Math.max(wa.size, wb.size)) * 100);
  const sa = parseSize(a)?.sizeMl, sb = parseSize(b)?.sizeMl;
  const sizePenalty = sa && sb && Math.abs(sa - sb) > 1 ? 40 : 0;
  return Math.max(strict, overlap - sizePenalty);
}
export const nameKey = (s) => itemKey(s);
export const invoiceKey = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+(?=.)/, '');

// ---------------------------------------------------------------- tables (CSV / XLSX rows)

const HEADERS = {
  count: {
    name: ['product', 'item', 'item name', 'description', 'product name', 'name', 'producto', 'articulo'],
    count: ['count', 'qty', 'quantity', 'on hand', 'onhand', 'inventory', 'full', 'full bottles', 'units', 'cantidad', 'conteo', 'total count', 'total units'],
    partial: ['partial', 'partials', 'open', 'partial bottle', 'tenths', 'parcial'],
    unit: ['unit', 'uom', 'unit of measure', 'unidad'],
    size: ['size', 'bottle size', 'tamano'],
    value: ['value', 'extended', 'extended value', 'total value', 'ext value', 'total', 'valor', 'inventory value'],
    unitCost: ['unit cost', 'cost', 'price', 'unit price', 'costo'],
    category: ['category', 'type', 'categoria'],
    location: ['location', 'area', 'storage', 'ubicacion'],
  },
  sales: {
    item: ['menu item', 'item', 'item name', 'name', 'product', 'menu item name', 'articulo'],
    qty: ['qty', 'item qty', 'quantity', 'items sold', 'sold', 'count', 'qty sold', 'cantidad'],
    sales: ['net price', 'net amount', 'net sales', 'gross amount', 'gross sales', 'sales', 'amount', 'gross price', 'total', 'ventas'],
    date: ['order date', 'business date', 'sent date', 'date', 'opened', 'fecha'],
    void: ['void?', 'void', 'voided'],
    group: ['menu group', 'sales category', 'group', 'category'],
    modifiers: ['modifiers', 'modifier', 'options'],
  },
  invoice: {
    description: ['description', 'item', 'product', 'item description', 'product description', 'name', 'descripcion'],
    sku: ['sku', 'item #', 'item number', 'item no', 'code', 'product code', 'vendor sku', 'item code', 'codigo'],
    qty: ['qty', 'quantity', 'qty shipped', 'shipped', 'cases', 'qty ordered', 'cantidad'],
    pack: ['pack', 'pack size', 'size', 'pack/size', 'unit size', 'presentacion'],
    uom: ['uom', 'unit', 'u/m', 'unidad'],
    unitCost: ['unit cost', 'unit price', 'price', 'case price', 'cost', 'precio'],
    extended: ['extended', 'ext', 'amount', 'total', 'ext price', 'line total', 'extended price', 'importe'],
    upc: ['upc', 'barcode', 'gtin'],
  },
};
const headerFold = (h) => fold(h).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
/** Which column is which: { field: column index } for a header row, by the names above. */
export function mapColumns(header, kind) {
  const out = {};
  const hs = header.map(headerFold);
  for (const [field, names] of Object.entries(HEADERS[kind])) {
    let i = hs.findIndex((h) => names.includes(h));
    if (i < 0) i = hs.findIndex((h) => names.some((n) => n.length > 3 && h.includes(n)));
    if (i >= 0 && !Object.values(out).includes(i)) out[field] = i;
  }
  return out;
}
/** The header row (the first of the top 15 rows that maps the needed fields) → { row, columns } or null. */
export function findHeader(rows, kind) {
  const need = { count: ['name', 'count'], sales: ['item', 'qty'], invoice: ['description'] }[kind];
  for (let r = 0; r < Math.min(15, rows.length); r++) {
    const cols = mapColumns(rows[r] || [], kind);
    if (need.every((f) => f in cols) && (kind !== 'invoice' || 'qty' in cols || 'extended' in cols)) return { row: r, columns: cols };
  }
  return null;
}
const cell = (row, i) => (i == null ? '' : String(row[i] ?? '').trim());

/** A third-party count report's rows → [{ name, units, partial, unit, size, valueCents, unitCostCents, category, location }]. */
export function countRows(rows) {
  const h = findHeader(rows, 'count');
  if (!h) return null;
  const c = h.columns;
  const out = [];
  for (const row of rows.slice(h.row + 1)) {
    const name = cell(row, c.name);
    const units = toNum(cell(row, c.count));
    if (!name || units == null || /^(total|subtotal|grand total)\b/i.test(name)) continue;
    const partial = toNum(cell(row, c.partial));
    out.push({ name, units: round1(units + (partial != null ? (partial > 1 ? partial / 10 : partial) : 0)), unit: cell(row, c.unit), size: cell(row, c.size),
      valueCents: toCents(cell(row, c.value)), unitCostCents: toCents(cell(row, c.unitCost)), category: cell(row, c.category), location: cell(row, c.location) });
  }
  return out;
}

/**
 * A Toast Product Mix or Item Selection Details export's rows → [{ item, qty, salesCents, date, modifiers }], one per
 * item and date (rows added up; voided rows skipped). Item Selection Details has a date per row; a Product Mix doesn't
 * (fallbackDate is used).
 */
export function salesRows(rows, { fallbackDate = null } = {}) {
  const h = findHeader(rows, 'sales');
  if (!h) return null;
  const c = h.columns;
  const by = new Map();
  for (const row of rows.slice(h.row + 1)) {
    const item = cell(row, c.item);
    const qty = toNum(cell(row, c.qty));
    if (!item || qty == null || /^(total|subtotal|grand total)\b/i.test(item)) continue;
    if (c.void != null && /^(true|yes|y|1|void)/i.test(cell(row, c.void))) continue;
    const date = normDate(cell(row, c.date)) || fallbackDate;
    const k = `${date}|${itemKey(item)}`;
    const cur = by.get(k) || { item, qty: 0, salesCents: 0, date, modifiers: {} };
    cur.qty = round2(cur.qty + qty);
    cur.salesCents += toCents(cell(row, c.sales)) || 0;
    for (const m of cell(row, c.modifiers).split(/[,;]/).map((x) => x.trim()).filter(Boolean)) cur.modifiers[m] = (cur.modifiers[m] || 0) + qty;
    by.set(k, cur);
  }
  return [...by.values()];
}
/** "11/24/2026 7:31 PM", "2026-11-24", "20261124" → '2026-11-24', or null. */
export function normDate(v) {
  const s = String(v ?? '').trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{4})(\d{2})(\d{2})$/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/))) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; }
  return null;
}

/** An invoice CSV's rows → lines (see cleanInvoice). */
export function invoiceRows(rows) {
  const h = findHeader(rows, 'invoice');
  if (!h) return null;
  const c = h.columns;
  const lines = [];
  for (const row of rows.slice(h.row + 1)) {
    const description = cell(row, c.description);
    if (!description || /^(sub ?total|total|tax|freight|delivery|deposit)\b/i.test(description)) continue;
    lines.push({ description, sku: cell(row, c.sku), qty: cell(row, c.qty), pack: cell(row, c.pack), uom: cell(row, c.uom), unitCost: cell(row, c.unitCost), extended: cell(row, c.extended), upc: cell(row, c.upc) });
  }
  return lines;
}

// ---------------------------------------------------------------- invoices

const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
/**
 * An invoice as read (AI JSON, a CSV, or the review form) → a clean draft: { vendorName, number, date, lines, subtotalCents,
 * taxCents, otherCents, totalCents }. Each line: { description, sku, upc, qty, pack, packQty, unitMl, uom ('case' | 'unit'),
 * unitCostCents, extendedCents }. Unknown fields are dropped; nothing missing is invented (extended = qty × unit cost when
 * only those are given, flagged by the math check otherwise).
 */
export function cleanInvoice(raw = {}) {
  const lines = [];
  for (const l of (Array.isArray(raw.lines) ? raw.lines : []).slice(0, 300)) {
    if (!l || typeof l !== 'object') continue;
    const description = text(l.description ?? l.name ?? l.item, 120);
    if (!description) continue;
    const qty = toNum(l.qty ?? l.quantity);
    const packText = text(l.pack ?? l.packSize ?? l.size, 40);
    const pack = parsePack(packText || description);
    const packQty = Number(l.packQty) > 0 ? Math.round(Number(l.packQty)) : pack.packQty;
    const unitMl = Number(l.unitMl) > 0 ? Number(l.unitMl) : pack.unitMl || parseSize(description)?.sizeMl || null;
    const uomRaw = fold(l.uom ?? l.unit ?? '');
    const uom = /^(btl|bottle|ea|each|unit|u|bt|can)/.test(uomRaw) ? 'unit' : /^(cs|case|caja|ca)/.test(uomRaw) ? 'case' : packQty > 1 ? 'case' : 'unit';
    const unitCostCents = typeof l.unitCostCents === 'number' ? Math.round(l.unitCostCents) : toCents(l.unitCost ?? l.price);
    let extendedCents = typeof l.extendedCents === 'number' ? Math.round(l.extendedCents) : toCents(l.extended ?? l.amount ?? l.total);
    const given = extendedCents != null;
    if (!given && qty != null && unitCostCents != null) extendedCents = Math.round(qty * unitCostCents);
    lines.push({
      id: typeof l.id === 'string' && /^[\w-]{1,40}$/.test(l.id) ? l.id : `ln${lines.length + 1}`,
      description, sku: text(l.sku ?? l.code ?? l.itemNumber, 40), upc: text(l.upc, 20), qty, pack: packText, packQty, unitMl, uom,
      unitCostCents, extendedCents, ...(given ? {} : { extendedComputed: true }),
      productId: typeof l.productId === 'string' ? l.productId : null, vendorProductId: typeof l.vendorProductId === 'string' ? l.vendorProductId : null,
      create: l.create === true, skip: l.skip === true,
    });
  }
  return {
    vendorName: text(raw.vendorName ?? raw.vendor, 80), number: text(raw.number ?? raw.invoiceNumber, 40), date: normDate(raw.date) || '',
    lines, subtotalCents: typeof raw.subtotalCents === 'number' ? raw.subtotalCents : toCents(raw.subtotal), taxCents: typeof raw.taxCents === 'number' ? raw.taxCents : toCents(raw.tax),
    otherCents: typeof raw.otherCents === 'number' ? raw.otherCents : toCents(raw.other ?? raw.fees ?? raw.freight), totalCents: typeof raw.totalCents === 'number' ? raw.totalCents : toCents(raw.total),
  };
}

/** The math on an invoice: each line qty × unit cost = extended, and lines + tax + other = total. */
export function checkInvoiceMath(inv) {
  const tol = (n) => Math.max(2, Math.round(Math.abs(n) * 0.005));
  const lines = inv.lines.map((l) => {
    if (l.qty == null || l.unitCostCents == null || l.extendedCents == null || l.extendedComputed) return { id: l.id, ok: l.qty != null && l.unitCostCents != null };
    const want = Math.round(l.qty * l.unitCostCents);
    return { id: l.id, ok: Math.abs(want - l.extendedCents) <= tol(want), expectedCents: want };
  });
  const sum = inv.lines.filter((l) => !l.skip).reduce((s, l) => s + (l.extendedCents || 0), 0);
  const total = inv.totalCents;
  const computed = sum + (inv.taxCents || 0) + (inv.otherCents || 0);
  return {
    lines, linesOk: lines.every((l) => l.ok), sumCents: sum, computedTotalCents: computed,
    totalOk: total == null ? null : Math.abs(total - computed) <= tol(total),
    subtotalOk: inv.subtotalCents == null ? null : Math.abs(inv.subtotalCents - sum) <= tol(sum),
  };
}

/** A line's cost per base unit (cents per ml, or per each), and how many base units it brings in. */
export function lineBase(line, info) {
  const per = line.uom === 'case' ? Math.max(1, line.packQty || 1) : 1;
  const unitsIn = (Number(line.qty) || 0) * per;
  const perUnit = info?.base === 'ml' ? (line.unitMl || info.perUnit || 1) : 1;
  const qtyBase = round1(unitsIn * perUnit);
  const unitPriceCents = line.unitCostCents == null ? null : Math.round(line.unitCostCents / per);
  return { unitsIn: round2(unitsIn), qtyBase, unitPriceCents, costPerBase: unitPriceCents == null ? null : unitPriceCents / perUnit };
}
