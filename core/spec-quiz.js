// Recipe specs for bar training: amounts as a bar writes them (.5, .75, 1.5), tolerant answers, spec lines, and the
// fill-in-the-blank questions (typed or multiple choice) with their grading. No store, no people: core/bar-training.js
// (the RPCs) and core/training.js (quizzes) use these. Tests: test/bar-training.test.js.
import { parseAmount } from './recipe-batch.js';

export const SPEC_TYPES = ['specAmount', 'specIngredient', 'specGlass', 'specGarnish', 'specMethod'];
export const SPEC_MODES = ['mixed', 'typed', 'choice', 'full'];
/** What a recipe quiz blanks: the amounts, the ingredient names, or both. */
export const SPEC_BLANKS = ['amounts', 'ingredients', 'mixed'];
/** The other blanks, each on or off (on by default). */
export const SPEC_EXTRAS = { glass: 'specGlass', garnish: 'specGarnish', method: 'specMethod' };
export const AUTO_KINDS = ['food', 'cocktails', 'mocktails'];
/** Pours a bar measures in (oz), for the multiple-choice amounts. */
export const BAR_AMOUNTS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
export const SPIRIT_FREE = /mocktail|spirit.?free|zero.?proof|non.?alc|alcohol.?free|sin alcohol|booze.?free|\bn\/a\b/i;
export const NOT_COCKTAIL = /\bbeers?\b|cerveza|\bwines?\b|\bvinos?\b|\bsake\b|\bcider\b|sidra|coffee|caf[eé]|\btea\b|\bt[eé]\b|\bsodas?\b|refresco|juices?\b|jugos?\b/i;

/** What bar training writes itself, in each language (UI words are in the web and phone i18n files). */
export const SPEC_TEXT = {
  en: {
    amount: (drink, unit, name) => `${drink}: ___ ${unit ? `${unit} ` : ''}${name}`,
    ingredient: (drink, amount, unit) => `${drink}: ${[amount, unit].filter(Boolean).join(' ')} ___`,
    glass: (drink) => `${drink}: which glass?`,
    garnish: (drink) => `${drink}: what’s the garnish?`,
    method: (drink) => `${drink}: how is it made?`,
    full: (drink) => `${drink}: fill in every amount`,
    fullNames: (drink) => `${drink}: fill in every ingredient`,
    fullMixed: (drink) => `${drink}: fill in the blanks`,
    methods: { shake: 'Shake', stir: 'Stir', build: 'Build', blend: 'Blend', swizzle: 'Swizzle', throw: 'Throw' },
    deck: { food: 'Food', cocktails: 'Cocktails', mocktails: 'Mocktails' },
    barDeck: { food: (bar) => `${bar} food`, cocktails: (bar) => `${bar} cocktails`, mocktails: (bar) => `${bar} mocktails` },
    quiz: { food: 'Food', cocktails: 'Cocktails', mocktails: 'Mocktails', bar: (bar) => `${bar} drinks`, spec: 'Recipe fill-in-the-blank', specBar: (bar) => `${bar}: recipe fill-in-the-blank` },
    glasses: ['Rocks', 'Coupe', 'Collins', 'Highball', 'Nick & Nora', 'Martini', 'Wine glass', 'Copper mug', 'Flute'],
    garnishes: ['Lime wheel', 'Lemon twist', 'Orange peel', 'Mint sprig', 'Brandied cherry', 'Cucumber ribbon', 'Grapefruit twist', 'Dehydrated orange'],
  },
  es: {
    amount: (drink, unit, name) => `${drink}: ___ ${unit ? `${unit} ` : ''}${name}`,
    ingredient: (drink, amount, unit) => `${drink}: ${[amount, unit].filter(Boolean).join(' ')} ___`,
    glass: (drink) => `${drink}: ¿qué vaso?`,
    garnish: (drink) => `${drink}: ¿cuál es la guarnición?`,
    method: (drink) => `${drink}: ¿cómo se prepara?`,
    full: (drink) => `${drink}: completa todas las medidas`,
    fullNames: (drink) => `${drink}: completa todos los ingredientes`,
    fullMixed: (drink) => `${drink}: completa los espacios`,
    methods: { shake: 'Agitar', stir: 'Remover', build: 'Directo en el vaso', blend: 'Licuar', swizzle: 'Swizzle', throw: 'Lanzar (throw)' },
    deck: { food: 'Comida', cocktails: 'Cocteles', mocktails: 'Cocteles sin alcohol' },
    barDeck: { food: (bar) => `Comida · ${bar}`, cocktails: (bar) => `Cocteles · ${bar}`, mocktails: (bar) => `Cocteles sin alcohol · ${bar}` },
    quiz: { food: 'Comida', cocktails: 'Cocteles', mocktails: 'Cocteles sin alcohol', bar: (bar) => `Bebidas · ${bar}`, spec: 'Recetas: completa los espacios', specBar: (bar) => `${bar}: recetas, completa los espacios` },
    glasses: ['Rocks', 'Coupe', 'Collins', 'Highball', 'Nick & Nora', 'Martini', 'Copa de vino', 'Taza de cobre', 'Flauta'],
    garnishes: ['Rueda de limón', 'Twist de limón amarillo', 'Cáscara de naranja', 'Ramita de menta', 'Cereza', 'Listón de pepino', 'Twist de toronja', 'Naranja deshidratada'],
  },
};

// ---------------------------------------------------------------- amounts

const FRACTION_CHARS = '½¼¾⅓⅔⅛⅜⅝⅞⅕';
/**
 * An amount someone typed, as a number: ".5", "0.5", "1/2", "½", "1 1/2", "1-1/2", "1½", "0,75", with or without a unit
 * after it ("1.5 oz", "2 dashes"). null when it isn't one.
 */
export function readAmount(v) {
  const s = String(v ?? '').trim().toLowerCase().replace(/⁄/g, '/');
  if (!s) return null;
  const m = s.match(new RegExp(`^(\\d+(?:\\s+|-)\\d+\\/\\d+|\\d+\\/\\d+|\\d*[.,]\\d+|\\d+)?\\s*([${FRACTION_CHARS}])?`));
  if (!m || (!m[1] && !m[2])) return null;
  const rest = s.slice(m[0].length).trim();
  if (rest && !/^[a-záéíóúñ.\s]{1,20}$/.test(rest)) return null; // a unit word may follow; nothing else
  return parseAmount(`${m[1] || ''}${m[2] || ''}`);
}
/** Is this answer the same amount (as numbers, so .75 = 3/4 = 0.75)? */
export const sameBarAmount = (answer, amount) => {
  const a = readAmount(answer), b = readAmount(amount);
  return a != null && b != null && Math.abs(a - b) < 0.001;
};
/** An amount as a spec shows it: .5, .75, 1.5, 2 (as entered when it isn't a short decimal, like 1/3). */
export function fmtAmount(v) {
  const raw = String(v ?? '').trim();
  const n = readAmount(raw);
  if (n == null) return raw;
  if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return raw;
  const s = String(Math.round(n * 100) / 100);
  return s.startsWith('0.') ? s.slice(1) : s;
}
/** "1.5 oz Gin, muddled": one spec line, units as entered. */
export const specLineText = (l) => [[fmtAmount(l.amount), l.unit].filter(Boolean).join(' '), l.name].filter(Boolean).join(' ') + (l.note ? `, ${l.note}` : '');

/** Plausible wrong amounts near the right one: bar pours for volumes, whole numbers for counts and dashes. */
export function nearAmounts(amount, unit, count = 3) {
  const n = readAmount(amount);
  if (n == null) return [];
  const volume = /^(oz|ounces?|onzas?|cl|ml)$/i.test(String(unit || '').trim()) || (!unit && n < 5 && n % 1 !== 0);
  const pool = volume && n <= 4 ? BAR_AMOUNTS : [n - 2, n - 1, n + 1, n + 2, n + 3].filter((x) => x > 0 && Number.isInteger(x));
  return pool.filter((x) => Math.abs(x - n) > 0.001).sort((a, b) => Math.abs(a - n) - Math.abs(b - n) || a - b).slice(0, count).map((x) => fmtAmount(String(x)));
}

// ---------------------------------------------------------------- tolerant text

const fold = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
const FILLER = new Set(['fresh', 'freshly', 'squeezed', 'house', 'housemade', 'homemade', 'the', 'a', 'an', 'of', 'de', 'del', 'la', 'el', 'los', 'las', 'glass', 'vaso', 'fresco', 'fresca']);
const singular = (w) => {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(ches|shes|sses|xes|oes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
};
const wordsOf = (s) => {
  const all = fold(s).split(' ').filter(Boolean);
  const kept = all.filter((w) => !FILLER.has(w));
  return (kept.length ? kept : all).map(singular);
};
/** Edit distance, stopping early once it's over 1. */
function within1(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}
const closeWord = (a, b) => a === b || (a.length >= 5 && b.length >= 5 && within1(a, b));
/**
 * Does a typed answer say the expected words? Case, accents, punctuation, plurals and words like "fresh" or "glass" don't
 * matter, and a word of 5+ letters may have one typo.
 */
export function sameText(answer, expected) {
  const a = wordsOf(answer), b = wordsOf(expected);
  if (!a.length || !b.length) return false;
  if (a.length === b.length && a.every((w, i) => closeWord(w, b[i]))) return true;
  const ja = a.join(''), jb = b.join('');
  return ja === jb || (ja.length >= 5 && jb.length >= 5 && within1(ja, jb));
}
/** What a glass or garnish answer may be: the whole thing, its first part ("Rocks, large cube" → Rocks), either of "A or B". */
export function acceptedTexts(v) {
  const full = String(v ?? '').trim();
  if (!full) return [];
  const out = [full, full.split(/[,(;]/)[0]];
  for (const part of full.split(/\s+or\s+|\s+o\s+|\//i)) out.push(part.split(/[,(;]/)[0]);
  return [...new Set(out.map((x) => x.trim()).filter(Boolean))];
}

// ---------------------------------------------------------------- methods

const METHOD_WORDS = {
  blend: /\b(blend|blended|blender|licua|licuar|licuado|licuadora)\b/,
  swizzle: /\b(swizzle|swizzled)\b/,
  throw: /\b(throw|thrown)\b/,
  shake: /\b(shake|shaken|shaking|agita|agitar|agitado|agitalo)\b/,
  stir: /\b(stir|stirred|stirring|remueve|remover|removido|revuelve|revolver)\b/,
  build: /\b(build|built|building|construye|construir|arma|armar|directo)\b/,
};
/** The method's main verb: the first of shake / stir / build / blend / swizzle / throw in its steps, or null. */
export function methodVerb(steps) {
  const s = fold((Array.isArray(steps) ? steps : [steps]).join(' . '));
  let best = null, at = Infinity;
  for (const [verb, re] of Object.entries(METHOD_WORDS)) {
    const m = s.match(re);
    if (m && m.index < at) { best = verb; at = m.index; }
  }
  return best;
}
const sameMethod = (answer, verb) => !!verb && METHOD_WORDS[verb].test(fold(answer)) && !Object.entries(METHOD_WORDS).some(([v, re]) => v !== verb && re.test(fold(answer)));

// ---------------------------------------------------------------- specs

const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const PLURAL = { leaf: 'leaves', dash: 'dashes', sprig: 'sprigs', slice: 'slices', wedge: 'wedges', drop: 'drops', barspoon: 'barspoons', bag: 'bags', cup: 'cups' };
/** A unit as a spec reads it: recipes store "leaf" and "dash"; 5 of them are "leaves" and "dashes". */
export const unitShown = (unit, amount) => { const u = text(unit, 16); const n = readAmount(amount); return n != null && Math.abs(n - 1) > 0.001 && PLURAL[u] ? PLURAL[u] : u; };
/** A recipe's spec in bar order: lines, method, glass, garnish. */
export function specOf(r) {
  return {
    lines: (r.ingredients || []).filter((i) => text(i.name, 80)).map((i) => ({ id: i.id, amount: text(i.amount, 12), unit: unitShown(i.unit, i.amount), name: text(i.name, 80), note: text(i.note, 80) })),
    method: (r.method || []).map((s) => text(s, 600)).filter(Boolean), glass: text(r.glass, 80), garnish: text(r.garnish, 120),
  };
}
const QTY = /^\s*(\d+(?:\s+|-)\d+\/\d+|\d+\/\d+|\d*[.,]\d+|\d+)?\s*([½¼¾⅓⅔⅛⅜⅝⅞⅕])?\s*(.*)$/;
/** A menu item's own "How it's made" ({ ingredients: [{ qty, item }], steps }) as a spec; "Glass: …" / "Garnish: …" steps become those. */
export function specFromItem(recipe) {
  const steps = (recipe?.steps || []).map((s) => text(s, 600)).filter(Boolean);
  const take = (re) => { const i = steps.findIndex((s) => re.test(s)); return i < 0 ? '' : steps.splice(i, 1)[0].replace(re, '').trim(); };
  const glass = take(/^(glass|glassware|vaso|copa)\s*:\s*/i);
  const garnish = take(/^(garnish|guarnici[oó]n|decoraci[oó]n)\s*:\s*/i);
  const lines = (recipe?.ingredients || []).filter((g) => text(g.item, 80)).map((g, n) => {
    const m = String(g.qty || '').match(QTY) || [];
    const amount = `${m[1] || ''}${m[2] || ''}`.trim();
    return { id: `l${n + 1}`, amount: amount ? text(amount, 12) : '', unit: amount ? text(m[3], 16) : text(g.qty, 16), name: text(g.item, 80), note: '' };
  });
  return { lines, method: steps, glass, garnish };
}

// ---------------------------------------------------------------- questions

const pickN = (arr, n, random) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
};
const distinct = (arr) => arr.filter((x, i) => x && arr.findIndex((y) => fold(y) === fold(x)) === i);
/** Every ingredient name, glass and garnish across specs: the wrong choices come from here. */
export function specPool(specs) {
  return {
    ingredients: distinct(specs.flatMap((s) => s.lines.map((l) => l.name))),
    glasses: distinct(specs.map((s) => acceptedTexts(s.glass)[1] || s.glass)),
    garnishes: distinct(specs.map((s) => acceptedTexts(s.garnish)[1] || s.garnish)),
  };
}

/**
 * Fill-in-the-blank questions from specs ([{ key, name, itemId, recipeId, lines, method, glass, garnish }]).
 * mode: mixed (typed or multiple choice, at random) | typed | choice | full (one "fill in every amount" per drink).
 * → [{ group: spec key, q }] where q is either multiple choice ({ type, prompt, choices: [right, ...wrong] }) or typed
 * ({ type, prompt, input: 'amount' | 'text' | 'lines', unit, accept, rightText, lines }). accept never leaves the server.
 */
export function specQuestions(specs, { lang = 'en', mode = 'mixed', blank = 'amounts', types = SPEC_TYPES, random = Math.random, pool = null } = {}) {
  const T = SPEC_TEXT[lang] || SPEC_TEXT.en;
  const P = pool || specPool(specs);
  const want = new Set(types.filter((t) => SPEC_TYPES.includes(t)));
  // What's blanked: the amounts ("___ oz Gin"), the ingredient names ("1.5 oz ___") or both.
  if (blank === 'amounts') want.delete('specIngredient');
  if (blank === 'ingredients') want.delete('specAmount');
  if (blank === 'mixed' && !want.has('specAmount') && !want.has('specIngredient')) { want.add('specAmount'); want.add('specIngredient'); }
  const out = [];
  const typedNow = () => (mode === 'typed' ? true : mode === 'choice' ? false : random() < 0.5);
  for (const s of specs) {
    const base = { specKey: s.key, itemName: s.name, recipeId: s.recipeId || null };
    const add = (q) => out.push({ group: s.key, q: { ...base, ...q } });
    const measured = s.lines.filter((l) => readAmount(l.amount) != null);
    if (mode === 'full') {
      // Every amount blank, every ingredient name blank, or each line one or the other.
      const lines = s.lines.map((l) => {
        const canAmount = readAmount(l.amount) != null;
        const field = blank === 'ingredients' ? 'name' : blank === 'mixed' ? (canAmount && random() < 0.5 ? 'amount' : 'name') : canAmount ? 'amount' : null;
        return { id: l.id, name: l.name, unit: l.unit, note: l.note, blank: !!field, field: field || '', shown: fmtAmount(l.amount), answer: field === 'name' ? l.name : field === 'amount' ? l.amount : '' };
      });
      if (!lines.some((l) => l.blank)) continue;
      add({ type: 'specFull', prompt: (blank === 'ingredients' ? T.fullNames : blank === 'mixed' ? T.fullMixed : T.full)(s.name), input: 'lines', blank, lines, rightText: s.lines.map(specLineText).join('\n') });
      continue;
    }
    // A choice question needs two wrong answers; without them it's typed (or left out when only choices were asked for).
    const choice = (q, right, wrongs, typed) => {
      const w = distinct(wrongs.filter((x) => fold(x) !== fold(right))).slice(0, 3);
      if (!typedNow() && w.length >= 2) return add({ ...q, choices: [right, ...w] });
      if (mode === 'choice' && w.length < 2) return null;
      return add({ ...q, ...typed });
    };
    if (want.has('specAmount')) {
      for (const l of measured) {
        const right = fmtAmount(l.amount);
        choice({ type: 'specAmount', prompt: T.amount(s.name, l.unit, l.name) },
          [right, l.unit].filter(Boolean).join(' '), nearAmounts(l.amount, l.unit).map((x) => [x, l.unit].filter(Boolean).join(' ')),
          { input: 'amount', unit: l.unit, accept: { amount: l.amount }, rightText: [right, l.unit].filter(Boolean).join(' ') });
      }
    }
    if (want.has('specIngredient')) {
      for (const l of s.lines.filter((x) => x.amount || x.unit)) {
        const amt = fmtAmount(l.amount);
        // Two lines with the same amount ("½ oz ___" twice): either name is right.
        const same = s.lines.filter((x) => fmtAmount(x.amount) === amt && fold(x.unit) === fold(l.unit)).map((x) => x.name);
        const others = pickN(P.ingredients.filter((x) => !s.lines.some((y) => sameText(x, y.name))), 3, random);
        choice({ type: 'specIngredient', prompt: T.ingredient(s.name, amt, l.unit) }, l.name, others,
          { input: 'text', accept: { texts: same }, rightText: l.name });
      }
    }
    if (want.has('specGlass') && s.glass) {
      const right = acceptedTexts(s.glass)[1] || s.glass;
      const others = pickN(distinct([...P.glasses, ...T.glasses]).filter((x) => !acceptedTexts(s.glass).some((a) => sameText(x, a))), 3, random);
      choice({ type: 'specGlass', prompt: T.glass(s.name) }, right, others, { input: 'text', accept: { texts: acceptedTexts(s.glass) }, rightText: s.glass });
    }
    if (want.has('specGarnish') && s.garnish) {
      const right = acceptedTexts(s.garnish)[1] || s.garnish;
      const others = pickN(distinct([...P.garnishes, ...T.garnishes]).filter((x) => !acceptedTexts(s.garnish).some((a) => sameText(x, a))), 3, random);
      choice({ type: 'specGarnish', prompt: T.garnish(s.name) }, right, others, { input: 'text', accept: { texts: acceptedTexts(s.garnish) }, rightText: s.garnish });
    }
    if (want.has('specMethod')) {
      const verb = methodVerb(s.method);
      if (verb) {
        const others = ['shake', 'stir', 'build', 'blend'].filter((v) => v !== verb).map((v) => T.methods[v]);
        choice({ type: 'specMethod', prompt: T.method(s.name) }, T.methods[verb], others, { input: 'text', accept: { method: verb }, rightText: T.methods[verb] });
      }
    }
  }
  return out;
}

/** Grade a typed answer. given: a string, or { [lineId]: string } for 'lines'. → { ok, given, lineResults? } */
export function gradeSpec(q, given) {
  if (q.input === 'lines') {
    const g = given && typeof given === 'object' ? given : {};
    const lineResults = (q.lines || []).filter((l) => l.blank).map((l) => {
      const answer = String(g[l.id] ?? '').slice(0, 80);
      if (l.field === 'name') return { id: l.id, field: 'name', given: answer, right: l.answer, correct: sameText(answer, l.answer) };
      return { id: l.id, field: 'amount', given: answer, right: fmtAmount(l.answer), correct: sameBarAmount(answer, l.answer) };
    });
    return { ok: lineResults.length > 0 && lineResults.every((x) => x.correct), given: Object.fromEntries(lineResults.map((x) => [x.id, x.given])), lineResults };
  }
  const answer = String(typeof given === 'string' || typeof given === 'number' ? given : '').trim().slice(0, 120);
  let ok = false;
  if (q.input === 'amount') ok = sameBarAmount(answer, q.accept?.amount);
  else if (q.accept?.method) ok = sameMethod(answer, q.accept.method);
  else ok = (q.accept?.texts || []).some((x) => sameText(answer, x));
  return { ok, given: answer };
}

