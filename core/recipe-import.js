// Recipes → Import: reading a recipe document (a bar's cocktail sheet in Word, pasted text, a table) into smart-import
// records (core/smart-import.js FIELDS.recipes), which recipes.importPreview / importApply (core/import-api.js) match
// against the recipes already saved. Pure functions, no I/O: the web wizard, Ask ShiftBoard's file drop and the tests share them.
//
// The document shape it reads (one drink after another, in paragraphs or in the cells of a layout table):
//   title        the drink's name, an optional note in parentheses ("(Can be made cold)"), an optional leading symbol
//                ("@"), then spaces or tabs and a price: "$14" or two prices "$14/$26"
//   ingredients  "<amount> <unit> <ingredient>": "2 oz gin", ".75 oz lemon juice", "1 1/2 oz rye", ".5 oz amaro (rinse
//                the glass)" (the parentheses become the line's note), sometimes without a unit (".5 honey syrup": read as
//                oz in a cocktail measured in ounces, and flagged), sometimes not measured ("Egg white", "Spray of rose
//                water", "Top with soda", "1 chamomile tea bag")
//   method       "Shake and double strain", "Stir, strain over a large rock" (lines that start with a bar verb, or long ones)
//   labels       "Glass: …", "Garnish: …", "Notes: …", "Method: …", "Yield: …" (Spanish too: Vaso/Copa, Guarnición, Notas…)
//   sub-recipes  a title that ends with ":" and has no price ("Honey Syrup:"), then its ingredients (cups, leaves…) and a
//                method paragraph: imported in Syrups & house-made, and linked where a cocktail uses an ingredient by that name
//   anything else (the document's own title, a priced line with no recipe under it, like a flight of pours) is left out
//   and listed as ignored. A table whose header row names recipe columns (Name, Ingredients, Method, Glass…) is read
//   row by row instead; other tables (a layout table holding the paragraphs) are read as paragraphs.
import { unzipSync, strFromU8 } from 'fflate';
import { findHeaderRow, autoMap, rowsToRecords } from './smart-import.js';
import { UNIT_PHRASES, unitOf, parseAmount, isCountName } from './recipe-batch.js';

export const BEVERAGE_SECTIONS = ['Cocktails', 'Syrups & house-made', 'Spirit-free', 'Other drinks'];
export const FOOD_SECTIONS = ['Kitchen preps', 'Sauces & dressings', 'Dishes', 'Other food'];
export const SUB_SECTION = { beverage: 'Syrups & house-made', food: 'Kitchen preps' };
/** Built-in section names in Spanish (a restaurant's own sections stay as typed). */
export const SECTION_ES = {
  Cocktails: 'Cocteles', 'Syrups & house-made': 'Jarabes y preparaciones de la casa', 'Spirit-free': 'Sin alcohol', 'Other drinks': 'Otras bebidas',
  'Kitchen preps': 'Preparaciones de cocina', 'Sauces & dressings': 'Salsas y aderezos', Dishes: 'Platillos', 'Other food': 'Otros alimentos',
};

const clean = (v) => String(v ?? '').replace(/[   ]/g, ' ').replace(/[ \t]+/g, ' ').trim();
const fold = (v) => String(v ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
export const recipeKey = (v) => fold(v).replace(/[^a-z0-9]/g, '');

// ---------------------------------------------------------------- reading a Word document

const XML_ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : XML_ENT[e.toLowerCase()] || m));

/**
 * A Word document as lines: every paragraph in reading order, the paragraphs inside table cells included (a blank line
 * after each cell), plus each top-level table's rows (cell text) for tables that are real recipe tables.
 * → { lines: [text], tables: [[cells]] }
 */
export function docxLines(bytes) {
  const files = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), { filter: (f) => f.name === 'word/document.xml' });
  if (!files['word/document.xml']) throw new Error('not a docx');
  const xml = strFromU8(files['word/document.xml']);
  const lines = [];
  const tables = [];
  let para = '', inText = false, depth = 0, table = null, row = null, cell = null;
  const re = /<(\/?)w:(tbl|tr|tc|p|t|tab|br|cr)\b([^>]*?)(\/?)>|([^<]+)/g;
  for (let m; (m = re.exec(xml));) {
    const [, close, tag, , self, txt] = m;
    if (txt !== undefined) { if (inText) para += unxml(txt); continue; }
    if (tag === 't') { inText = !close && !self; continue; }
    if (tag === 'tab' && !close) { para += '\t'; continue; }
    if ((tag === 'br' || tag === 'cr') && !close) { para += '\n'; continue; }
    if (tag === 'tbl') { if (!close) { depth++; if (depth === 1) table = []; } else { depth--; if (depth === 0 && table) { tables.push(table); table = null; } } continue; }
    if (tag === 'tr' && depth === 1) { if (!close) row = []; else { if (row?.some(Boolean)) table.push(row); row = null; } continue; }
    if (tag === 'tc' && depth === 1) { if (!close) cell = []; else { row?.push(clean(cell.join(' '))); cell = null; lines.push(''); } continue; }
    if (tag === 'p' && close) {
      for (const l of para.split('\n')) { lines.push(l.replace(/ /g, ' ').replace(/[ ]+$/, '')); if (cell) cell.push(clean(l)); }
      para = '';
    }
  }
  return { lines, tables };
}

// ---------------------------------------------------------------- lines

const LEAD_MARK = /^([@#*†‡§¤✦★☆♦•◆●▲►※+]+)\s*/;
const PRICE_TAIL = /(?:^|\s)\$\s?(\d{1,4}(?:[.,]\d{1,2})?)((?:\s*\/\s*\$?\s?\d{1,4}(?:[.,]\d{1,2})?)*)\s*$/;
const AMOUNT_HEAD = /^((?:\d+(?:\s+|-)\d+\/\d+)|(?:\d+\s?[½¼¾⅓⅔⅛⅜⅝⅞])|(?:\d+\/\d+)|(?:\d*[.,]\d+)|(?:\d+)|[½¼¾⅓⅔⅛⅜⅝⅞])(?=\s|[a-zA-Z]|$)/;
const LABEL = /^(glass(?:ware)?|garnish(?:es)?|method|notes?|yield|makes|vaso|copa|cristaler[ií]a|guarnici[oó]n|decoraci[oó]n|m[eé]todo|preparaci[oó]n|notas?|rinde)\s*[:：]\s*(.*)$/i;
const LABEL_FIELD = { glass: 'glass', glassware: 'glass', vaso: 'glass', copa: 'glass', cristaleria: 'glass', garnish: 'garnish', garnishes: 'garnish', guarnicion: 'garnish', decoracion: 'garnish',
  method: 'method', metodo: 'method', preparacion: 'method', note: 'notes', notes: 'notes', nota: 'notes', notas: 'notes', yield: 'yield', makes: 'yield', rinde: 'yield' };
const NOT_MEASURED = /^(top(?:ped)?(?:\s+off)?(?:\s+with)?|float(?:\s+of)?|sprays?\s+of|spritz(?:\s+of)?|mist\s+of|rinse(?:\s+(?:of|with))?|splash\s+of|pinch\s+of|completar\s+con)\s+(.+)$/i;
const NOT_MEASURED_UNIT = (w) => { const k = fold(w); return /^top|^completar/.test(k) ? 'top' : /^float/.test(k) ? 'top' : /^spr|^mist/.test(k) ? 'spray' : /^rinse/.test(k) ? 'rinse' : /^pinch/.test(k) ? 'pinch' : ''; };
const METHOD_VERB = /^(shake|shaken|stir|stirred|strain|double[- ]strain|fine[- ]strain|build|built|combine|add|pour|muddle|blend|whip|dry[- ]shake|reverse dry|dissolve|steep|bring|simmer|boil|heat|warm|cool|chill|store|label|serve|served|roll|throw|swizzle|layer|infuse|mix|place|remove|let|refrigerate|keep|batch|express|rim|toast|smoke|torch|cook|bake|roast|saute|sauté|season|whisk|puree|purée|cut|slice|chop|dice|mince|peel|squeeze|fill|discard|agitar|batir|colar|mezclar|servir|disolver|hervir|enfriar|guardar|licuar|combinar|agregar|a[nñ]adir)\b/i;

/** "$14/$26" → [14, 26] */
export function parsePrices(v) {
  return [...String(v ?? '').matchAll(/(\d{1,4}(?:[.,]\d{1,2})?)/g)].map((m) => Number(m[1].replace(',', '.'))).filter((n) => Number.isFinite(n) && n >= 0 && n < 10000).slice(0, 4);
}
export const priceText = (prices) => (prices || []).map((p) => `$${Number.isInteger(p) ? p : p.toFixed(2)}`).join('/');

/**
 * One ingredient line → { amount, unit, name, note, flags } or null when it isn't one.
 * flags: 'noUnit' (an amount without a unit), 'noAmount' (a name only, not counted or topped)
 */
export function parseIngredientLine(raw) {
  let s = clean(raw).replace(/^[-–—•·*]\s+/, '');
  if (!s) return null;
  let note = '';
  const paren = s.match(/\s*\(([^()]{1,80})\)\s*$/);
  if (paren && paren.index > 0) { note = clean(paren[1]); s = s.slice(0, paren.index).trim(); }
  const nm = s.match(NOT_MEASURED);
  if (nm) return { amount: '', unit: NOT_MEASURED_UNIT(nm[1]), name: clean(nm[2]), note, flags: [] };
  const am = s.match(AMOUNT_HEAD);
  if (!am) return { amount: '', unit: '', name: s, note, flags: isCountName(s) ? [] : ['noAmount'] };
  const amount = am[1].replace(/\s+(?=[½¼¾⅓⅔⅛⅜⅝⅞])/, '').replace(',', '.');
  let rest = s.slice(am[0].length).trim();
  let unit = '';
  const low = rest.toLowerCase();
  for (const p of UNIT_PHRASES) {
    if (low.startsWith(p) && (low.length === p.length || /\s/.test(low[p.length]) || (low[p.length] === '.' && p.length > 1))) {
      unit = unitOf(p);
      rest = rest.slice(p.length).replace(/^\.\s*/, '').trim();
      break;
    }
  }
  rest = rest.replace(/^of\s+/i, '').replace(/^de\s+/i, '').trim();
  if (!rest) return null;
  const flags = [];
  if (!unit && !isCountName(rest)) flags.push('noUnit');
  if (parseAmount(amount) == null) flags.push('noAmount');
  return { amount, unit, name: rest, note, flags };
}
/** An ingredient back to one line of text ("1 1/2 oz rye (rinse)"). */
export const ingredientLine = (i) => clean([i.amount, i.unit && !['top', 'spray', 'rinse', 'pinch'].includes(i.unit) ? i.unit : '', i.unit === 'top' ? 'Top with' : i.unit === 'spray' ? 'Spray of' : i.unit === 'rinse' ? 'Rinse of' : i.unit === 'pinch' && !i.amount ? 'Pinch of' : '', i.name, i.note ? `(${i.note})` : ''].join(' '))
  .replace(/^(\S+ )?(Top with|Spray of|Rinse of|Pinch of) /, (m, a = '', w) => `${w} ${a}`).replace(/\s+/g, ' ');

/** A title line ("@Drink name (note)   $14/$26") → { name, mark, note, prices } or null. */
export function parseTitle(raw) {
  const s = clean(raw);
  const pm = s.match(PRICE_TAIL);
  if (!pm) return null;
  let head = s.slice(0, pm.index).trim().replace(/[-–—:.…_]+$/, '').trim();
  if (!head || AMOUNT_HEAD.test(head)) return null;
  let mark = '';
  const mk = head.match(LEAD_MARK);
  if (mk) { mark = mk[1]; head = head.slice(mk[0].length).trim(); }
  let note = '';
  const paren = head.match(/\s*\(([^()]{1,80})\)\s*$/);
  if (paren && paren.index > 0) { note = clean(paren[1]); head = head.slice(0, paren.index).trim(); }
  if (!head || head.length > 80) return null;
  return { name: head, mark, note, prices: parsePrices(`${pm[1]}${pm[2] || ''}`) };
}
/** A sub-recipe title ("Honey Syrup:") → its name, or null. */
export function parseSubTitle(raw) {
  const s = clean(raw);
  const m = s.match(/^(.{2,60}?)\s*[:：]$/);
  if (!m || LABEL.test(s) || AMOUNT_HEAD.test(s)) return null;
  let name = m[1].replace(LEAD_MARK, '').trim();
  if (/\$\s?\d/.test(name)) return null;
  return name || null;
}
const isMethodLine = (s) => METHOD_VERB.test(s) || s.split(/\s+/).length >= 8 || /[a-z]\.\s+[A-Z]/.test(s);
const splitSteps = (s) => clean(s).split(/(?<=[.!])\s+(?=[A-Z¿¡])/).map((x) => x.trim()).filter(Boolean);

/**
 * Lines of a recipe document → { recipes, ignored }.
 * recipe: { name, mark, notes, prices, ingredients: [{ amount, unit, name, note, flags }], method: [steps], glass, garnish,
 *           yield, sub, kind, section, line }
 * ignored: [{ line, text, why: 'outside' | 'noIngredients' }]
 */
export function parseRecipeLines(lines) {
  const recipes = [];
  const ignored = [];
  let cur = null;
  const finish = () => {
    if (!cur) return;
    const measured = cur.ingredients.some((i) => i.amount || i.unit) || cur.method.length || cur.glass || cur.garnish;
    if (!cur.ingredients.length || !measured) ignored.push({ line: cur.line, text: cur.name, why: 'noIngredients' });
    else recipes.push(cur);
    cur = null;
  };
  let blanks = 0;
  const start = (o, line) => { finish(); cur = { name: '', mark: '', notes: '', prices: [], ingredients: [], method: [], glass: '', garnish: '', yield: '', sub: false, line, ...o }; };
  (lines || []).forEach((rawLine, idx) => {
    const line = idx + 1;
    const s = clean(rawLine);
    if (!s) { if (++blanks >= 2) finish(); return; }
    blanks = 0;
    const title = parseTitle(s);
    if (title) { start({ name: title.name, mark: title.mark, notes: title.note, prices: title.prices }, line); return; }
    const sub = parseSubTitle(s);
    if (sub) { start({ name: sub, sub: true }, line); return; }
    if (!cur) { ignored.push({ line, text: s.slice(0, 120), why: 'outside' }); return; }
    const lab = s.match(LABEL);
    if (lab) {
      const f = LABEL_FIELD[fold(lab[1]).replace(/s$/, '')] || LABEL_FIELD[fold(lab[1])];
      const v = clean(lab[2]);
      if (f === 'method') cur.method.push(...splitSteps(v));
      else if (f === 'notes') cur.notes = clean(`${cur.notes ? `${cur.notes}. ` : ''}${v}`);
      else if (f) cur[f] = v;
      return;
    }
    if (AMOUNT_HEAD.test(s) || NOT_MEASURED.test(s)) { const ing = parseIngredientLine(s); if (ing) { cur.ingredients.push(ing); return; } }
    if (isMethodLine(s)) { cur.method.push(...splitSteps(s)); return; }
    // A short line without an amount: an ingredient that isn't measured ("Egg white", "Foamer").
    const ing = parseIngredientLine(s);
    if (ing) cur.ingredients.push(ing);
  });
  finish();
  // Beverage or food: a document measured in ounces is the bar's; its sub-recipes are house-made (syrups…).
  const ounces = recipes.some((r) => r.ingredients.some((i) => i.unit === 'oz'));
  for (const r of recipes) {
    r.kind = ounces || r.prices.length && r.ingredients.some((i) => ['oz', 'dash', 'barspoon'].includes(i.unit)) ? 'beverage' : 'food';
    r.section = r.sub ? SUB_SECTION[r.kind] : r.kind === 'beverage' ? 'Cocktails' : 'Dishes';
  }
  // Sub-recipes used by name in the same document.
  const subs = recipes.filter((r) => r.sub);
  for (const r of recipes) for (const i of r.ingredients) { const s = subs.find((x) => x !== r && recipeKey(x.name) === recipeKey(i.name)); if (s) i.subRecipe = s.name; }
  return { recipes, ignored };
}

/** Parsed recipes → smart-import records ({ row, values, present }) for recipes.importPreview. */
export function recipeRecords(recipes) {
  return recipes.map((r, i) => {
    const values = {
      name: r.name, kind: r.kind, section: r.section, price: priceText(r.prices), ingredients: r.ingredients.map(ingredientLine).join('\n'),
      method: r.method.join('\n'), glass: r.glass, garnish: r.garnish, notes: r.notes, yield: r.yield, mark: r.mark,
    };
    for (const k of Object.keys(values)) if (!values[k]) delete values[k];
    return { row: r.line || i + 1, values, present: Object.keys(values) };
  });
}

/**
 * A whole document (docx bytes, or text) → { records, recipes, ignored, source: 'doc' | 'table' }.
 * A real recipe table (a header row naming recipe columns) is read row by row; everything else as lines.
 */
export function readRecipeDoc(input) {
  let lines, tables = [];
  if (typeof input === 'string') lines = input.split(/\r?\n/);
  else ({ lines, tables } = docxLines(input));
  for (const t of tables) {
    const h = findHeaderRow(t, 'recipes', { min: 2 });
    if (h < 0) continue;
    const cols = autoMap(t[h], 'recipes', { samples: t.slice(h + 1, h + 20) });
    const fields = new Set(cols.filter((c) => c.field).map((c) => c.field));
    if (fields.has('name') && (fields.has('ingredients') || fields.has('method'))) {
      const records = rowsToRecords(t, h, cols);
      if (records.length) return { records, recipes: [], ignored: [], source: 'table' };
    }
  }
  const { recipes, ignored } = parseRecipeLines(lines);
  return { records: recipeRecords(recipes), recipes, ignored, source: 'doc' };
}
