// Inventory control (core/inventory.js, core/inventory-math.js, server/inventory-routes.js, server/tools/inventory.js):
// vendors and price history with change alerts, invoices read by a fake AI → matched → received (stock and prices), the
// duplicate check, count imports, Toast's item mix and Product Mix imports mapped to recipes (oz → ml, batches), variance,
// liquor cost %, the shopping list, who may use it (plan add-on, role feature), and the AI never writing without confirm.
// Every vendor, product, invoice and sale here is invented.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../core/store.js';
import { createService } from '../core/service.js';
import { seedDemo } from '../core/seed.js';
import { seedStockDemo } from '../core/stock-seed.js';
import { seedRecipesDemo } from '../core/recipe-seed.js';
import { seedInventoryDemo } from '../core/inventory-seed.js';
import { applyToastItems, canManageInventory } from '../core/inventory.js';
import {
  parsePack, unitInfo, recipeUsage, usageFromSales, varianceOf, costPct, suggestOrder, nextDelivery, cleanInvoice, checkInvoiceMath, countRows, salesRows, yieldMl, toCents, OZ,
} from '../core/inventory-math.js';
import { readTable } from '../core/smart-import.js';
import { translateError } from '../core/errors.js';
import { resolveFeatures, featuresForMethod, FEATURE_KEYS, PLANS, ADD_ON_KEYS } from '../server/platform/plans.js';
import { helperContext, invoiceFromReply } from '../server/inventory-routes.js';
import { toolByName, runTool, createToolContext, READ, WRITE } from '../server/tools/index.js';
import { startApp } from './helpers/app.js';
import { cookieFor } from './helpers/signin.js';
import { fakeAnthropic, text } from './helpers/fake-anthropic.js';

const NOW = new Date(2026, 10, 25, 12); // Wed Nov 25 2026
const TODAY = '2026-11-25';

/** A fresh restaurant: the demo people and catalog (no inventory data yet), as one person per role. */
function shop({ plan = null, inventoryDemo = false } = {}) {
  const store = new MemoryStore();
  seedDemo(store, { now: NOW });
  seedStockDemo(store, { now: NOW });
  seedRecipesDemo(store, { now: NOW });
  if (inventoryDemo) seedInventoryDemo(store, { now: NOW });
  const svc = createService(store, { now: () => NOW, planFeatures: plan });
  const of = (role) => store.list('users', (u) => u.role === role && u.active !== false).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[0];
  const call = (u, m, a = {}) => svc.call(store.get('users', u.id), m, a);
  return { store, svc, of, call, mgr: of('manager'), admin: of('admin'), emp: of('employee'), sup: of('supervisor') };
}
const prod = (store, name) => store.list('products', (p) => p.name === name)[0];
const refused = (fn, status, re) => assert.throws(fn, (e) => e.status === status && (!re || re.test(e.message)));

// ---------------------------------------------------------------- the math

test('units: packs and sizes, base units per product, partials, money in cents', () => {
  assert.deepEqual(parsePack('12/750ml'), { packQty: 12, unitMl: 750 });
  assert.deepEqual(parsePack('6 x 1L'), { packQty: 6, unitMl: 1000 });
  assert.deepEqual(parsePack('24/12OZ'), { packQty: 24, unitMl: 354.9 });
  assert.deepEqual(parsePack('CS 12/750'), { packQty: 12, unitMl: 750 });
  assert.deepEqual(parsePack('1.75 L'), { packQty: 1, unitMl: 1750 });
  assert.deepEqual(unitInfo({ size: '750 ml' }), { base: 'ml', perUnit: 750, unitMl: 750, packQty: 1 });
  assert.equal(unitInfo({ size: '' }).base, 'each');
  assert.equal(unitInfo({ size: '24 × 12 oz' }).perUnit, 354.9, 'a case of cans counts cans');
  assert.equal(toCents('$1,234.50'), 123450);
  assert.equal(toCents('(4.00)'), -400);
  assert.equal(toCents(27.5), 2750);
  assert.equal(yieldMl('About 3 cups'), 709.8);
  assert.equal(yieldMl('2 L'), 2000);
});

test('theoretical usage: items sold × recipe pours (oz → ml), batches by yield, doubles, unmapped items listed', () => {
  const products = { vod: { id: 'vod', size: '1 L' }, rum: { id: 'rum', size: '750 ml' } };
  const batch = { id: 'b', name: 'Punch batch', yield: '2 L', ingredients: [{ amount: '750', unit: 'ml', name: 'Rum', productId: 'rum' }, { amount: '1', unit: 'l', name: 'Pineapple juice' }, { amount: '250', unit: 'ml', name: 'Lime' }] };
  const recipes = new Map([
    ['vs', { id: 'vs', name: 'Vodka soda', ingredients: [{ amount: '1 1/2', unit: 'oz', name: 'Vodka', productId: 'vod' }, { amount: '', unit: 'top', name: 'Soda' }] }],
    ['p', { id: 'p', name: 'Punch', ingredients: [{ amount: '4', unit: 'oz', name: 'Punch batch', recipeId: 'b' }] }],
    ['b', batch],
  ]);
  const ctx = { recipes, productOf: (i) => products[i.productId] || null, infoOf: (p) => unitInfo(p) };
  const one = recipeUsage(recipes.get('vs'), 10, ctx);
  assert.equal(Math.round(one.usage.get('vod') * 10) / 10, Math.round(15 * OZ * 10) / 10, '10 × 1.5 oz = 443.6 ml');
  const p = recipeUsage(recipes.get('p'), 2, ctx);
  assert.equal(Math.round(p.usage.get('rum') * 10) / 10, Math.round(2 * 4 * OZ * (750 / 2000) * 10) / 10, 'a batch is used in proportion to its yield');
  const mapOf = (item) => ({ 'Vodka Soda': { recipeId: 'vs', multiplier: 1 }, 'Punch': { recipeId: 'p' }, Burger: { ignore: true } }[item] || null);
  const u = usageFromSales([{ item: 'Vodka Soda', qty: 10, modifiers: { Double: 3 } }, { item: 'Punch', qty: 2 }, { item: 'Burger', qty: 30 }, { item: 'Mystery Shot', qty: 4, salesCents: 2000 }], { mapOf, ...ctx });
  assert.equal(Math.round(u.usage.get('vod')), Math.round(13 * 1.5 * OZ), 'three doubles add three servings');
  assert.deepEqual(u.unmapped, [{ item: 'Mystery Shot', qty: 4, salesCents: 2000 }], 'ignored items are not unmapped');
});

test('variance math, liquor cost %, deliveries and order quantities', () => {
  const v = varianceOf({ start: 8000, received: 12000, usage: 13000, actual: 4500, costPerBase: 1.85 });
  assert.deepEqual([v.expected, v.variance, v.pct, v.valueCents], [7000, -2500, -19.2, -4625]);
  assert.equal(varianceOf({ start: 1, usage: 0, actual: 1 }).pct, null, 'no usage: no %');
  assert.equal(costPct(20558, 171200), 12);
  assert.equal(costPct(100, 0), null);
  // Ordered on a Wednesday from a vendor that takes orders Mon/Thu and delivers Tue/Fri, a day's lead.
  assert.deepEqual(nextDelivery('2026-11-25', { orderDays: [1, 4], deliveryDays: [2, 5], leadDays: 1 }), { orderDate: '2026-11-26', deliveryDate: '2026-11-27', days: 2 });
  assert.deepEqual(nextDelivery('2026-11-25', { orderDays: [2], deliveryDays: [3], leadDays: 1 }), { orderDate: '2026-12-01', deliveryDate: '2026-12-02', days: 7 }, 'the next order day, then the delivery day after the lead time');
  // 2 bottles on hand, 1 a day, 2 days to delivery, par 6, 4-day cycle, packs of 12 → 6 needed, one case.
  assert.deepEqual(suggestOrder({ onHandUnits: 2, parUnits: 6, dailyUnits: 1, daysToDelivery: 2, cycleDays: 4, packQty: 12, casePriceCents: 22200 }), { needUnits: 6, atDeliveryUnits: 0, cases: 1, units: 12, costCents: 22200 });
  // A fast mover needs a whole cycle even over par: 3 a day × 7 days = 21, 5 at delivery → 16 → two cases of 12.
  assert.equal(suggestOrder({ onHandUnits: 8, parUnits: 6, dailyUnits: 3, daysToDelivery: 1, cycleDays: 7, packQty: 12, casePriceCents: 100 }).cases, 2);
  assert.equal(suggestOrder({ onHandUnits: 20, parUnits: 6, dailyUnits: 1, daysToDelivery: 1, cycleDays: 4, packQty: 6 }).cases, 0, 'enough on hand: nothing');
});

test('invoices: the AI’s JSON is cleaned, the line math and total checked', () => {
  const inv = invoiceFromReply(JSON.stringify({ vendor: 'Cedar Ridge Spirits', invoiceNumber: 'CR-1001', date: '2026-11-20', lines: [
    { description: 'NORTH FORK VODKA 1L', sku: 'NF1', qty: 2, pack: '12/1L', uom: 'case', unitCost: 222, extended: 444, _unsure: ['sku'] },
    { description: 'COPPER KETTLE RYE 750', qty: 3, pack: '6/750ml', uom: 'case', unitCost: 150, extended: 400 },
  ], subtotal: 844, tax: 0, other: 15, total: 859, ignored: 'x' }));
  assert.equal(inv.vendorName, 'Cedar Ridge Spirits');
  assert.deepEqual(inv.lines.map((l) => [l.packQty, l.unitMl, l.uom, l.unitCostCents, l.extendedCents]), [[12, 1000, 'case', 22200, 44400], [6, 750, 'case', 15000, 40000]]);
  assert.deepEqual(inv.lines[0].unsure, ['sku']);
  const m = checkInvoiceMath(inv);
  assert.equal(m.lines[0].ok, true);
  assert.equal(m.lines[1].ok, false, '3 × $150 isn’t $400');
  assert.equal(m.totalOk, true, '$844 + $15 = $859');
  assert.equal(checkInvoiceMath(cleanInvoice({ ...inv, totalCents: 90000 })).totalOk, false);
});

// ---------------------------------------------------------------- vendors and prices

test('vendors, vendor products and price history: a change over the threshold alerts the admins and lists it', () => {
  const { store, call, mgr, admin } = shop();
  const vodka = prod(store, 'North Fork Vodka');
  const v = call(mgr, 'inventory.vendors.save', { name: 'Cedar Ridge Spirits', rep: 'Order desk', email: 'orders@cedar-ridge.example', orderDays: [1, 4], deliveryDays: [2, 5], leadDays: 1, minimum: '300', accountNumber: 'CR-77' });
  assert.equal(v.minimumCents, 30000);
  refused(() => call(mgr, 'inventory.vendors.save', { name: 'cedar ridge spirits' }), 409, /already a vendor/);
  const vp = call(mgr, 'inventory.vendorProducts.save', { vendorId: v.id, productId: vodka.id, sku: 'NF1', pack: '12/1L', casePrice: '216.00', date: '2026-10-01' });
  assert.deepEqual([vp.packQty, vp.unitMl, vp.unitPriceCents, vp.priceAlert], [12, 1000, 1800, false]);
  const n0 = store.list('notifications').length;
  const small = call(mgr, 'inventory.vendorProducts.save', { id: vp.id, casePrice: '220.00', date: '2026-10-15' }); // +1.85%: under 3%
  assert.equal(small.priceAlert, false);
  const big = call(mgr, 'inventory.vendorProducts.save', { id: vp.id, casePrice: '234.00', date: '2026-11-20' }); // 1833 → 1950: +6.4%
  assert.equal(big.priceAlert, true);
  assert.equal(big.changePct, 6.4);
  const told = store.list('notifications').slice(n0);
  assert.ok(told.some((x) => x.userId === admin.id) && told.some((x) => x.userId === mgr.id), 'admins and inventory managers are told');
  assert.match(told[0].i18n.en, /North Fork Vodka from Cedar Ridge Spirits up 6\.4%/);
  assert.match(told[0].i18n.es, /subió 6\.4%/);
  const list = call(mgr, 'inventory.prices.list', {});
  assert.deepEqual(list.changes.map((c) => c.changePct), [6.4], 'only the one over the threshold');
  assert.equal(call(mgr, 'inventory.prices.list', { all: true, days: 90 }).changes.length, 2);
  call(mgr, 'inventory.config.save', { priceAlertPct: 1 });
  call(mgr, 'inventory.vendorProducts.save', { id: vp.id, casePrice: '237.00' });
  assert.equal(call(mgr, 'inventory.prices.list', {}).changes.length, 2, 'the threshold is a setting');
});

// ---------------------------------------------------------------- receiving (through the server, with a fake AI)

const fake = fakeAnthropic();
const KEY = 'sk-ant-test-placeholder-inventory'; // not a real key: the fake client never sends it anywhere
let A;
const cookies = {};
before(async () => {
  A = await startApp({ env: { ANTHROPIC_API_KEY: KEY }, aiClient: fake.factory }); // today's real clock (the second step's codes follow it)
  const pick = (role) => A.db.store.list('users', (u) => u.role === role && u.active !== false).sort((a, b) => a.order - b.order)[0];
  cookies.manager = await cookieFor(A.base, pick('manager').email);
  cookies.employee = await cookieFor(A.base, pick('employee').email);
});
after(async () => { await A.close(); });
const post = async (path, body, cookie = cookies.manager) => {
  const res = await fetch(A.base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const rpc = (m, a, cookie) => post(`/api/rpc/${m}`, a, cookie);
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const invoiceReply = (number) => text(JSON.stringify({
  vendor: 'Mesa Beverage Co', invoiceNumber: number, date: '2026-11-24',
  lines: [
    { description: 'NORTH FORK VODKA 1L', sku: 'MB-1101', qty: 1, pack: '12/1L', uom: 'case', unitCost: 234.00, extended: 234.00 },
    { description: 'AGAVE SOL BLANCO TEQUILA 750ML', qty: 2, pack: '6/750ML', uom: 'case', unitCost: 171.00, extended: 342.00 },
    { description: 'COPPER KETTLE RYE 750ML', sku: 'MB-9001', qty: 1, pack: '6/750ML', uom: 'case', unitCost: 180.00, extended: 180.00 },
  ],
  subtotal: 756, tax: 0, other: 15, total: 771,
}));

test('receive from an invoice photo: the AI reads it, lines match by SKU and name, unknowns are flagged, confirm receives stock and prices; a second copy is a duplicate', async () => {
  const store = A.db.store;
  const filesBefore = store.list('inventoryFiles').length;
  fake.reply(invoiceReply('MB-560001'));
  const r = await post('/api/inventory/read', { kind: 'invoice', file: { name: 'invoice.png', mediaType: 'image/png', data: PIXEL } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const call = fake.calls.at(-1).params;
  assert.equal(call.messages[0].content[0].type, 'image', 'the picture is sent');
  assert.ok(!JSON.stringify(call).includes('North Fork Vodka"') && !/Harbor Light|@demo\.shiftboard/.test(JSON.stringify(call)), 'no catalog, prices or people are sent with it');
  const d = r.body.result.invoice;
  assert.equal(d.status, 'draft');
  assert.equal(d.vendorName, 'Mesa Beverage Co.', 'the vendor is recognized');
  assert.ok(d.fileId && store.list('inventoryFiles').length === filesBefore + 1, 'the picture is kept with the record');
  const [vodka, tequila, rye] = d.lines;
  assert.deepEqual([vodka.productName, vodka.match], ['North Fork Vodka', 'sku']);
  assert.deepEqual([tequila.productName, tequila.match], ['Agave Sol Blanco Tequila', 'name']);
  assert.equal(rye.unknown, true, 'a product the library doesn’t have');
  assert.equal(d.checks.linesOk, true);
  assert.equal(d.checks.totalOk, true);
  const file = await fetch(`${A.base}/api/inventory/files/${d.fileId}`, { headers: { Cookie: cookies.manager } });
  assert.equal(file.headers.get('content-type'), 'image/png');
  // Not until every line is matched, created or skipped.
  assert.equal((await rpc('inventory.invoices.confirm', { id: d.id })).status, 400);
  const before = store.list('invMovements').length;
  const ok = await rpc('inventory.invoices.confirm', { id: d.id, invoice: { lines: d.lines.map((l) => (l.unknown ? { ...l, create: true } : l)) } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.result.received, 3);
  assert.equal(ok.body.result.newProducts, 1);
  const moves = store.list('invMovements').slice(before);
  const vod = moves.find((m) => m.productId === vodka.productId);
  assert.equal(vod.qtyBase, 12000, 'a case of 12 one-liter bottles is 12,000 ml');
  assert.equal(moves.find((m) => m.productId === tequila.productId).qtyBase, 9000);
  const newRye = store.list('products', (p) => /COPPER KETTLE RYE/i.test(p.name))[0];
  assert.equal(newRye.review, 'new', 'a product added from an invoice waits for review');
  assert.equal(newRye.category, 'spirits');
  // Prices went into history: the tequila is $28.50 a bottle now, up from the demo’s $27.50 (3.6%): over 3%, an alert.
  const tq = store.list('invPrices', (x) => x.productId === tequila.productId).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  assert.deepEqual([tq.unitPriceCents, tq.prevUnitPriceCents, tq.changePct, tq.alert, tq.source], [2850, 2750, 3.6, true, 'invoice']);
  // The same invoice again: a duplicate.
  fake.reply(invoiceReply('MB 560001'));
  const again = (await post('/api/inventory/read', { kind: 'invoice', file: { name: 'invoice.png', mediaType: 'image/png', data: PIXEL } })).body.result.invoice;
  assert.equal(again.checks.duplicateOf?.number, 'MB-560001', 'same vendor and number (spacing and dashes don’t matter)');
  const dup = await rpc('inventory.invoices.confirm', { id: again.id });
  assert.equal(dup.status, 409);
  assert.match(dup.body.error, /already received/);
  await rpc('inventory.invoices.discard', { id: again.id });
  // Employees can't read invoices.
  assert.equal((await post('/api/inventory/read', { kind: 'invoice', text: 'x' }, cookies.employee)).status, 403);
});

test('a CSV invoice needs no AI; the inventory helper answers from a small summary and changes nothing', async () => {
  const calls = fake.calls.length;
  const rows = readTable('Item #,Description,Pack,Qty,Unit Price,Extended\nMB-3150,Harbor Light Silver Rum,12/1L,1,198.00,198.00\n');
  const r = await post('/api/inventory/read', { kind: 'invoice', rows, fields: { vendorName: 'Mesa Beverage Co.', number: 'CSV-1', date: '2026-11-24' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.result.source, 'csv');
  assert.equal(r.body.result.invoice.lines[0].productName, 'Harbor Light Silver Rum');
  assert.equal(fake.calls.length, calls, 'no AI call');
  // The helper: one call, purpose inventory_ai, only inventory numbers (no staff), no writes.
  const store = A.db.store;
  const snapshot = JSON.stringify(['invCounts', 'invMovements', 'invInvoices', 'invPrices', 'invOrders', 'invItemMap'].map((c) => store.list(c).length));
  fake.reply(text('North Fork Vodka came up 3.1 bottles short. Check the pour spec and comps.'));
  const a = await post('/api/inventory/ask', { question: 'Why is North Fork Vodka variance high?' });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.match(a.body.result.answer, /short/);
  const sent = JSON.stringify(fake.calls.at(-1).params);
  assert.match(sent, /North Fork Vodka/);
  assert.ok(!/@demo\.shiftboard|"usr_|Moe|Kelly/.test(sent), 'no people or ids');
  assert.equal(JSON.stringify(['invCounts', 'invMovements', 'invInvoices', 'invPrices', 'invOrders', 'invItemMap'].map((c) => store.list(c).length)), snapshot, 'answering changed nothing');
  const usage = store.list('aiUsage', (x) => x.id.startsWith('month:'))[0];
  assert.ok(usage.purposes.inventory_ai > 0, 'metered under the restaurant’s cap as inventory_ai');
  // The weekly card: the AI's concerns, saved as the summary (or the rules when AI can't run).
  fake.reply(text(JSON.stringify({ concerns: ['Vodka short 3 bottles'], actions: ['Spot-count vodka Friday'] })));
  const s = await post('/api/inventory/summary', {});
  assert.equal(s.status, 200);
  assert.deepEqual([s.body.result.source, s.body.result.concerns[0]], ['ai', 'Vodka short 3 bottles']);
});

test('tools: receive_invoice and record_count only preview without confirm: true', async () => {
  const store = A.db.store;
  const mgr = store.list('users', (u) => u.role === 'manager' && u.active !== false).sort((a, b) => a.order - b.order)[0];
  const ctx = createToolContext({ db: A.db, userId: mgr.id, v: mgr.sessionVersion || 0, scopes: [READ, WRITE] });
  const count = () => JSON.stringify(['invCounts', 'invMovements', 'invInvoices', 'invPrices'].map((c) => store.list(c).length));
  const before = count();
  const p = await runTool(toolByName('receive_invoice'), { vendor: 'Mesa Beverage Co.', number: 'T-9', lines: [{ description: 'Old Mesa Bourbon 750', qty: 1, pack: '6/750ml', uom: 'case', unitCost: 165, product: 'Old Mesa Bourbon' }] }, ctx);
  assert.equal(p.ok, true, p.error);
  assert.equal(p.data.preview, true);
  assert.equal(p.data.invoice.lines[0].product, 'Old Mesa Bourbon');
  const c = await runTool(toolByName('record_count'), { counts: [{ product: 'Juniper Row Gin', units: 4.5 }, { product: 'Nonexistent Brandy', units: 2 }] }, ctx);
  assert.equal(c.ok, true, c.error);
  assert.match(c.summary, /Preview only/);
  assert.equal(count(), before, 'previews save nothing');
  const done = await runTool(toolByName('record_count'), { counts: [{ product: 'Juniper Row Gin', units: 4.5 }], confirm: true }, ctx);
  assert.equal(done.ok, true, done.error);
  assert.equal(store.list('invCounts').at(-1).lines[0].qtyBase, 3375, '4.5 bottles of 750 ml');
  const emp = store.list('users', (u) => u.role === 'employee' && u.active !== false)[0];
  const ectx = createToolContext({ db: A.db, userId: emp.id, v: emp.sessionVersion || 0, scopes: [READ, WRITE] });
  assert.equal((await runTool(toolByName('get_variances'), {}, ectx)).status, 403, 'employees don’t get the tools');
});

// ---------------------------------------------------------------- counts, sales, mapping, the picture

test('a third-party count report and a quick shelf count become count snapshots', () => {
  const { store, call, mgr } = shop();
  const rows = [['ACME Inventory Services — Monthly count'], ['Item', 'Size', 'Full', 'Partial', 'Ext Value'], ['North Fork Vodka', '1L', '6', '4', '$111.00'], ['Juniper Row Gin', '750ml', '3', '.5', '$73.50'], ['Imaginary Amaro', '750ml', '2', '', '$50'], ['TOTAL', '', '', '', '$234.50']];
  const read = countRows(rows);
  assert.deepEqual(read.map((r) => [r.name, r.units, r.valueCents]), [['North Fork Vodka', 6.4, 11100], ['Juniper Row Gin', 3.5, 7350], ['Imaginary Amaro', 2, 5000]]);
  const pv = call(mgr, 'inventory.counts.preview.get', { rows: read });
  assert.deepEqual([pv.matched, pv.unmatched], [2, 1]);
  const saved = call(mgr, 'inventory.counts.save', { date: '2026-11-01', rows: read, source: 'report', full: true, label: 'Monthly' });
  assert.deepEqual(saved.lines.map((l) => [l.name, l.qtyBase]), [['North Fork Vodka', 6400], ['Juniper Row Gin', 2625]]);
  assert.deepEqual(saved.unmatched, ['Imaginary Amaro']);
  // Two shelves the same night add up; the same shelf again replaces its own count.
  const vodka = prod(store, 'North Fork Vodka');
  call(mgr, 'inventory.counts.save', { date: '2026-11-08', location: 'Back bar', rows: [{ productId: vodka.id, units: 2 }] });
  call(mgr, 'inventory.counts.save', { date: '2026-11-08', location: 'Liquor room', rows: [{ productId: vodka.id, units: 5 }] });
  call(mgr, 'inventory.counts.save', { date: '2026-11-08', location: 'Back bar', rows: [{ productId: vodka.id, units: 1.5 }] });
  assert.equal(call(mgr, 'inventory.status.get').products.find((p) => p.productId === vodka.id).lastCount.units, 6.5);
  refused(() => call(mgr, 'inventory.counts.save', { date: '2026-12-25', rows: read }), 400, /future/);
});

test('Toast item mix and a Product Mix export: mapped to recipes (auto by name, remembered by hand), usage, variance and liquor cost', () => {
  const { store, call, mgr } = shop();
  const vodka = prod(store, 'North Fork Vodka');
  const at = '2026-11-20T10:00:00Z';
  const recipe = store.insert('recipes', { id: 'rcp_t_vs', name: 'House Vodka Soda', kind: 'beverage', section: 'Cocktails', yield: '', prices: [10], method: [], ingredients: [{ id: 'i1', amount: '1 1/2', unit: 'oz', name: 'North Fork Vodka', productId: vodka.id }], createdAt: at });
  store.insert('recipes', { id: 'rcp_t_b', name: 'Vodka batch', kind: 'beverage', section: 'Syrups & house-made', yield: '1 L', prices: [], method: [], ingredients: [{ id: 'i2', amount: '500', unit: 'ml', name: 'North Fork Vodka', productId: vodka.id }, { id: 'i3', amount: '500', unit: 'ml', name: 'Cranberry' }], createdAt: at });
  store.insert('recipes', { id: 'rcp_t_cape', name: 'Cape Breeze', kind: 'beverage', section: 'Cocktails', yield: '', prices: [11], method: [], ingredients: [{ id: 'i4', amount: '4', unit: 'oz', name: 'Vodka batch', recipeId: 'rcp_t_b' }], createdAt: at });
  call(mgr, 'inventory.counts.save', { date: '2026-11-20', rows: [{ productId: vodka.id, units: 10 }], full: true });
  // Toast's orders for the 21st (the sync's hook): 20 vodka sodas (4 doubles), a voided one, a gift card.
  const orders = [{ checks: [{ selections: [
    { displayName: 'House Vodka Soda', quantity: 16, price: 160 }, { displayName: 'House Vodka Soda', quantity: 4, price: 60, modifiers: [{ displayName: 'Double' }] },
    { displayName: 'House Vodka Soda', quantity: 1, price: 10, voided: true }, { displayName: 'Gift Card', quantity: 1, price: 50, selectionType: 'TOAST_CARD_SELL' },
  ] }] }, { voided: true, checks: [{ selections: [{ displayName: 'House Vodka Soda', quantity: 9, price: 90 }] }] }];
  assert.equal(applyToastItems(store, { date: '2026-11-21', orders }).items, 1);
  const doc = store.list('invSales', (s) => s.source === 'toast')[0];
  assert.deepEqual([doc.qty, doc.salesCents, doc.modifiers.Double], [20, 22000, 4]);
  // The Product Mix export for the 22nd: "Cape Breeze" maps itself; "Breeze Pitcher" needs a hand.
  const csv = readTable('Menu Group,Menu Item,Item Qty,Net Amount\nCocktails,Cape Breeze,10,"$110.00"\nCocktails,Breeze Pitcher,2,$60.00\nTotal,,12,$170.00\n');
  const sales = salesRows(csv, { fallbackDate: '2026-11-22' });
  assert.deepEqual(sales.map((s) => [s.item, s.qty, s.salesCents, s.date]), [['Cape Breeze', 10, 11000, '2026-11-22'], ['Breeze Pitcher', 2, 6000, '2026-11-22']]);
  const imp = call(mgr, 'inventory.sales.import', { rows: sales });
  assert.deepEqual([imp.imported, imp.unmapped], [2, 1]);
  const map = call(mgr, 'inventory.mapping.get');
  assert.deepEqual(map.items.map((i) => [i.item, i.status]), [['Breeze Pitcher', 'unmapped'], ['House Vodka Soda', 'auto'], ['Cape Breeze', 'auto']]);
  call(mgr, 'inventory.mapping.save', { items: [{ item: 'Breeze Pitcher', recipeId: 'rcp_t_cape', multiplier: 4 }] });
  assert.equal(call(mgr, 'inventory.mapping.get').items.find((i) => i.item === 'Breeze Pitcher').status, 'saved', 'remembered');
  // Usage: 24 servings × 1.5 oz (the doubles), plus (10 + 2 × 4) Cape Breezes × 4 oz of a batch that's half vodka.
  const used = 24 * 1.5 * OZ + 18 * 4 * OZ * 0.5;
  const st = call(mgr, 'inventory.status.get').products.find((p) => p.productId === vodka.id);
  assert.equal(st.usedUnits, Math.round((used / 1000) * 10) / 10);
  // The count on the 22nd: 10 L − used = expected; counted a liter less → about a liter short.
  call(mgr, 'inventory.counts.save', { date: '2026-11-22', rows: [{ productId: vodka.id, units: Math.round((10000 - used - 1000) / 100) / 10 }], full: true });
  call(mgr, 'inventory.vendors.save', { name: 'Cedar Ridge Spirits' });
  const vid = call(mgr, 'inventory.vendors.list').vendors[0].id;
  call(mgr, 'inventory.vendorProducts.save', { vendorId: vid, productId: vodka.id, pack: '12/1L', casePrice: '240' });
  const [v] = call(mgr, 'inventory.variances.get').variances;
  assert.equal(v.name, 'North Fork Vodka');
  assert.ok(Math.abs(v.varianceUnits + 1) <= 0.1, `about a bottle short (${v.varianceUnits})`);
  assert.equal(v.flag, 'short');
  assert.ok(Math.abs(v.valueCents + 2000) <= 100, 'at $20 a liter');
  // Liquor cost: actual = (10 L − counted) × $0.02/ml ÷ the beverage sales between the counts ($220 + $110 + $60).
  const lc = call(mgr, 'inventory.cost.get');
  assert.equal(lc.actual.salesCents, 39000);
  assert.equal(lc.actual.pct, costPct(lc.actual.costCents, 39000));
  assert.ok(lc.actual.pct > 0 && lc.actual.pct < 100);
  // A Toast sync of the 22nd would win over the import of the same day (no double counting).
  applyToastItems(store, { date: '2026-11-22', orders: [{ checks: [{ selections: [{ displayName: 'Cape Breeze', quantity: 1, price: 11 }] }] }] });
  assert.equal(call(mgr, 'inventory.sales.list', { from: '2026-11-22', to: '2026-11-22' }).items.reduce((s, i) => s + i.qty, 0), 1);
  assert.equal(recipe.id, 'rcp_t_vs');
});

test('the demo’s dashboard and shopping list: a vodka shortage, a price alert, orders per vendor with packs and minimums; approve makes an order an invoice can match', () => {
  const { store, call, mgr } = shop({ inventoryDemo: true });
  const d = call(mgr, 'inventory.dashboard.get');
  assert.equal(d.variances[0].name, 'North Fork Vodka');
  assert.equal(d.variances[0].flag, 'short');
  assert.ok(d.prices.some((p) => p.productName === 'Agave Sol Blanco Tequila' && p.changePct === 5.8));
  assert.ok(d.cost.weeks.some((w) => w.pct > 0));
  assert.ok(d.concerns.some((c) => /North Fork Vodka/.test(c.en) && /faltan/.test(c.es)));
  const s = call(mgr, 'inventory.shopping.get');
  const mesa = s.vendors.find((v) => v.vendorName === 'Mesa Beverage Co.');
  assert.ok(mesa.lines.length && mesa.lines.every((l) => l.cases >= 1 && l.units === l.cases * l.packQty), 'whole cases');
  assert.equal(mesa.totalCents, mesa.lines.reduce((t, l) => t + l.costCents, 0));
  const valley = s.vendors.find((v) => v.vendorName === 'Valley Distributing');
  assert.equal(valley.belowMinimum, true, 'one case of ginger beer is under Valley’s $200 minimum');
  const order = call(mgr, 'inventory.orders.approve', { vendorId: mesa.vendorId, lines: mesa.lines.map((l) => ({ productId: l.productId, cases: l.cases + (l.name.includes('Rum') ? 1 : 0) })) });
  assert.equal(order.status, 'approved');
  assert.equal(order.totalCents, order.lines.reduce((t, l) => t + l.cases * l.casePriceCents, 0));
  call(mgr, 'inventory.orders.setStatus', { id: order.id, status: 'sent' });
  // An invoice from the same vendor matches the open order and marks it received.
  const draft = call(mgr, 'inventory.invoices.saveDraft', { invoice: { vendorName: 'Mesa Beverage Co.', number: 'MB-777', date: TODAY, lines: [{ description: 'Old Mesa Bourbon', qty: 1, pack: '6/750ml', uom: 'case', unitCost: '165.00', productId: prod(store, 'Old Mesa Bourbon').id }] } });
  assert.equal(draft.checks.orderId, order.id);
  call(mgr, 'inventory.invoices.confirm', { id: draft.id });
  assert.equal(store.get('invOrders', order.id).status, 'received');
});

test('who may use it: the plan add-on, the role feature, employees never; errors in Spanish', () => {
  assert.ok(FEATURE_KEYS.includes('inventory') && ADD_ON_KEYS.includes('inventory'));
  assert.ok(!PLANS.starter.features.includes('inventory') && !PLANS.pro.features.includes('inventory'), 'an add-on, in no self-serve plan');
  assert.equal(resolveFeatures('pro', { inventory: true }).inventory, true, 'a restaurant’s override turns it on');
  assert.deepEqual(featuresForMethod('inventory.status.get'), ['inventory']);
  const off = shop({ plan: resolveFeatures('pro') });
  refused(() => off.call(off.mgr, 'inventory.dashboard.get'), 403, /Not included in your plan/);
  const on = shop({ plan: resolveFeatures('pro', { inventory: true }) });
  assert.ok(on.call(on.mgr, 'inventory.dashboard.get').date);
  refused(() => on.call(on.emp, 'inventory.dashboard.get'), 403, /inventory access/);
  refused(() => on.call(on.sup, 'inventory.status.get'), 403, /inventory access/);
  assert.equal(canManageInventory(on.emp, on.svc.settings()), false);
  on.call(on.admin, 'roleFeatures.save', { roleFeatures: { supervisor: { inventoryManage: true } } });
  assert.ok(on.call(on.sup, 'inventory.status.get').products, 'supervisors when an admin turns it on');
  on.call(on.admin, 'roleFeatures.save', { roleFeatures: { manager: { inventoryManage: false } } });
  refused(() => on.call(on.mgr, 'inventory.status.get'), 403);
  // Employees still report low stock as before.
  assert.ok(on.call(on.emp, 'eightySix.report', { listId: on.store.list('eightySixLists')[0].id, name: 'North Fork Vodka', status: 'low' }));
  assert.equal(translateError('Only managers with inventory access can do this', 'es'), 'Solo los gerentes con acceso al inventario pueden hacer esto');
  assert.equal(translateError('Invoice MB-1 from Mesa Beverage Co. was already received on 2026-11-20', 'es'), 'La factura MB-1 de Mesa Beverage Co. ya se recibió el 2026-11-20');
});

test('the helper’s data: only what the question needs, no people', () => {
  const { svc } = shop({ inventoryDemo: true });
  const v = svc.inventory;
  const prices = helperContext(v, 'Which prices went up this month?');
  assert.ok(prices.priceChanges?.length && !prices.variances && !prices.shoppingList, 'a price question gets prices');
  const order = helperContext(v, 'What should I order Monday?');
  assert.ok(order.shoppingList && !order.priceChanges);
  const why = helperContext(v, 'why is North Fork Vodka variance high?');
  assert.deepEqual(why.variances.map((x) => x.product), ['North Fork Vodka'], 'just the product asked about');
  const all = helperContext(v, 'flag concerns this week');
  assert.ok(all.concerns.length && all.liquorCost && all.variances);
  assert.ok(!/usr_|"by"|@/.test(JSON.stringify(all)), 'no people or ids');
});
