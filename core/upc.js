// Scan to add: barcodes (UPC / EAN / GTIN) on products in the catalog (core/products.js) and what a barcode lookup
// found, normalized. No network here: server/upc/ asks the providers (Go-UPC, UPCitemdb, Open Food Facts) and keeps
// what they said in `upcCache`; the RPCs (core/stock.js products.lookupUpc / products.addFromScan) read it from there.
// Runs in the browser too (the demo), so plain JavaScript only.
//
// Collections
//   upcCache  { id: the code as GTIN-14, code, found, product (normalized, below) | null, source, at, until }
//             a hit is kept 30 days, a miss 1 day, so a repeat scan never spends a lookup.
//   upcUsage  { id: 'YYYY-MM-DD', n }: provider lookups this restaurant made that day (the daily cap).
//
// A product's barcodes: products.upc (the first one scanned) and products.upcs (every one, up to 10: the same bottle
// can carry a UPC-A and an EAN-13, a 750 ml and a 1 L differ). Compared as GTIN-14, so "0" + UPC-A is the same code.

export const CACHE = 'upcCache';
export const USAGE = 'upcUsage';
export const HIT_DAYS = 30;
export const MISS_DAYS = 1;
export const DAILY_CAP = 300; // provider lookups per restaurant per day (env UPC_DAILY_CAP changes it on a server)
export const MAX_UPCS = 10;
export const SCAN_PHOTO_MAX = 2 * 1024 * 1024; // a provider's picture, as downloaded (no resizing on the server)
export const CATEGORY_GUESSES = ['spirits', 'liqueur', 'wine', 'beer', 'mixers', 'other'];

const digitsOf = (v) => String(v ?? '').replace(/[\s-]/g, '');

/** GTIN check digit (UPC-A, EAN-8, EAN-13, GTIN-14): the last digit of the code. */
function gtinOk(code) {
  const d = code.split('').map(Number);
  const check = d.pop();
  let sum = 0;
  for (let i = d.length - 1, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) sum += d[i] * w;
  return (10 - (sum % 10)) % 10 === check;
}

/** A UPC-E (8 digits: number system 0/1, six digits, check) written out as its UPC-A, or null. */
export function expandUpcE(code) {
  if (!/^[01]\d{7}$/.test(code)) return null;
  const ns = code[0], d = code.slice(1, 7), check = code[7];
  const last = d[5];
  let body;
  if ('012'.includes(last)) body = `${d[0]}${d[1]}${last}0000${d[2]}${d[3]}${d[4]}`;
  else if (last === '3') body = `${d[0]}${d[1]}${d[2]}00000${d[3]}${d[4]}`;
  else if (last === '4') body = `${d[0]}${d[1]}${d[2]}${d[3]}00000${d[4]}`;
  else body = `${d[0]}${d[1]}${d[2]}${d[3]}${d[4]}0000${last}`;
  const upcA = `${ns}${body}${check}`;
  return gtinOk(upcA) ? upcA : null;
}

/**
 * A barcode as typed or scanned → { code, gtin } or null when it isn't one: 8 (EAN-8 or UPC-E), 12 (UPC-A), 13 (EAN-13)
 * or 14 (GTIN-14) digits with a right check digit. code: what the providers are asked for (a UPC-E written out as
 * its UPC-A); gtin: the same as 14 digits, for comparing.
 */
export function parseUpc(raw) {
  const s = digitsOf(raw);
  if (!/^\d+$/.test(s) || ![8, 12, 13, 14].includes(s.length)) return null;
  let code = null;
  if (s.length === 8) code = gtinOk(s) ? s : expandUpcE(s);
  else code = gtinOk(s) ? s : null;
  if (!code) return null;
  // GTIN-14 with a leading 0 is an EAN-13; EAN-13 with a leading 0 is a UPC-A (what US providers know it as).
  if (code.length === 14 && code[0] === '0') code = code.slice(1);
  if (code.length === 13 && code[0] === '0') code = code.slice(1);
  return { code, gtin: code.padStart(14, '0') };
}
export const validUpc = (raw) => !!parseUpc(raw);
export const gtinOf = (raw) => parseUpc(raw)?.gtin || null;

// ---------- sizes, strength, category ----------
const ML = { ml: 1, cl: 10, l: 1000, oz: 29.5735, gal: 3785.41 };
/** "Tequila Blanco 750ML", "1.75 L", "12 fl oz", "70cl" → { size: '750 ml', sizeMl: 750 } (the first size in the text), or null. */
export function parseSize(text) {
  const s = String(text || '').toLowerCase().replace(/,(\d)/g, '.$1');
  const m = s.match(/(\d+(?:\.\d+)?)\s*(ml|millilit(?:er|re)s?|cl|l|lt|ltr|lit(?:er|re)s?|fl\.?\s*oz|oz|ounces?|gal(?:lon)?s?)(?![a-z])/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!(n > 0)) return null;
  const u = m[2].replace(/\s+/g, '');
  const unit = /^m/.test(u) ? 'ml' : u === 'cl' ? 'cl' : /^(l|lt|ltr|lit)/.test(u) ? 'l' : /^gal/.test(u) ? 'gal' : 'oz';
  const sizeMl = Math.round(n * ML[unit] * 10) / 10;
  if (sizeMl < 5 || sizeMl > 60000) return null;
  const num = String(Math.round(n * 100) / 100);
  const size = unit === 'ml' ? `${num} ml` : unit === 'cl' ? `${num} cl` : unit === 'l' ? `${num} L` : unit === 'gal' ? `${num} gal` : `${num} oz`;
  return { size, sizeMl };
}
/** Alcohol by volume from "40% ABV", "40% alc/vol" or "80 proof", else null. */
export function parseAbv(text) {
  const s = String(text || '').toLowerCase();
  const pct = s.match(/(\d{1,2}(?:\.\d{1,2})?)\s*%\s*(?:abv|alc|vol|alcohol)/) || s.match(/(?:abv|alc\.?|alcohol)\s*:?\s*(\d{1,2}(?:\.\d{1,2})?)\s*%/);
  if (pct) { const n = Number(pct[1]); if (n > 0 && n <= 96) return n; }
  const proof = s.match(/(\d{2,3}(?:\.\d)?)\s*proof/);
  if (proof) { const n = Number(proof[1]) / 2; if (n > 0 && n <= 96) return n; }
  return null;
}

// Words to category, most specific first: a "ginger beer" is a mixer, a "whiskey liqueur" a liqueur.
const RULES = [
  ['mixers', /\b(ginger beer|root beer|ginger ale|tonic|club soda|soda water|seltzer water|sparkling water|mineral water|bitters|simple syrup|syrup|grenadine|sour mix|margarita mix|bloody mary mix|mixer|juice|lemonade|cola|energy drink|cream of coconut|coconut cream|orgeat|agua mineral)\b/],
  ['liqueur', /\b(liqueurs?|licor|liquore|amaro|amari|aperitivo|aperitif|apéritif|vermouth|vermut|triple sec|curacao|curaçao|schnapps|cordial|creme de|crème de|amaretto|limoncello|sambuca|chartreuse|benedictine|bénédictine|campari|aperol|kahl[uú]a|cointreau|grand marnier|baileys|irish cream|fernet|chambord|st[- ]germain|elderflower|falernum|maraschino|anisette|ouzo|pastis|jägermeister|jagermeister|drambuie|frangelico|galliano|midori|disaronno|cynar|averna|montenegro|lillet|cocchi|suze|pimm'?s|allspice dram|chinato)\b/],
  ['spirits', /\b(vodka|gin|tequila|mezcal|whiske?y|bourbon|scotch|single malt|rye whiske?y|rum|ron|rhum|cacha[cç]a|brandy|cognac|armagnac|calvados|pisco|grappa|absinthe|soju|shochu|baijiu|aquavit|akvavit|eau de vie|spirits?|liquor|distilled|blanco|reposado|añejo|anejo)\b/],
  ['wine', /\b(wines?|vino|vin|cabernet|chardonnay|pinot|merlot|sauvignon|syrah|shiraz|zinfandel|malbec|riesling|tempranillo|sangiovese|chianti|rioja|bordeaux|burgundy|prosecco|champagne|cava|cr[eé]mant|ros[eé]|moscato|port|porto|sherry|jerez|madeira|marsala|sake|lambrusco|grenache|gew[uü]rztraminer|albari[nñ]o|vinho verde|brut)\b/],
  ['beer', /\b(beers?|lager|ale|ipa|stout|porter|pilsner|pils|hefeweizen|witbier|saison|sour beer|gose|cerveza|bier|bière|birra|hard seltzer|hard cider|cider|sidra|malt beverage|shandy|radler)\b/],
];
const foldText = (s) => String(s || '').toLowerCase().normalize('NFC');
/**
 * What kind of drink: 'spirits' | 'liqueur' | 'wine' | 'beer' | 'mixers' | 'other'. The product's name first (it's the
 * most specific: "Ginger Beer" under a provider's "Beer" category is a mixer), then the provider's category text.
 */
export function guessCategory(name, categoryText = '', description = '') {
  for (const text of [name, categoryText]) {
    const s = foldText(text);
    if (!s) continue;
    for (const [cat, re] of RULES) if (re.test(s)) return cat;
  }
  // A description talks about cocktails ("great with tonic"): the drink itself counts before mixers there.
  const d = foldText(description);
  if (d) for (const [cat, re] of [...RULES.slice(1), RULES[0]]) if (re.test(d)) return cat;
  // Provider category paths: "Alcoholic Beverages > Liquor & Spirits", "en:alcoholic-beverages".
  const c = foldText(categoryText);
  if (/liquor|spirit|distill/.test(c)) return 'spirits';
  if (/\bwine/.test(c)) return 'wine';
  if (/\bbeer|brew/.test(c)) return 'beer';
  if (/soft drink|beverage|drink|soda|juice|water/.test(c) && !/alcohol/.test(c)) return 'mixers';
  return 'other';
}

/**
 * The catalog category for a guess: the catalog's own category when it has one by that name (a "Liqueurs" category a
 * manager added), else the built-in one (a liqueur goes under Spirits: recipes batch Spirits, core/recipe-batch.js).
 * cats: core/products.js productCategories(store).
 */
export function libraryCategory(cats, guess) {
  const has = (id) => cats.some((c) => c.id === id);
  if (guess === 'liqueur') {
    const own = cats.find((c) => /liqueur|cordial|licores? de|amaro/i.test(`${c.name} ${c.id}`) && !c.builtIn);
    return own ? own.id : has('spirits') ? 'spirits' : 'other';
  }
  return guess && has(guess) ? guess : 'other';
}

const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const httpsUrl = (u) => { try { const x = new URL(String(u)); return x.protocol === 'https:' ? x.href : null; } catch { return null; } };
/** Title case for SHOUTED provider names ("CASA SOL TEQUILA BLANCO" → "Casa Sol Tequila Blanco"); mixed case stays. */
export function tidyName(s) {
  const t = text(s, 120);
  if (!t || /[a-z]/.test(t)) return t;
  return t.toLowerCase().replace(/(^|[\s\-/(&])([a-zà-ÿ])/g, (m, a, b) => a + b.toUpperCase()).replace(/\b(\d+(?:\.\d+)?)\s*(Ml|Cl)\b/g, (m, n, u) => `${n} ${u.toLowerCase()}`);
}

/**
 * One provider's answer, normalized: { upc, name, brand, size, sizeMl, abv, category (a guess from CATEGORY_GUESSES),
 * categoryText, imageUrl, imageUrls, source }. raw: { name, brand, size?, categoryText?, description?, images: [] }.
 */
export function normalizeItem(code, raw, source) {
  const name = tidyName(raw.name);
  const brand = tidyName(raw.brand);
  const sized = parseSize(raw.size) || parseSize(name) || parseSize(raw.description);
  const imageUrls = [...new Set((raw.images || []).map(httpsUrl).filter(Boolean))].slice(0, 5);
  const categoryText = text(raw.categoryText, 200);
  const abv = parseAbv(`${raw.abv ? `${raw.abv}% abv ` : ''}${name} ${raw.description || ''}`);
  return {
    upc: code, name, brand, size: sized?.size || '', sizeMl: sized?.sizeMl || null, ...(abv ? { abv } : {}),
    category: guessCategory(name, categoryText, text(raw.description, 400)),
    categoryText, imageUrl: imageUrls[0] || '', imageUrls, source,
  };
}
/** Fill what a hit is missing (picture, size, brand, strength) from another provider's answer to the same code. */
export function mergeItems(a, b) {
  if (!a) return b;
  if (!b) return a;
  const out = { ...a };
  if (!out.imageUrls?.length && b.imageUrls?.length) { out.imageUrls = b.imageUrls; out.imageUrl = b.imageUrl; out.imageSource = b.source; }
  if (!out.size && b.size) { out.size = b.size; out.sizeMl = b.sizeMl; }
  if (!out.brand && b.brand) out.brand = b.brand;
  if (!out.abv && b.abv) out.abv = b.abv;
  if (out.category === 'other' && b.category !== 'other') out.category = b.category;
  return out;
}

// ---------- the cache and the daily count ----------
const DAY = 86400000;
/** What the cache says about a code right now: the entry while it's fresh, else null. */
export function cached(store, gtin, now) {
  const e = store.get(CACHE, gtin);
  return e && Date.parse(e.until) > now.getTime() ? e : null;
}
/** Keep a provider answer: hit (product) for 30 days, miss (null) for 1. */
export function keepLookup(store, { gtin, code, product, source }, now) {
  const doc = { id: gtin, code, found: !!product, product: product || null, source: source || '', at: now.toISOString(),
    until: new Date(now.getTime() + (product ? HIT_DAYS : MISS_DAYS) * DAY).toISOString() };
  return store.get(CACHE, gtin) ? store.update(CACHE, gtin, doc) : store.insert(CACHE, doc);
}
export const usedToday = (store, day) => store.get(USAGE, day)?.n || 0;
export function countLookup(store, day) {
  const cur = store.get(USAGE, day);
  // Old days are dropped as a new one starts (only today matters).
  if (!cur) for (const d of store.list(USAGE, (x) => x.id < day)) store.remove(USAGE, d.id);
  return cur ? store.update(USAGE, day, { n: (cur.n || 0) + 1 }) : store.insert(USAGE, { id: day, n: 1 });
}

/** The library product with this barcode (active first), or null. */
export function productByUpc(store, gtin) {
  if (!gtin) return null;
  const hits = store.list('products', (p) => p.status !== 'archived' && [p.upc, ...(p.upcs || [])].some((u) => u && gtinOf(u) === gtin));
  return hits[0] || null;
}
/** A product's barcodes with one more (no repeats by GTIN, up to 10). */
export function withUpc(p, code) {
  const list = [...new Set([...(p.upcs || []), ...(p.upc ? [p.upc] : [])])];
  const g = gtinOf(code);
  if (g && !list.some((u) => gtinOf(u) === g)) list.push(code);
  return { upc: p.upc || code, upcs: list.slice(0, MAX_UPCS) };
}

/** A downloaded picture as a photo document's fields: JPG, PNG or WebP by its first bytes, up to 2 MB. Else null. */
export function scanPhoto(mime, base64) {
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  if (!/^image\/(jpeg|png|webp)$/.test(m) || !/^[A-Za-z0-9+/]+={0,2}$/.test(String(base64 || ''))) return null;
  const bytes = Math.floor((base64.length * 3) / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
  if (bytes < 32 || bytes > SCAN_PHOTO_MAX) return null;
  const head = Array.from(globalThis.atob(base64.slice(0, 16)), (c) => c.charCodeAt(0));
  const ok = m === 'image/jpeg' ? head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
    : m === 'image/png' ? head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47
      : String.fromCharCode(...head.slice(0, 4)) === 'RIFF' && String.fromCharCode(...head.slice(8, 12)) === 'WEBP';
  return ok ? { mime: m, data: base64, bytes } : null;
}
