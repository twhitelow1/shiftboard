// Scan to add (core/upc.js, server/upc/, core/stock.js products.lookupUpc / products.addFromScan): barcode checks,
// the providers in order (Go-UPC with a key, UPCitemdb paid or trial, Open Food Facts), rate limits, normalizing and
// the category guess, the cache, the provider's picture downloaded with limits, dedupe by barcode, who may, and keys
// never in an answer. The network is a fake fetch throughout; product names are invented.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseUpc, expandUpcE, parseSize, parseAbv, guessCategory, normalizeItem, libraryCategory, scanPhoto } from '../core/upc.js';
import { askProviders, downloadImage, upcStatus, USER_AGENT } from '../server/upc/index.js';
import { restaurantView } from '../server/platform/integrations.js';
import { toolByName } from '../server/tools/index.js';
import { runTool, createToolContext, READ, WRITE } from '../server/tools/registry.js';
import { translateError } from '../core/errors.js';
import { startApp } from './helpers/app.js';
import { cookieFor } from './helpers/signin.js';

const GO_KEY = 'go-test-key-0123456789abcdef';
const ITEMDB_KEY = 'itemdb-test-key-0123456789';

/** A code with its check digit: body of 11 (UPC-A), 12 (EAN-13) or 7 (EAN-8) digits. */
function withCheck(body) {
  const d = body.split('').map(Number);
  let sum = 0;
  for (let i = d.length - 1, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) sum += d[i] * w;
  return body + ((10 - (sum % 10)) % 10);
}
const TEQUILA = withCheck('08100000101'); // UPC-A
const RUM = withCheck('08100000202');
const MISSING = withCheck('08100000303');
const GIN = withCheck('08100000404');

// A tiny real PNG (1×1) and helpers for fake responses.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const image = (buf, type = 'image/png', extra = {}) => new Response(buf, { status: 200, headers: { 'content-type': type, ...extra } });

/** A fake network: routes [match(url) → response], and every call kept (url, headers). */
function fakeNet(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: { ...(init.headers || {}) } });
    for (const [match, respond] of routes) if (match(String(url))) return typeof respond === 'function' ? respond(String(url), init) : respond.clone();
    return json(404, { error: 'not found' });
  };
  return { fetch, calls, hosts: () => calls.map((c) => new URL(c.url).hostname) };
}
const goHit = (code, name, extra = {}) => [(u) => u === `https://go-upc.com/api/v1/code/${code}`, json(200, { code, product: { name, brand: 'Casa Sol', category: 'Tequila', imageUrl: 'https://img.example/teq.png', ...extra } })];
const itemdbHit = (code, title, extra = {}) => [(u) => u.includes(`api.upcitemdb.com/prod/`) && u.endsWith(`upc=${code}`),
  json(200, { code: 'OK', total: 1, items: [{ ean: `0${code}`, title, brand: 'Isla Verde', category: 'Food, Beverages & Tobacco > Beverages > Alcoholic Beverages > Liquor & Spirits', images: ['https://img.example/rum.png'], ...extra }] })];
const offHit = (code, name, extra = {}) => [(u) => u === `https://world.openfoodfacts.org/api/v2/product/${code}.json`, json(200, { status: 1, product: { product_name: name, brands: 'Brand', quantity: '70 cl', image_front_url: 'https://img.example/off.png', ...extra } })];

// ---------- the code, sizes and the category guess ----------
test('barcodes: lengths and check digits are checked before anyone is asked; UPC-E is written out', () => {
  assert.deepEqual(parseUpc(TEQUILA), { code: TEQUILA, gtin: `00${TEQUILA}` });
  assert.equal(parseUpc(`0${TEQUILA}`).code, TEQUILA, 'an EAN-13 with a leading 0 is the UPC-A');
  assert.equal(parseUpc(`00${TEQUILA}`).code, TEQUILA, 'GTIN-14 too');
  assert.equal(parseUpc(TEQUILA.slice(0, 11) + ((Number(TEQUILA[11]) + 1) % 10)), null, 'wrong check digit');
  assert.equal(parseUpc('12345'), null);
  assert.equal(parseUpc('1234567890'), null, '10 digits is no barcode');
  assert.equal(parseUpc('abc'), null);
  assert.equal(parseUpc(withCheck('9638507')).code, withCheck('9638507'), 'EAN-8');
  assert.equal(expandUpcE('04252614'), '042100005264', 'UPC-E → UPC-A');
  assert.equal(parseUpc('04252614').code, '042100005264');
  assert.equal(parseUpc(TEQUILA.replace(/^(\d)(\d{5})(\d{5})(\d)$/, '$1 $2-$3 $4')).code, TEQUILA, 'spaces and dashes are fine');
});

test('normalizing: sizes, strength and the category guess from names and provider categories', () => {
  const n = normalizeItem(TEQUILA, { name: 'CASA SOL TEQUILA BLANCO 750ML', brand: 'CASA SOL', images: ['https://img.example/a.png', 'http://img.example/b.png'], description: '40% ABV' }, 'go-upc');
  assert.equal(n.name, 'Casa Sol Tequila Blanco 750ml');
  assert.equal(n.brand, 'Casa Sol');
  assert.equal(n.size, '750 ml');
  assert.equal(n.sizeMl, 750);
  assert.equal(n.abv, 40);
  assert.equal(n.category, 'spirits');
  assert.deepEqual(n.imageUrls, ['https://img.example/a.png'], 'https pictures only');
  assert.equal(normalizeItem(TEQUILA, { name: 'Tequila Blanco 750ML' }, 'x').category, 'spirits');
  assert.deepEqual(parseSize('Tequila Blanco 750ML'), { size: '750 ml', sizeMl: 750 });
  assert.deepEqual(parseSize('Rum 1.75L'), { size: '1.75 L', sizeMl: 1750 });
  assert.deepEqual(parseSize('70cl'), { size: '70 cl', sizeMl: 700 });
  assert.deepEqual(parseSize('12 fl oz can'), { size: '12 oz', sizeMl: 354.9 });
  assert.equal(parseSize('no size here'), null);
  assert.equal(parseAbv('80 proof'), 40);
  assert.equal(parseAbv('ALC. 13.5% BY VOL'), 13.5);
  const cases = [
    ['Lantern Hill London Dry Gin', '', 'spirits'], ['Old Mill Kentucky Bourbon Whiskey', '', 'spirits'], ['Northshore Vodka 1L', '', 'spirits'],
    ['Orchard Coffee Liqueur', '', 'liqueur'], ['Rosso Sweet Vermouth', '', 'liqueur'], ['Bitter Aperitivo', '', 'liqueur'],
    ['Valley Cabernet Sauvignon', '', 'wine'], ['Brut Prosecco', '', 'wine'], ['Harbor Pale Ale 6pk', '', 'beer'], ['Sunset Lager', '', 'beer'],
    ['Spicy Ginger Beer', 'Beverages > Beer', 'mixers'], ['Premium Tonic Water', '', 'mixers'], ['Aromatic Bitters', '', 'mixers'],
    ['Casa Sol Silver', 'Alcoholic Beverages > Liquor & Spirits', 'spirits'], ['Something', 'en:beers', 'beer'], ['Paper straws', '', 'other'],
  ];
  for (const [name, cat, want] of cases) assert.equal(guessCategory(name, cat), want, name);
  // The catalog's category: a liqueur is Spirits (recipes batch Spirits) unless the restaurant added a Liqueurs category.
  const built = [{ id: 'spirits', name: 'Spirits', builtIn: true }, { id: 'wine', name: 'Wine', builtIn: true }, { id: 'other', name: 'Other', builtIn: true }];
  assert.equal(libraryCategory(built, 'liqueur'), 'spirits');
  assert.equal(libraryCategory([...built, { id: 'pcat_x', name: 'Liqueurs', builtIn: false }], 'liqueur'), 'pcat_x');
  assert.equal(libraryCategory(built, 'beer'), 'other', 'a category the catalog took out goes under Other');
});

// ---------- the providers ----------
test('providers: Go-UPC first with its key (Bearer), and its hit stops there', async () => {
  const net = fakeNet([goHit(TEQUILA, 'Casa Sol Tequila Blanco 750ML'), itemdbHit(TEQUILA, 'nope'), offHit(TEQUILA, 'nope')]);
  const r = await askProviders(TEQUILA, { env: { GO_UPC_KEY: GO_KEY }, fetch: net.fetch });
  assert.equal(r.source, 'go-upc');
  assert.equal(r.product.size, '750 ml');
  assert.deepEqual(net.hosts(), ['go-upc.com'], 'one call: it had a picture and a size');
  assert.equal(net.calls[0].headers.Authorization, `Bearer ${GO_KEY}`);
  assert.equal(net.calls[0].headers['User-Agent'], USER_AGENT);
  assert.doesNotMatch(USER_AGENT, /@/, 'no email in the User-Agent');
});

test('providers: without a Go-UPC key, UPCitemdb’s free trial; with UPCITEMDB_KEY its paid endpoint and headers', async () => {
  let net = fakeNet([itemdbHit(RUM, 'Isla Verde Dark Rum 1L')]);
  let r = await askProviders(RUM, { env: {}, fetch: net.fetch });
  assert.equal(r.source, 'upcitemdb');
  assert.equal(net.calls[0].url, `https://api.upcitemdb.com/prod/trial/lookup?upc=${RUM}`);
  assert.equal(net.calls[0].headers.user_key, undefined);
  assert.equal(r.product.category, 'spirits');
  assert.equal(r.product.size, '1 L');
  net = fakeNet([itemdbHit(RUM, 'Isla Verde Dark Rum 1L')]);
  r = await askProviders(RUM, { env: { UPCITEMDB_KEY: ITEMDB_KEY }, fetch: net.fetch });
  assert.equal(net.calls[0].url, `https://api.upcitemdb.com/prod/v1/lookup?upc=${RUM}`);
  assert.equal(net.calls[0].headers.user_key, ITEMDB_KEY);
  assert.equal(net.calls[0].headers.key_type, '3scale');
});

test('providers: a 429 or a miss moves on to Open Food Facts; a hit missing its picture is filled from it', async () => {
  let net = fakeNet([[(u) => u.includes('upcitemdb'), json(429, { code: 'TOO_FAST' })], offHit(GIN, 'Lantern Hill Gin')]);
  let r = await askProviders(GIN, { env: {}, fetch: net.fetch });
  assert.equal(r.source, 'openfoodfacts');
  assert.deepEqual(r.tried.map((x) => `${x.source}:${x.status}`), ['upcitemdb:limited', 'openfoodfacts:hit']);
  assert.equal(r.product.size, '70 cl');
  // Go-UPC knows it but has no picture or size: Open Food Facts (free) fills them; UPCitemdb (quota) isn't asked.
  net = fakeNet([[(u) => u.startsWith('https://go-upc.com/'), json(200, { product: { name: 'Lantern Hill London Dry Gin', brand: 'Lantern Hill' } })], offHit(GIN, 'Gin')]);
  r = await askProviders(GIN, { env: { GO_UPC_KEY: GO_KEY }, fetch: net.fetch });
  assert.equal(r.product.name, 'Lantern Hill London Dry Gin');
  assert.equal(r.product.imageUrl, 'https://img.example/off.png');
  assert.equal(r.product.size, '70 cl');
  assert.deepEqual(net.hosts(), ['go-upc.com', 'world.openfoodfacts.org']);
  // Everyone rate-limited or down: unavailable (nothing is known, nothing will be kept).
  net = fakeNet([[() => true, json(429, {})]]);
  r = await askProviders(GIN, { env: {}, fetch: net.fetch });
  assert.equal(r.unavailable, true);
  net = fakeNet([[() => true, () => { throw new Error('offline'); }]]);
  assert.equal((await askProviders(GIN, { env: {}, fetch: net.fetch })).unavailable, true);
  // A real miss everywhere is a miss, not "unavailable".
  net = fakeNet([[(u) => u.includes('upcitemdb'), json(200, { code: 'OK', total: 0, items: [] })], [(u) => u.includes('openfoodfacts'), json(404, { status: 0 })]]);
  r = await askProviders(MISSING, { env: {}, fetch: net.fetch });
  assert.equal(r.product, null);
  assert.equal(r.unavailable, false);
});

// ---------- the picture ----------
test('pictures: https only, only the provider’s address, images only, up to 2 MB', async () => {
  const url = 'https://img.example/teq.png';
  const ok = await downloadImage(url, { fetch: async () => image(PNG), allowed: [url] });
  assert.equal(ok.mime, 'image/png');
  assert.equal(ok.w, 1);
  await assert.rejects(downloadImage(url, { fetch: async () => image(Buffer.from('<html>hi</html>'), 'text/html'), allowed: [url] }), /type/);
  await assert.rejects(downloadImage(url, { fetch: async () => image(Buffer.from('GIF89a................................'), 'image/gif'), allowed: [url] }), /type/);
  await assert.rejects(downloadImage(url, { fetch: async () => image(Buffer.from('not really a png, just text pretending to be one'), 'image/png'), allowed: [url] }), /type/, 'the bytes must be the picture it says');
  const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024 + 10)]);
  await assert.rejects(downloadImage(url, { fetch: async () => image(big, 'image/png', { 'content-length': String(big.length) }), allowed: [url] }), /big/);
  await assert.rejects(downloadImage(url, { fetch: async () => image(big), allowed: [url] }), /big/, 'counted as it streams too');
  await assert.rejects(downloadImage('http://img.example/teq.png', { fetch: async () => image(PNG), allowed: ['http://img.example/teq.png'] }), /url/);
  await assert.rejects(downloadImage('https://other.example/x.png', { fetch: async () => image(PNG), allowed: [url] }), /url/, 'only what the provider returned');
  await assert.rejects(downloadImage('https://127.0.0.1/x.png', { fetch: async () => image(PNG), allowed: ['https://127.0.0.1/x.png'] }), /url/);
  assert.equal(scanPhoto('image/png', PNG.toString('base64')).mime, 'image/png');
});

// ---------- the RPCs on a server ----------
let A, net, cookie, empCookie, adminCookie;
const routes = [];
before(async () => {
  net = fakeNet(routes);
  A = await startApp({ env: { GO_UPC_KEY: GO_KEY, UPC_DAILY_CAP: '5' }, upcFetch: net.fetch });
  const by = (role) => A.db.store.list('users', (u) => u.role === role && u.active !== false && u.email)[0];
  cookie = await cookieFor(A.base, by('manager').email);
  empCookie = await cookieFor(A.base, by('employee').email);
  adminCookie = await cookieFor(A.base, by('admin').email);
});
after(async () => { await A?.close(); });
async function rpc(c, method, args = {}) {
  const res = await fetch(`${A.base}/api/rpc/${method}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(c ? { cookie: c } : {}) }, body: JSON.stringify(args) });
  const text = await res.text();
  assert.doesNotMatch(text, new RegExp(`${GO_KEY}|${ITEMDB_KEY}`), 'never a key in an answer');
  return { status: res.status, body: JSON.parse(text) };
}

test('lookupUpc: asks the providers once, keeps the answer (hits 30 days, misses 1), and says what’s left today', async () => {
  routes.splice(0, routes.length, goHit(TEQUILA, 'Casa Sol Tequila Blanco 750ML'), [(u) => u === 'https://img.example/teq.png', image(PNG)],
    [(u) => u.includes('go-upc.com') || u.includes('upcitemdb') || u.includes('openfoodfacts'), json(404, {})]);
  const r = await rpc(empCookie, 'products.lookupUpc', { code: TEQUILA });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const out = r.body.result;
  assert.equal(out.found, true);
  assert.equal(out.source, 'go-upc');
  assert.equal(out.product.name, 'Casa Sol Tequila Blanco 750ML', 'mixed case stays as the provider wrote it');
  assert.equal(out.product.size, '750 ml');
  assert.equal(out.product.category, 'spirits');
  assert.equal(out.product.libraryCategory, 'spirits');
  assert.equal(out.existing, null);
  assert.equal(out.remainingToday, 4);
  const n = net.calls.length;
  const again = (await rpc(empCookie, 'products.lookupUpc', { code: `0${TEQUILA}` })).body.result;
  assert.equal(again.product.name, out.product.name);
  assert.equal(net.calls.length, n, 'the cache answered: no provider asked again');
  assert.equal(again.remainingToday, 4, 'a cache hit costs nothing');
  // A miss is kept a day.
  const miss = (await rpc(empCookie, 'products.lookupUpc', { code: MISSING })).body.result;
  assert.equal(miss.found, false);
  assert.equal(miss.needsLookup, undefined);
  const m = net.calls.length;
  await rpc(empCookie, 'products.lookupUpc', { code: MISSING });
  assert.equal(net.calls.length, m);
  const kept = A.db.store.get('upcCache', `00${MISSING}`);
  assert.ok(Date.parse(kept.until) - Date.parse(kept.at) <= 86400000 + 1000);
  const hit = A.db.store.get('upcCache', `00${TEQUILA}`);
  assert.ok(Date.parse(hit.until) - Date.parse(hit.at) >= 29 * 86400000);
  assert.doesNotMatch(JSON.stringify(A.db.store.list('upcCache')), new RegExp(GO_KEY), 'keys aren’t stored');
  // A bad code never reaches a provider; it's refused in Spanish too.
  const bad = await rpc(empCookie, 'products.lookupUpc', { code: '012345678901' });
  assert.equal(bad.status, 400);
  assert.match(translateError(bad.body.error, 'es'), /^Eso no es un código de barras/);
  assert.equal(net.calls.length, m);
  // The picture preview comes from the server, never the provider's site.
  const pic = await fetch(`${A.base}/api/stock/upc-image/${TEQUILA}`, { headers: { cookie: empCookie } });
  assert.equal(pic.status, 200);
  assert.equal(pic.headers.get('content-type'), 'image/png');
  assert.equal((await fetch(`${A.base}/api/stock/upc-image/${TEQUILA}`)).status, 401);
});

test('addFromScan: makes the product with its barcode and the provider’s picture; scanning it again finds it (no duplicate)', async () => {
  const before_ = A.db.store.list('products').length;
  const r = await rpc(empCookie, 'products.addFromScan', { code: TEQUILA, name: 'Casa Sol Tequila Blanco', brand: 'Casa Sol', category: 'spirits', size: '750 ml', unit: 'bottle', location: 'Back bar', useImage: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = r.body.result.product;
  assert.equal(r.body.result.created, true);
  assert.equal(r.body.result.photo, true);
  assert.equal(p.upc, TEQUILA);
  assert.deepEqual(p.upcs, [TEQUILA]);
  assert.equal(p.brand, 'Casa Sol');
  assert.equal(p.category, 'spirits');
  assert.equal(p.review, 'new', 'staff additions wait for a manager, as always');
  assert.equal(p.photos.length, 1);
  const photo = await fetch(`${A.base}/api/stock/photos/${p.photos[0].id}`, { headers: { cookie: empCookie } });
  assert.equal(photo.status, 200);
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), PNG);
  assert.equal(A.db.store.list('products').length, before_ + 1);
  // Again (another phone, the EAN-13 form of the code): the same product, nothing new.
  const twice = await rpc(cookie, 'products.addFromScan', { code: `0${TEQUILA}`, name: 'Tequila', useImage: true });
  assert.equal(twice.body.result.created, false);
  assert.equal(twice.body.result.product.id, p.id);
  assert.equal(A.db.store.list('products').length, before_ + 1);
  // And a lookup finds it in the library at once.
  const look = (await rpc(cookie, 'products.lookupUpc', { code: TEQUILA })).body.result;
  assert.equal(look.existing.id, p.id);
  assert.equal(look.existingBy, 'upc');
  // The library lists it with its barcode; products without one answer as before (no upc fields).
  const list = (await rpc(cookie, 'products.list')).body.result.products;
  assert.equal(list.find((x) => x.id === p.id).upc, TEQUILA);
  assert.ok(list.filter((x) => x.id !== p.id).every((x) => !('upc' in x) && !('upcs' in x)));
});

test('addFromScan: no picture when asked not to, or when it isn’t one; attachTo puts the barcode on a product already here', async () => {
  routes.splice(0, routes.length, [(u) => u.startsWith('https://go-upc.com/'), json(404, {})], itemdbHit(RUM, 'Isla Verde Dark Rum 1L', { images: ['https://img.example/rum.html'] }),
    [(u) => u === 'https://img.example/rum.html', image(Buffer.from('<html></html>'), 'text/html')]);
  const look = (await rpc(cookie, 'products.lookupUpc', { code: RUM })).body.result;
  assert.equal(look.source, 'upcitemdb');
  const r = (await rpc(cookie, 'products.addFromScan', { code: RUM, name: 'Isla Verde Dark Rum', category: 'spirits', size: '1 L', useImage: true })).body.result;
  assert.equal(r.created, true);
  assert.equal(r.photo, false, 'an HTML page is no picture');
  assert.equal(r.product.photos.length, 0);
  assert.equal(r.product.review, 'ok', 'a manager’s addition needs no review');
  // A product already in the library (no barcode yet): staff may put the barcode on it.
  const plain = A.db.store.list('products', (p) => p.status !== 'archived' && !p.upc)[0];
  const at = (await rpc(empCookie, 'products.addFromScan', { code: GIN, attachTo: plain.id })).body.result;
  assert.equal(at.attached, true);
  assert.equal(at.product.upc, GIN);
  assert.equal((await rpc(empCookie, 'products.lookupUpc', { code: GIN })).body.result.existing.id, plain.id);
  // Changing a barcode that's there is a manager's.
  const other = withCheck('08100000505');
  assert.equal((await rpc(empCookie, 'products.addFromScan', { code: other, attachTo: plain.id })).status, 403);
  assert.equal((await rpc(cookie, 'products.addFromScan', { code: other, attachTo: plain.id })).body.result.product.upcs.length, 2);
});

test('who may: signed in, with Stock lists on for the role; the daily cap; keys never shown anywhere', async () => {
  assert.equal((await rpc(null, 'products.lookupUpc', { code: TEQUILA })).status, 401);
  assert.equal((await rpc(null, 'products.addFromScan', { code: TEQUILA, name: 'x' })).status, 401);
  // Stock lists off for employees (Settings → Roles & features): refused like products.add.
  const saved = await rpc(adminCookie, 'roleFeatures.save', { roleFeatures: { employee: { stock: false } } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const off = await rpc(empCookie, 'products.lookupUpc', { code: TEQUILA });
  assert.equal(off.status, 403);
  assert.equal((await rpc(empCookie, 'products.add', { name: 'Anything', force: true })).status, 403, 'the same rule as adding a product');
  assert.equal((await rpc(empCookie, 'products.addFromScan', { code: TEQUILA, name: 'x' })).status, 403);
  await rpc(adminCookie, 'roleFeatures.save', { roleFeatures: {} });
  // The cap (5 today in this test): provider lookups only; then a clear 429 and nobody is asked.
  routes.splice(0, routes.length, [() => true, json(404, {})]);
  let left = 1;
  for (let i = 0; left > 0 && i < 10; i++) left = (await rpc(cookie, 'products.lookupUpc', { code: withCheck(`0810000100${i}`) })).body.result.remainingToday;
  assert.equal(left, 0);
  const n = net.calls.length;
  const capped = await rpc(cookie, 'products.lookupUpc', { code: withCheck('08100002000') });
  assert.equal(capped.status, 429);
  assert.match(capped.body.error, /used up/);
  assert.equal(net.calls.length, n);
  assert.match(translateError(capped.body.error, 'es'), /^Ya se usaron/);
  // Cached and library codes still answer past the cap.
  assert.equal((await rpc(cookie, 'products.lookupUpc', { code: TEQUILA })).status, 200);
  // Settings → Integrations: set / not set, never the key.
  const view = restaurantView({ env: { GO_UPC_KEY: GO_KEY }, mode: 'env' });
  assert.deepEqual(view.barcode, { goUpc: true, upcitemdb: 'trial', openFoodFacts: true, keys: { GO_UPC_KEY: true, UPCITEMDB_KEY: false } });
  assert.doesNotMatch(JSON.stringify(view), new RegExp(GO_KEY));
  assert.doesNotMatch(JSON.stringify(upcStatus({ GO_UPC_KEY: GO_KEY, UPCITEMDB_KEY: ITEMDB_KEY })), new RegExp(`${GO_KEY}|${ITEMDB_KEY}`));
  const route = await fetch(`${A.base}/api/integrations`, { headers: { cookie: adminCookie } });
  assert.doesNotMatch(await route.text(), new RegExp(GO_KEY));
});

test('tools: lookup_upc reads (catalog first), add_product takes a upc and dedupes by it', async () => {
  const mgr = A.db.store.list('users', (u) => u.role === 'manager' && u.active !== false)[0];
  const ctx = (scopes = [READ, WRITE]) => createToolContext({ db: A.db, userId: mgr.id, v: mgr.sessionVersion || 0, has: () => true, scopes, via: 'claude', client: 'Test client', upc: A.app.locals.upc || null });
  const look = await runTool(toolByName('lookup_upc'), { code: TEQUILA }, ctx([READ]));
  assert.equal(look.ok, true, look.error);
  assert.match(look.summary, /already in the catalog/);
  const add = toolByName('add_product');
  const dup = await runTool(add, { name: 'Tequila', upc: TEQUILA, confirm: true }, ctx());
  assert.equal(dup.ok, true, dup.error);
  assert.equal(dup.data.alreadyInCatalog, true);
  const code = withCheck('08100003000');
  const prev = await runTool(add, { name: 'Harbor Cherry Liqueur', category: 'spirits', upc: code }, ctx());
  assert.match(prev.summary, /^Preview only/);
  const done = await runTool(add, { name: 'Harbor Cherry Liqueur', category: 'spirits', upc: code, confirm: true }, ctx());
  assert.equal(done.ok, true, done.error);
  assert.equal(A.db.store.get('products', done.data.product.id).upc, code);
  assert.match(done.summary, /with barcode/);
});
