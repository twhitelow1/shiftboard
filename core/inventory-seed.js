// The demo's inventory control (server/app.js seeds it with SEED_DEMO, after the stock and recipe demos, so core/seed.js
// and the role-parity fingerprint don't change). Everything is invented: three vendors, a few house cocktails built on the
// demo catalog's bottles (core/stock-seed.js), two weeks of item sales as if from Toast, a monthly count from an outside
// service two weeks ago, last night's count, and an invoice in between whose tequila price went up. North Fork Vodka comes
// up short, so the dashboard has a variance to explain and the shopping list has something to order.
import { uid } from './store.js';
import { todayStr } from './time.js';
import { addDaysStr } from './inventory-math.js';
import { productKey } from './products.js';

const OZ = 29.5735;
const ing = (amount, unit, name, extra = {}) => ({ id: uid('ing'), amount, unit, name, note: '', recipeId: null, productId: null, batch: null, ...extra });

export function seedInventoryDemo(store, { now = new Date() } = {}) {
  if (store.get('invConfig', 'main') || !store.list('products').length) return;
  const today = todayStr(now);
  const at = (d) => `${d}T15:00:00.000Z`;
  const prod = (name) => store.list('products', (p) => p.status !== 'archived' && p.key === productKey(name))[0] || null;
  const P = {
    vodka: prod('North Fork Vodka'), gin: prod('Juniper Row Gin'), rum: prod('Harbor Light Silver Rum'), bourbon: prod('Old Mesa Bourbon'),
    tequila: prod('Agave Sol Blanco Tequila'), rose: prod('Casa Alba Rosé'), ginger: prod('Ginger beer'), soda: prod('Club soda'),
  };
  if (Object.values(P).some((p) => !p)) return; // not the demo catalog
  const by = store.list('users', (u) => u.role === 'manager')[0]?.id || null;
  store.insert('invConfig', { id: 'main', createdAt: at(addDaysStr(today, -45)), priceAlertPct: 3, liquorTargetPct: 20 });

  // Vendors (invented)
  const vendor = (name, f) => store.insert('invVendors', { id: uid('ivn'), name, key: productKey(name).replace(/[^a-z0-9]/g, ''), rep: '', phone: '', email: '', accountNumber: '', orderDays: [], deliveryDays: [], leadDays: 1, minimumCents: 0, notes: '', active: true, createdAt: at(addDaysStr(today, -45)), updatedAt: at(addDaysStr(today, -45)), ...f });
  const mesa = vendor('Mesa Beverage Co.', { rep: 'Rep: Jordan (Mesa)', phone: '555-010-2200', email: 'orders@mesa-beverage.example', accountNumber: 'MB-20417', orderDays: [1, 4], deliveryDays: [2, 5], minimumCents: 30000, notes: 'Order by 2 pm for next-day delivery' });
  const valley = vendor('Valley Distributing', { rep: 'Rep: Casey (Valley)', phone: '555-010-3300', email: 'sales@valley-dist.example', accountNumber: 'VD-8812', orderDays: [2], deliveryDays: [3], minimumCents: 20000 });
  const hillside = vendor('Hillside Wines', { rep: 'Rep: Robin (Hillside)', phone: '555-010-4400', email: 'hello@hillside-wines.example', accountNumber: 'HW-3391', orderDays: [3], deliveryDays: [4], minimumCents: 15000 });
  for (const v of [mesa, valley, hillside]) store.update('invVendors', v.id, { key: v.name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '') });

  // Vendor products and their first prices (45 days ago)
  const vps = {};
  const vp = (key, v, sku, pack, packQty, unitMl, caseCents) => {
    const d = addDaysStr(today, -45);
    const doc = store.insert('invVendorProducts', { id: uid('ivp'), vendorId: v.id, productId: P[key].id, sku, description: `${P[key].name} ${pack}`, pack, packQty, unitMl, casePriceCents: caseCents, unitPriceCents: Math.round(caseCents / packQty), updatedAt: at(d) });
    store.insert('invPrices', { id: uid('ipr'), vendorProductId: doc.id, vendorId: v.id, productId: P[key].id, date: d, at: at(d), casePriceCents: caseCents, unitPriceCents: Math.round(caseCents / packQty), unitMl, prevUnitPriceCents: null, changePct: null, alert: false, source: 'manual', invoiceId: null });
    vps[key] = doc;
  };
  vp('vodka', mesa, 'MB-1101', '12/1L', 12, 1000, 22200);
  vp('gin', mesa, 'MB-2204', '12/750ML', 12, 750, 25200);
  vp('rum', mesa, 'MB-3150', '12/1L', 12, 1000, 19800);
  vp('bourbon', mesa, 'MB-4410', '6/750ML', 6, 750, 16500);
  vp('tequila', mesa, 'MB-5120', '6/750ML', 6, 750, 15600);
  vp('rose', hillside, 'HW-ROSE12', '12/750ML', 12, 750, 13200);
  vp('ginger', valley, 'VD-GB24', '24/12OZ', 24, 354.9, 2880);

  // House recipes built on the catalog's bottles, and a batch they use
  const rAt = at(addDaysStr(today, -40));
  const recipe = (doc) => store.insert('recipes', { id: uid('rcp'), mark: '', glass: '', garnish: '', notes: '', yield: '', menuItemId: null, prices: [], method: [], kind: 'beverage', section: 'Cocktails', ...doc, createdAt: rAt, createdBy: by, updatedAt: rAt, updatedBy: by });
  const punch = recipe({ name: 'House punch batch', section: 'Syrups & house-made', yield: '2 L', ingredients: [ing('750', 'ml', 'Harbor Light Silver Rum', { productId: P.rum.id }), ing('1', 'l', 'Pineapple juice'), ing('250', 'ml', 'Lime juice')], method: ['Stir together, label and date.'] });
  const R = {
    'North Fork Vodka Soda': recipe({ name: 'North Fork Vodka Soda', prices: [10], ingredients: [ing('1 1/2', 'oz', 'North Fork Vodka', { productId: P.vodka.id }), ing('4', 'oz', 'Club soda')] }),
    'Harbor Mule': recipe({ name: 'Harbor Mule', prices: [12], ingredients: [ing('2', 'oz', 'Harbor Light Silver Rum', { productId: P.rum.id }), ing('4', 'oz', 'Ginger beer', { productId: P.ginger.id }), ing('.5', 'oz', 'Lime juice')] }),
    'Mesa Old Fashioned': recipe({ name: 'Mesa Old Fashioned', prices: [14], ingredients: [ing('2', 'oz', 'Old Mesa Bourbon', { productId: P.bourbon.id }), ing('.25', 'oz', 'Simple syrup'), ing('2', 'dash', 'Aromatic bitters')] }),
    'Sol Margarita': recipe({ name: 'Sol Margarita', prices: [13], ingredients: [ing('2', 'oz', 'Agave Sol Blanco Tequila', { productId: P.tequila.id }), ing('1', 'oz', 'Lime juice'), ing('.75', 'oz', 'Agave syrup')] }),
    'Juniper Tonic': recipe({ name: 'Juniper Tonic', prices: [11], ingredients: [ing('1 1/2', 'oz', 'Juniper Row Gin', { productId: P.gin.id }), ing('4', 'oz', 'Tonic')] }),
    'Casa Alba Rosé (glass)': recipe({ name: 'Casa Alba Rosé (glass)', section: 'Wine', prices: [12], ingredients: [ing('6', 'oz', 'Casa Alba Rosé', { productId: P.rose.id })] }),
    'Rabbit Punch': recipe({ name: 'Rabbit Punch', prices: [11], ingredients: [ing('4', 'oz', 'House punch batch', { recipeId: punch.id })] }),
  };

  // Two weeks of item sales, as the Toast sync keeps them. "Vodka Soda" is Toast's name: mapped by hand; the rosé maps itself by name; the
  // patio pitcher isn't mapped yet (Sales & mapping shows them); the burger is food.
  const daily = [
    ['Vodka Soda', 18, 1000, 'North Fork Vodka Soda', { Double: 3 }], ['Harbor Mule', 10, 1200], ['Mesa Old Fashioned', 8, 1400], ['Sol Margarita', 14, 1300],
    ['Juniper Tonic', 6, 1100], ['Casa Alba Rosé Glass', 9, 1200], ['Rabbit Punch', 5, 1100], ['Smash Burger', 22, 1600], ['Patio Pitcher', 2, 3800],
  ];
  const A = addDaysStr(today, -15), B = addDaysStr(today, -1);
  for (let i = 15; i >= 1; i--) {
    const d = addDaysStr(today, -i);
    const busy = [5, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay()) ? 1.4 : 1;
    for (const [item, n, cents, , mods] of daily) {
      const qty = Math.round(n * busy);
      store.insert('invSales', { id: `toast|${d}|${item.toLowerCase().replace(/[^a-z0-9]/g, '')}`, date: d, item, key: item.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, ''), qty, salesCents: qty * cents, modifiers: mods ? Object.fromEntries(Object.entries(mods).map(([k, v]) => [k, Math.round(v * busy)])) : {}, source: 'toast' });
    }
  }
  store.insert('invItemMap', { id: 'vodkasoda', item: 'Vodka Soda', recipeId: R['North Fork Vodka Soda'].id, ignore: false, multiplier: 1, updatedAt: at(addDaysStr(today, -20)), by });
  store.insert('invItemMap', { id: 'smashburger', item: 'Smash Burger', recipeId: null, ignore: true, multiplier: 1, updatedAt: at(addDaysStr(today, -20)), by });

  // What was really used per day between the counts (ml), from the same mix: what the counts are built from.
  const days = (d0, d1) => { const out = []; for (let d = addDaysStr(d0, 1); d <= d1; d = addDaysStr(d, 1)) out.push(d); return out; };
  const weekend = (d) => [5, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay());
  const used = (n, ml) => days(A, B).reduce((s, d) => s + Math.round(n * (weekend(d) ? 1.4 : 1)) * ml, 0);
  const vodkaMl = days(A, B).reduce((s, d) => s + (Math.round(18 * (weekend(d) ? 1.4 : 1)) + Math.round(3 * (weekend(d) ? 1.4 : 1))) * 1.5 * OZ, 0);
  const real = {
    vodka: vodkaMl * 1.22, // about a fifth more than the recipes say: the variance the demo shows
    rum: used(10, 2 * OZ) + used(5, 4 * OZ * (750 / 2000)), gin: used(6, 1.5 * OZ) * 1.02, bourbon: used(8, 2 * OZ) * 1.04, tequila: used(14, 2 * OZ) * 0.99,
    rose: used(9, 6 * OZ) * 1.01, ginger: used(10, 4 * OZ),
  };

  // The invoice in between (9 days ago): Mesa, with the tequila up from $26.00 to $27.50 a bottle (5.8%).
  const invDate = addDaysStr(today, -9);
  const lines = [
    ['vodka', 2, 22200], ['rum', 1, 19800], ['tequila', 2, 16500], ['bourbon', 1, 16500], ['gin', 1, 25200],
  ].map(([k, cases, caseCents], i) => ({ id: `ln${i + 1}`, description: `${P[k].name.toUpperCase()} ${vps[k].pack}`, sku: vps[k].sku, upc: '', qty: cases, pack: vps[k].pack, packQty: vps[k].packQty, unitMl: vps[k].unitMl, uom: 'case',
    unitCostCents: caseCents, extendedCents: cases * caseCents, productId: P[k].id, productName: P[k].name, vendorProductId: vps[k].id, match: 'sku', candidates: [], unknown: false, create: false, skip: false,
    qtyBase: cases * vps[k].packQty * vps[k].unitMl, unitsIn: cases * vps[k].packQty }));
  const sub = lines.reduce((s, l) => s + l.extendedCents, 0);
  const inv = store.insert('invInvoices', { id: uid('inv'), status: 'received', vendorId: mesa.id, vendorName: mesa.name, number: 'MB-558120', date: invDate, lines, subtotalCents: sub, taxCents: 0, otherCents: 1500, totalCents: sub + 1500,
    source: 'manual', fileId: null, createdBy: by, createdAt: at(invDate), receivedBy: by, receivedAt: at(invDate), orderId: null, checks: { linesOk: true, totalOk: true, duplicateOf: null, unknown: 0 } });
  for (const l of lines) store.insert('invMovements', { id: uid('imv'), productId: l.productId, date: invDate, kind: 'received', qtyBase: l.qtyBase, costPerBase: l.unitCostCents / l.packQty / l.unitMl, invoiceId: inv.id, lineId: l.id, at: at(invDate) });
  const tq = vps.tequila;
  store.update('invVendorProducts', tq.id, { casePriceCents: 16500, unitPriceCents: 2750, updatedAt: at(invDate) });
  store.insert('invPrices', { id: uid('ipr'), vendorProductId: tq.id, vendorId: mesa.id, productId: P.tequila.id, date: invDate, at: at(invDate), casePriceCents: 16500, unitPriceCents: 2750, unitMl: 750, prevUnitPriceCents: 2600, changePct: 5.8, alert: true, source: 'invoice', invoiceId: inv.id });
  const received = Object.fromEntries(lines.map((l) => [Object.keys(P).find((k) => P[k].id === l.productId), l.qtyBase]));

  // The counts: the outside service's monthly report (full) 15 days ago, and last night's shelf count.
  const startBottles = { vodka: 8, gin: 5, rum: 9, bourbon: 4.5, tequila: 6, rose: 48, ginger: 72 };
  const perUnit = { vodka: 1000, gin: 750, rum: 1000, bourbon: 750, tequila: 750, rose: 750, ginger: 354.9 };
  const round1 = (n) => Math.round(n * 10) / 10;
  const countLines = (f) => Object.keys(startBottles).map((k) => { const units = round1(Math.max(0, f(k))); return { productId: P[k].id, name: P[k].name, units, qtyBase: round1(units * perUnit[k]) }; });
  store.insert('invCounts', { id: uid('icn'), date: A, source: 'report', label: 'Monthly count (outside service)', location: '', full: true, lines: countLines((k) => startBottles[k]), unmatched: [], by, at: at(A) });
  store.insert('invCounts', { id: uid('icn'), date: B, source: 'app', label: 'Closing count', location: '', full: true,
    lines: countLines((k) => (startBottles[k] * perUnit[k] + (received[k] || 0) - real[k]) / perUnit[k]), unmatched: [], by, at: at(B) });
  // An employee's low-stock report already links to the catalog (core/eighty-six.js): it shows as a signal.
}
