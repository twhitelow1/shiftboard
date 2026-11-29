// Scan to add, the part that needs the network: what a barcode is, from the barcode databases, and the provider's
// picture downloaded so the app never links to someone else's site. What it becomes is core/stock.js
// (products.lookupUpc / products.addFromScan) on core/upc.js; this fills its cache (upcCache) and hands it the picture.
//
// Providers, first good answer wins (a hit missing its picture or size is filled from Open Food Facts, which is free):
//   1. Go-UPC        https://go-upc.com/api/v1/code/{code}, Authorization: Bearer GO_UPC_KEY. Paid, the best for
//                    bottles. Only when GO_UPC_KEY is set.
//   2. UPCitemdb     with UPCITEMDB_KEY: https://api.upcitemdb.com/prod/v1/lookup?upc= (headers user_key, key_type
//                    3scale); without: the free trial endpoint (about 100 lookups a day per server IP, 429 past it).
//   3. Open Food Facts  https://world.openfoodfacts.org/api/v2/product/{code}.json, free, a plain User-Agent.
// Each gets 5 seconds. The code is checked (length, check digit) before anyone is asked; answers are kept 30 days
// (misses 1 day) per restaurant, and a restaurant makes at most UPC_DAILY_CAP (default 300) provider lookups a day.
//
// Keys come only from the environment (set on the server, e.g. in Vercel). They're never logged, returned or stored.
//
// The RPCs: POST /api/rpc/products.lookupUpc and /api/rpc/products.addFromScan go through createUpcLookup().rpc
// (server/app.js), as do Ask ShiftBoard's and the Claude connector's lookup_upc tool (server/tools/stock.js).
// Test-only: createApp({ upcFetch }) swaps the network for a fake.
import { createService, AppError } from '../../core/service.js';
import { todayStr } from '../../core/time.js';
import { parseUpc, normalizeItem, mergeItems, keepLookup, countLookup, usedToday, scanPhoto, CACHE, DAILY_CAP, SCAN_PHOTO_MAX } from '../../core/upc.js';

export const TIMEOUT_MS = 5000;
export const USER_AGENT = 'ShiftBoard/1.0 (product lookup)';
export const LIMIT_TEXT = 'Today’s barcode lookups are used up. Type the product in instead, or try again tomorrow.';
export const DOWN_TEXT = 'The barcode lookup isn’t answering right now. Type the product in instead, or try again in a minute.';

/** Which providers this server has: never the keys, only whether they're set. */
export function upcStatus(env = {}) {
  const set = (k) => !!String(env[k] || '').trim();
  return { goUpc: set('GO_UPC_KEY'), upcitemdb: set('UPCITEMDB_KEY') ? 'paid' : 'trial', openFoodFacts: true, dailyCap: capOf(env) };
}
const capOf = (env) => { const n = Math.round(Number(env?.UPC_DAILY_CAP)); return n > 0 && n <= 100000 ? n : DAILY_CAP; };

async function getJson(fetchImpl, url, headers, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, ...headers }, signal: ctl.signal, redirect: 'follow' });
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    return { status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

// Each provider: (code, { env, fetch, timeoutMs }) → { status: 'hit' | 'miss' | 'limited' | 'error', item? }
export const PROVIDERS = [
  {
    id: 'go-upc',
    on: (env) => !!String(env.GO_UPC_KEY || '').trim(),
    async ask(code, { env, fetch, timeoutMs }) {
      const r = await getJson(fetch, `https://go-upc.com/api/v1/code/${code}`, { Authorization: `Bearer ${String(env.GO_UPC_KEY).trim()}` }, timeoutMs);
      if (r.status === 429) return { status: 'limited' };
      if (r.status === 404 || r.status === 400) return { status: 'miss' };
      if (r.status !== 200 || !r.body?.product?.name) return { status: r.status === 200 ? 'miss' : 'error' };
      const p = r.body.product;
      const specs = Array.isArray(p.specs) ? p.specs.filter((x) => Array.isArray(x)).map((x) => x.join(': ')).join('. ') : '';
      return { status: 'hit', item: { name: p.name, brand: p.brand, categoryText: [p.category, ...(p.categoryPath || [])].filter(Boolean).join(' > '), description: `${p.description || ''} ${specs}`, images: [p.imageUrl] } };
    },
  },
  {
    id: 'upcitemdb',
    on: () => true,
    async ask(code, { env, fetch, timeoutMs }) {
      const key = String(env.UPCITEMDB_KEY || '').trim();
      const url = key ? `https://api.upcitemdb.com/prod/v1/lookup?upc=${code}` : `https://api.upcitemdb.com/prod/trial/lookup?upc=${code}`;
      const r = await getJson(fetch, url, key ? { user_key: key, key_type: '3scale' } : {}, timeoutMs);
      if (r.status === 429) return { status: 'limited' };
      if (r.status === 404 || r.status === 400 || (r.status === 200 && !(r.body?.items || []).length)) return { status: 'miss' };
      if (r.status !== 200) return { status: 'error' };
      const it = r.body.items[0];
      if (!it.title) return { status: 'miss' };
      return { status: 'hit', item: { name: it.title, brand: it.brand, size: it.size, categoryText: it.category, description: it.description, images: it.images || [] } };
    },
  },
  {
    id: 'openfoodfacts',
    on: () => true,
    async ask(code, { fetch, timeoutMs }) {
      const r = await getJson(fetch, `https://world.openfoodfacts.org/api/v2/product/${code}.json`, {}, timeoutMs);
      if (r.status === 429) return { status: 'limited' };
      if (r.status === 404 || (r.status === 200 && r.body?.status !== 1)) return { status: 'miss' };
      if (r.status !== 200) return { status: 'error' };
      const p = r.body.product || {};
      const name = p.product_name_en || p.product_name || p.generic_name;
      if (!name) return { status: 'miss' };
      const abv = Number(p.nutriments?.alcohol_100g ?? p.nutriments?.alcohol ?? p.alcohol_value);
      return {
        status: 'hit',
        item: { name, brand: String(p.brands || '').split(',')[0], size: p.quantity, categoryText: [p.categories, ...(p.categories_tags || [])].filter(Boolean).join(', '),
          abv: abv > 0 && abv <= 96 ? abv : null, images: [p.image_front_url, p.image_url].filter(Boolean) },
      };
    },
  },
];

/**
 * Ask the providers in order. → { product (normalized) | null, source, tried: [{ source, status }], unavailable }.
 * unavailable: nobody answered (rate-limited or down), so nothing is known and nothing should be kept.
 */
export async function askProviders(code, { env = {}, fetch = globalThis.fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const tried = [];
  let product = null;
  const on = PROVIDERS.filter((p) => p.on(env));
  for (let i = 0; i < on.length; i++) {
    const p = on[i];
    let r;
    try { r = await p.ask(code, { env, fetch, timeoutMs }); } catch (e) { r = { status: 'error' }; console.warn(`Barcode lookup: ${p.id} failed (${e?.name === 'AbortError' ? 'timeout' : 'network'})`); }
    tried.push({ source: p.id, status: r.status });
    if (r.status !== 'hit') continue;
    product = normalizeItem(code, r.item, p.id);
    // A hit without a picture or size: fill it from Open Food Facts when it's still ahead (free; never another paid call).
    const off = on.slice(i + 1).find((x) => x.id === 'openfoodfacts');
    if (off && (!product.imageUrls.length || !product.size)) {
      try {
        const more = await off.ask(code, { env, fetch, timeoutMs });
        tried.push({ source: off.id, status: more.status });
        if (more.status === 'hit') product = mergeItems(product, normalizeItem(code, more.item, off.id));
      } catch { tried.push({ source: off.id, status: 'error' }); }
    }
    break;
  }
  const unavailable = !product && !tried.some((t) => t.status === 'miss');
  return { product, source: product?.source || '', tried, unavailable };
}

const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|\d{1,3}(\.\d{1,3}){3}|\[.*\])$/i;
/**
 * Download a provider's picture: https only, one of the addresses the provider returned (allowed), JPG / PNG / WebP,
 * up to 2 MB. → { mime, data (base64), bytes, source (its host) }. Throws Error('url' | 'type' | 'big' | 'status' | …).
 */
export async function downloadImage(url, { fetch = globalThis.fetch, allowed = [], maxBytes = SCAN_PHOTO_MAX, timeoutMs = TIMEOUT_MS } = {}) {
  let u;
  try { u = new URL(String(url)); } catch { throw new Error('url'); }
  if (u.protocol !== 'https:' || PRIVATE_HOST.test(u.hostname) || !allowed.includes(u.href)) throw new Error('url');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(u.href, { headers: { 'User-Agent': USER_AGENT, Accept: 'image/jpeg,image/png,image/webp' }, signal: ctl.signal, redirect: 'follow' });
    if (res.url && !String(res.url).startsWith('https:')) throw new Error('url');
    if (!res.ok) throw new Error('status');
    const mime = String(res.headers?.get?.('content-type') || '').toLowerCase().split(';')[0].trim().replace('image/jpg', 'image/jpeg');
    if (!/^image\/(jpeg|png|webp)$/.test(mime)) throw new Error('type');
    const len = Number(res.headers?.get?.('content-length') || 0);
    if (len > maxBytes) throw new Error('big');
    let buf;
    if (res.body?.getReader) {
      const reader = res.body.getReader();
      const parts = [];
      let n = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        n += value.byteLength;
        if (n > maxBytes) { try { await reader.cancel(); } catch { /* gone */ } throw new Error('big'); }
        parts.push(Buffer.from(value));
      }
      buf = Buffer.concat(parts);
    } else {
      buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes) throw new Error('big');
    }
    const data = buf.toString('base64');
    const ok = scanPhoto(mime, data);
    if (!ok) throw new Error('type');
    return { ...ok, ...sizeOf(buf), source: u.hostname };
  } finally {
    clearTimeout(timer);
  }
}

/** A picture's width and height from its header (PNG, JPEG, WebP VP8/VP8L/VP8X), else 0 × 0. */
export function sizeOf(b) {
  try {
    if (b[0] === 0x89 && b[1] === 0x50) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    if (b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        const len = b.readUInt16BE(i + 2);
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
        i += 2 + len;
      }
    }
    if (b.toString('latin1', 8, 12) === 'WEBP') {
      const kind = b.toString('latin1', 12, 16);
      if (kind === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
      if (kind === 'VP8L') { const x = b.readUInt32LE(21); return { w: (x & 0x3fff) + 1, h: ((x >> 14) & 0x3fff) + 1 }; }
      if (kind === 'VP8X') return { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 };
    }
  } catch { /* not a picture we know */ }
  return { w: 0, h: 0 };
}

/**
 * @param o { db, env, now, fetch (test-only fake) }
 * @returns { rpc(caller, method, args, serviceOpts), lookup(caller, code, serviceOpts), status() }
 */
export function createUpcLookup({ db, env = {}, now = () => Date.now(), fetch = globalThis.fetch }) {
  const cap = capOf(env);
  const at = () => new Date(now());
  const svcOf = (store, opts) => createService(store, { ...opts, upcCap: cap });
  const actorOf = (store, caller) => {
    const a = store.get('users', caller.id);
    if (!a || a.active === false) throw new AppError(401, 'Please sign in');
    return a;
  };
  const read = (caller, method, args, opts) => db.run((store) => svcOf(store, opts).call(actorOf(store, caller), method, structuredClone(args)));

  async function lookup(caller, code, opts = {}) {
    const first = await read(caller, 'products.lookupUpc', { code }, opts); // checks the code and who's asking
    if (!first.needsLookup) return first;
    if (first.remainingToday <= 0) throw new AppError(429, LIMIT_TEXT);
    const r = await askProviders(first.code, { env, fetch });
    if (r.unavailable) throw new AppError(503, r.tried.some((t) => t.status === 'limited') ? LIMIT_TEXT : DOWN_TEXT);
    const gtin = parseUpc(first.code).gtin;
    return db.run((store) => {
      keepLookup(store, { gtin, code: first.code, product: r.product, source: r.source }, at());
      countLookup(store, todayStr(at()));
      return svcOf(store, opts).call(actorOf(store, caller), 'products.lookupUpc', { code });
    }, { write: true });
  }

  // Pictures downloaded for a preview are kept a few minutes, so saving the product doesn't download it again.
  const pictures = new Map(); // gtin → { at, image | null }
  const KEEP_MS = 10 * 60_000;
  /** The cached product's picture for a code, downloaded once (the preview, then the save): { mime, data, bytes, w, h, source, gtin } or null. */
  async function picture(code) {
    const bc = parseUpc(code);
    if (!bc) return null;
    const kept = pictures.get(bc.gtin);
    if (kept && now() - kept.at < KEEP_MS) return kept.image;
    await db.sync?.();
    const urls = db.store.get(CACHE, bc.gtin)?.product?.imageUrls || [];
    let image = null;
    for (const url of urls.slice(0, 2)) {
      try { image = { ...(await downloadImage(url, { fetch, allowed: urls })), gtin: bc.gtin }; break; } catch (e) { console.warn(`Barcode picture skipped (${e.message})`); }
    }
    if (pictures.size > 40) pictures.delete(pictures.keys().next().value);
    if (urls.length) pictures.set(bc.gtin, { at: now(), image });
    return image;
  }

  async function addFromScan(caller, args = {}, opts = {}) {
    const bc = parseUpc(args.code);
    let image = null;
    if (bc && args.useImage !== false && !args.attachTo) {
      await db.sync?.();
      const known = db.store.list('products', (p) => p.status !== 'archived' && [p.upc, ...(p.upcs || [])].some((x) => x && parseUpc(x)?.gtin === bc.gtin)).length > 0;
      if (!known) image = await picture(bc.code);
    }
    const { useImage, ...rest } = args;
    return db.run((store) => svcOf(store, { ...opts, scan: image ? { image } : null }).call(actorOf(store, caller), 'products.addFromScan', structuredClone({ ...rest, useImage: useImage !== false })), { write: true });
  }

  return {
    status: () => upcStatus(env),
    lookup,
    addFromScan,
    picture,
    /** The two RPCs, as server/app.js routes them. */
    rpc(caller, method, args, opts) {
      if (method === 'products.lookupUpc') return lookup(caller, args?.code, opts);
      if (method === 'products.addFromScan') return addFromScan(caller, args || {}, opts);
      throw new AppError(404, `Unknown method ${method}`);
    },
  };
}
export const UPC_METHODS = new Set(['products.lookupUpc', 'products.addFromScan']);
