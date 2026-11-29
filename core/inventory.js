// Inventory control (an admin add-on): vendors and prices, receiving stock from invoices, counts, sales depletion from
// Toast, variance and shortage watch, liquor cost %, and the weekly shopping list. core/service.js merges these RPCs
// in (new RPCs only: nothing that existed answers differently). The math is core/inventory-math.js; AI reading and the
// inventory helper are server/inventory-routes.js; the web page is web/src/pages/Inventory.jsx, the phone's
// mobile/src/app/(app)/inventory*.tsx.
//
// Plan feature `inventory` (an add-on: server/platform/plans.js). Role feature `inventoryManage` (core/role-features.js:
// managers and admins by default, supervisors when turned on, never employees), checked here, not per RPC. Employees
// keep reporting low stock and 86s as before (core/eighty-six.js, core/stock.js): those are read here as signals.
//
// Collections (all new)
//   invConfig         'main': { priceAlertPct, liquorTargetPct, liquorCategories, modifierRules, updatedAt }
//   invVendors        { id, name, key, rep, phone, email, accountNumber, orderDays [0-6], deliveryDays [0-6], leadDays,
//                       minimumCents, notes, active, createdAt, updatedAt }
//   invVendorProducts { id, vendorId, productId, sku, description, pack, packQty, unitMl, casePriceCents, unitPriceCents, updatedAt }
//   invPrices         price history: { id, vendorProductId, vendorId, productId, date, at, casePriceCents, unitPriceCents,
//                       prevUnitPriceCents, changePct, alert, source: 'invoice' | 'manual', invoiceId }
//   invInvoices       { id, status: 'draft' | 'received' | 'discarded', vendorId, vendorName, number, date, lines, subtotalCents,
//                       taxCents, otherCents, totalCents, fileId, source: 'ai' | 'csv' | 'manual' | 'tool', orderId, createdBy,
//                       createdAt, receivedBy, receivedAt }
//   inventoryFiles    the invoice picture or PDF (base64, LAZY_DATA in server/db.js; served at /api/inventory/files/:id)
//   invMovements      stock received: { id, productId, date, kind: 'received', qtyBase, costPerBase, invoiceId, lineId, at }
//   invCounts         { id, date, source: 'report' | 'app' | 'tool', label, location, full, lines: [{ productId, name, units,
//                       qtyBase, valueCents }], unmatched: [name], by, at }
//   invSales          item sales: { id: '<source>|<date>|<item key>', date, item, key, qty, salesCents, modifiers, source: 'toast' | 'import' }
//   invItemMap        a sold item → a recipe: { id: item key, item, recipeId, ignore, multiplier, updatedAt, by }
//   invUnits          a product's unit override: { id: productId, unitMl, base, packQty }
//   invOrders         { id, vendorId, status: 'approved' | 'sent' | 'received' | 'canceled', lines, totalCents, deliveryDate,
//                       notes, createdBy, createdAt, sentAt, receivedAt, invoiceId }
//   invSummaries      the weekly AI summary card: { id: week, week, concerns, actions, text, at, by, source: 'ai' | 'rules' }
import { uid } from './store.js';
import { atLeast, roleOf } from './roles.js';
import { roleAllows } from './role-features.js';
import { todayStr } from './time.js';
import { newProduct, productCategories, sureMatch } from './products.js';
import { productByUpc, gtinOf, guessCategory as upcGuess } from './upc.js';
import { batchDefault } from './recipe-batch.js';
import {
  unitInfo, toUnits, fromUnits, usageFromSales, varianceOf, varianceFlag, costPct, nextDelivery, suggestOrder, addDaysStr, weekOf, daysApart,
  nameScore, nameKey, invoiceKey, cleanInvoice, checkInvoiceMath, lineBase, DEFAULT_MODIFIERS, toCents, toNum, DAY, dowOf,
} from './inventory-math.js';

/** A library category for a new product named on an invoice or a count: the barcode guesser's, else spirits when the name says so. */
function guessCategory(name) {
  const g = upcGuess(name);
  if (g && g !== 'other') return g === 'liqueur' ? 'spirits' : g;
  return batchDefault(name).include ? 'spirits' : 'other';
}

export const DEFAULT_CONFIG = { priceAlertPct: 3, liquorTargetPct: 20, liquorCategories: ['spirits', 'wine', 'beer'], modifierRules: DEFAULT_MODIFIERS, usageDays: 28, varianceFlagPct: 10, varianceFlagCents: 2500 };
export const MAX_FILE_BYTES = 1_500_000; // an invoice picture or PDF kept with the record (base64 decoded size)
export const ORDER_STATUSES = ['approved', 'sent', 'received', 'canceled'];
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const days = (v) => (Array.isArray(v) ? [...new Set(v.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : []);
const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

/** May this person run inventory control? Super Admins always; otherwise supervisors and up whose role has inventoryManage. */
export const canManageInventory = (u, settings) => !!u && (roleOf(u) === 'super_admin' || (atLeast(u, 'supervisor') && roleAllows(u, settings).inventoryManage === true));

/** Notifications, in each language. Product and vendor names are the restaurant's and stay as typed. */
export const TEXT = {
  priceUp: (p, v, pct, from, to) => ({ en: `Price change: ${p} from ${v} ${pct > 0 ? 'up' : 'down'} ${Math.abs(pct)}% (${from} → ${to})`, es: `Cambio de precio: ${p} de ${v} ${pct > 0 ? 'subió' : 'bajó'} ${Math.abs(pct)}% (${from} → ${to})` }),
};
const money = (c) => (c == null ? '—' : `$${(c / 100).toFixed(2)}`);

/**
 * Toast's orders for one business date → that date's item mix in invSales (source 'toast'), replacing what was there.
 * Called by server/toast-sync.js inside the day's write when inventory control is in use (invConfig exists). Voided
 * orders, checks and selections are left out; gift cards aren't items.
 */
export function applyToastItems(store, { date, orders }) {
  if (!DAY.test(date || '')) return { items: 0 };
  for (const d of store.list('invSales', (x) => x.source === 'toast' && x.date === date)) store.remove('invSales', d.id);
  const by = new Map();
  for (const o of orders || []) {
    if (!o || o.voided || o.deleted) continue;
    for (const c of o.checks || []) {
      if (!c || c.voided || c.deleted) continue;
      for (const s of c.selections || []) {
        if (!s || s.voided || /TOAST_CARD|HOUSE_ACCOUNT/.test(String(s.selectionType || '')) || /^gift ?card/i.test(String(s.displayName || ''))) continue;
        const item = text(s.displayName || s.item?.name, 100);
        if (!item) continue;
        const k = nameKey(item);
        const cur = by.get(k) || { item, qty: 0, salesCents: 0, modifiers: {} };
        const q = Number(s.quantity) || 1;
        cur.qty = Math.round((cur.qty + q) * 100) / 100;
        cur.salesCents += Math.round((Number(s.price) || 0) * 100);
        for (const m of s.modifiers || []) { const n = text(m?.displayName, 60); if (n && !m.voided) cur.modifiers[n] = (cur.modifiers[n] || 0) + q * (Number(m.quantity) || 1); }
        by.set(k, cur);
      }
    }
  }
  for (const [k, v] of by) store.insert('invSales', { id: `toast|${date}|${k}`, date, key: k, ...v, source: 'toast' });
  return { items: by.size };
}
/** Is inventory control in use here (someone opened it)? The Toast sync only keeps the item mix then. */
export const inventoryInUse = (store) => !!store.get('invConfig', 'main');

export function inventoryApi({ store, now, settings, notify, fail, planHas = () => true, langOf = () => 'en' }) {
  const iso = () => now().toISOString();
  const today = () => todayStr(now());
  const fresh = (a) => store.get('users', a.id) || a;
  const canManage = (a) => canManageInventory(fresh(a), settings());
  function need(a) {
    if (!a) fail(401, 'Please sign in');
    if (!planHas('inventory')) fail(403, 'Not included in your plan');
    if (!canManage(a)) fail(403, 'Only managers with inventory access can do this');
  }
  const cfg = () => ({ ...DEFAULT_CONFIG, ...(store.get('invConfig', 'main') || {}) });
  function ensureConfig() { if (!store.get('invConfig', 'main')) store.insert('invConfig', { id: 'main', createdAt: iso() }); }

  // ---------------- products, units, costs
  const product = (id) => (id ? store.get('products', id) : null);
  const activeProducts = () => store.list('products', (p) => p.status !== 'archived');
  const vendorProducts = () => store.list('invVendorProducts');
  /** The vendor product a product is bought as: the one priced most recently. */
  function preferredVp(productId) {
    return vendorProducts().filter((v) => v.productId === productId).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0] || null;
  }
  function infoOf(p) {
    if (!p) return unitInfo(null);
    const o = store.get('invUnits', p.id);
    const base = unitInfo(p, o);
    if (base.base === 'each' && !o) { const vp = preferredVp(p.id); if (vp?.unitMl) return { base: 'ml', perUnit: vp.unitMl, unitMl: vp.unitMl, packQty: vp.packQty || 1 }; }
    return base;
  }
  /** The latest price per base unit (cents per ml, or per each), from price history, else the vendor product, else a count's value. */
  function costPerBase(productId) {
    const p = product(productId);
    const info = infoOf(p);
    const last = store.list('invPrices', (x) => x.productId === productId && x.unitPriceCents != null).sort((a, b) => `${b.date}${b.at}`.localeCompare(`${a.date}${a.at}`))[0];
    if (last) return last.unitPriceCents / (last.unitMl && info.base === 'ml' ? last.unitMl : info.perUnit);
    const vp = preferredVp(productId);
    if (vp?.unitPriceCents != null) return vp.unitPriceCents / (info.base === 'ml' ? vp.unitMl || info.perUnit : 1);
    const c = store.list('invCounts').flatMap((x) => x.lines.filter((l) => l.productId === productId && l.valueCents > 0 && l.qtyBase > 0)).pop();
    return c ? c.valueCents / c.qtyBase : 0;
  }
  /** The product an ingredient is: its productId, else a sure name match in the library. */
  const ingCache = new Map();
  function productOf(ing) {
    if (ing.productId) { const p = product(ing.productId); if (p && p.status !== 'archived') return p; }
    const k = nameKey(ing.name);
    if (!ingCache.has(k)) ingCache.set(k, sureMatch(store, ing.name) || null);
    return ingCache.get(k);
  }

  // ---------------- sales and mapping
  const recipes = () => new Map(store.list('recipes').map((r) => [r.id, r]));
  function autoRecipe(item) {
    const k = nameKey(item);
    let best = null;
    for (const r of store.list('recipes')) {
      if (nameKey(r.name) === k) return { recipeId: r.id, score: 100 };
      const s = nameScore(item, r.name);
      if (s >= 85 && (!best || s > best.score)) best = { recipeId: r.id, score: s };
    }
    return best;
  }
  /** How a sold item becomes product usage: the saved mapping, else an automatic one by name (remembered when saved). */
  function mapOf(item) {
    const saved = store.get('invItemMap', nameKey(item));
    if (saved) return saved;
    const auto = autoRecipe(item);
    return auto ? { recipeId: auto.recipeId, multiplier: 1, auto: true } : null;
  }
  /** Item sales with from < date ≤ to (a date synced from Toast uses Toast's numbers only, not an import of the same day). */
  function salesIn(from, to) {
    const all = store.list('invSales', (s) => (!from || s.date > from) && (!to || s.date <= to));
    const toastDays = new Set(all.filter((s) => s.source === 'toast').map((s) => s.date));
    return all.filter((s) => s.source === 'toast' || !toastDays.has(s.date));
  }
  function usageIn(from, to) {
    return usageFromSales(salesIn(from, to), { mapOf, recipes: recipes(), productOf, infoOf, modifierRules: cfg().modifierRules });
  }
  const receivedIn = (productId, from, to) => store.list('invMovements', (m) => m.productId === productId && m.kind === 'received' && (!from || m.date > from) && (!to || m.date <= to)).reduce((s, m) => s + m.qtyBase, 0);

  // ---------------- counts
  /** A product's counts by date: [{ date, qtyBase }], oldest first. On one date, each location's latest count, added up. */
  function countsOf(productId) {
    const byDate = new Map();
    for (const c of store.list('invCounts').sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
      const line = c.lines.find((l) => l.productId === productId);
      if (!line) continue;
      const d = byDate.get(c.date) || new Map();
      d.set(c.location || '', line.qtyBase);
      byDate.set(c.date, d);
    }
    return [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, locs]) => ({ date, qtyBase: round1([...locs.values()].reduce((s, q) => s + q, 0)) }));
  }

  // ---------------- the picture
  function tracked() {
    const ids = new Set();
    for (const c of store.list('invCounts')) for (const l of c.lines) if (l.productId) ids.add(l.productId);
    for (const m of store.list('invMovements')) ids.add(m.productId);
    for (const v of vendorProducts()) if (v.productId) ids.add(v.productId);
    return [...ids].map(product).filter((p) => p && p.status !== 'archived');
  }
  const parOf = (p) => Object.values(p.pars || {}).reduce((s, n) => s + (Number(n) || 0), 0);
  const vendorOf = (p) => { const vp = preferredVp(p.id); if (vp) return store.get('invVendors', vp.vendorId); const k = nameKey(p.supplier); return k ? store.list('invVendors', (v) => v.key === k)[0] || null : null; };

  /** Every tracked product now: last count, received and used since, expected on hand, daily use, days left, next delivery. */
  function status() {
    const t = today();
    const c = cfg();
    const recent = usageIn(addDaysStr(t, -c.usageDays), t).usage;
    const signals = store.list('eightySixItems', (i) => i.productId);
    const rows = [];
    const usageCache = new Map();
    const usageSince = (from) => { if (!usageCache.has(from)) usageCache.set(from, usageIn(from, t).usage); return usageCache.get(from); };
    for (const p of tracked()) {
      const info = infoOf(p);
      const counts = countsOf(p.id);
      const last = counts[counts.length - 1] || null;
      const from = last?.date || null;
      const received = receivedIn(p.id, from, t);
      const used = from ? usageSince(from).get(p.id) || 0 : 0;
      const expected = last ? last.qtyBase + received - used : null;
      const daily = (recent.get(p.id) || 0) / c.usageDays;
      const vendor = vendorOf(p);
      const delivery = vendor ? nextDelivery(t, vendor) : null;
      const daysLeft = expected != null && daily > 0 ? Math.floor(Math.max(0, expected) / daily) : null;
      const cpb = costPerBase(p.id);
      const signal = signals.find((s) => s.productId === p.id);
      rows.push({
        productId: p.id, name: p.name, category: p.category, size: p.size, base: info.base, perUnit: info.perUnit,
        lastCount: last ? { date: last.date, units: toUnits(last.qtyBase, info) } : null,
        receivedUnits: toUnits(received, info), usedUnits: toUnits(used, info), expectedUnits: expected == null ? null : toUnits(expected, info),
        parUnits: parOf(p), dailyUnits: Math.round((daily / info.perUnit) * 100) / 100, daysLeft,
        vendorId: vendor?.id || null, vendorName: vendor?.name || '', nextDelivery: delivery?.deliveryDate || null,
        runsOut: daysLeft != null && delivery ? daysLeft < delivery.days : false,
        unitCostCents: Math.round(cpb * info.perUnit), valueCents: expected != null ? Math.round(Math.max(0, expected) * cpb) : null,
        signal: signal ? { status: signal.status, at: signal.updatedAt || signal.reportedAt || null } : null,
      });
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Variance per product between its last two counts (and the period's totals), biggest dollar amount first. */
  function variances() {
    const c = cfg();
    const out = [];
    for (const p of tracked()) {
      const counts = countsOf(p.id);
      if (counts.length < 2) continue;
      const a = counts[counts.length - 2], b = counts[counts.length - 1];
      const info = infoOf(p);
      const used = usageIn(a.date, b.date).usage.get(p.id) || 0;
      const v = varianceOf({ start: a.qtyBase, received: receivedIn(p.id, a.date, b.date), usage: used, actual: b.qtyBase, costPerBase: costPerBase(p.id) });
      out.push({
        productId: p.id, name: p.name, category: p.category, from: a.date, to: b.date, base: info.base, perUnit: info.perUnit,
        startUnits: toUnits(v.start, info), receivedUnits: toUnits(v.received, info), usedUnits: toUnits(v.usage, info), expectedUnits: toUnits(v.expected, info),
        actualUnits: toUnits(v.actual, info), varianceUnits: toUnits(v.variance, info), varianceBase: v.variance, pct: v.pct, valueCents: v.valueCents,
        flag: varianceFlag(v, { pct: c.varianceFlagPct, cents: c.varianceFlagCents }),
      });
    }
    return out.sort((x, y) => Math.abs(y.valueCents || 0) - Math.abs(x.valueCents || 0));
  }

  /** Beverage sales: items mapped to a beverage recipe. */
  function bevSales(from, to) {
    const rs = recipes();
    let cents = 0;
    for (const s of salesIn(from, to)) { const m = mapOf(s.item); if (!m?.ignore && rs.get(m?.recipeId)?.kind === 'beverage') cents += s.salesCents || 0; }
    return cents;
  }
  /** Liquor cost % by week (theoretical: usage × cost ÷ beverage sales) and for the last count period (actual), vs the target. */
  function liquorCost(weeks = 6) {
    const c = cfg();
    const cats = new Set(c.liquorCategories);
    const t = today();
    const out = [];
    for (let i = weeks - 1; i >= 0; i--) {
      const start = addDaysStr(weekOf(t), -7 * i);
      const end = addDaysStr(start, 6);
      const u = usageIn(addDaysStr(start, -1), end).usage;
      const byCat = {};
      let cost = 0;
      for (const [pid, qty] of u) {
        const p = product(pid);
        if (!p || !cats.has(p.category)) continue;
        const cc = Math.round(qty * costPerBase(pid));
        cost += cc;
        byCat[p.category] = (byCat[p.category] || 0) + cc;
      }
      const sales = bevSales(addDaysStr(start, -1), end);
      const catNames = Object.fromEntries(productCategories(store).map((x) => [x.id, x]));
      out.push({ week: start, salesCents: sales, costCents: cost, pct: costPct(cost, sales), byCategory: Object.entries(byCat).map(([category, cents]) => ({ category, name: catNames[category]?.name || category, nameEs: catNames[category]?.nameEs || category, costCents: cents, pct: costPct(cents, sales) })) });
    }
    // Actual: (start + purchases − end) for liquor products between the last two full counts.
    const full = store.list('invCounts', (x) => x.full).map((x) => x.date).sort();
    const dates = [...new Set(full)];
    let actual = null;
    if (dates.length >= 2) {
      const [a, b] = dates.slice(-2);
      let cost = 0;
      for (const p of activeProducts().filter((x) => cats.has(x.category))) {
        const counts = countsOf(p.id);
        const ca = counts.find((x) => x.date === a), cb = counts.find((x) => x.date === b);
        if (!ca || !cb) continue;
        cost += Math.round((ca.qtyBase + receivedIn(p.id, a, b) - cb.qtyBase) * costPerBase(p.id));
      }
      const sales = bevSales(a, b);
      actual = { from: a, to: b, costCents: cost, salesCents: sales, pct: costPct(cost, sales) };
    }
    return { targetPct: c.liquorTargetPct, weeks: out, actual };
  }

  /** The suggested orders, per vendor. */
  function shopping() {
    const t = today();
    const st = status();
    const byVendor = new Map();
    // What's already on order (approved or sent, not received yet) counts as on hand at delivery.
    const onOrder = new Map();
    for (const o of store.list('invOrders', (x) => x.status === 'approved' || x.status === 'sent')) for (const l of o.lines) onOrder.set(l.productId, (onOrder.get(l.productId) || 0) + l.cases * (l.packQty || 1));
    for (const r of st) {
      const p = product(r.productId);
      const vendor = r.vendorId ? store.get('invVendors', r.vendorId) : null;
      const vp = preferredVp(r.productId);
      const delivery = vendor ? nextDelivery(t, vendor) : { days: 2, deliveryDate: addDaysStr(t, 2) };
      const perWeek = vendor?.deliveryDays?.length || 1;
      const cycle = Math.ceil(7 / perWeek);
      const ordered = onOrder.get(r.productId) || 0;
      const s = suggestOrder({ onHandUnits: (r.expectedUnits ?? 0) + ordered, parUnits: r.parUnits, dailyUnits: r.dailyUnits, daysToDelivery: delivery.days, cycleDays: cycle,
        packQty: vp?.packQty || 1, casePriceCents: vp?.casePriceCents || 0, unitPriceCents: vp?.unitPriceCents ?? null });
      if (!s.cases) continue;
      const key = vendor?.id || '';
      const g = byVendor.get(key) || { vendorId: vendor?.id || null, vendorName: vendor?.name || '', minimumCents: vendor?.minimumCents || 0, deliveryDate: vendor ? delivery.deliveryDate : null, orderDate: vendor ? delivery.orderDate : null, lines: [], totalCents: 0 };
      g.lines.push({ productId: r.productId, name: p.name, size: p.size, pack: vp?.pack || '', onOrderUnits: ordered, vendorProductId: vp?.id || null, sku: vp?.sku || '', packQty: vp?.packQty || 1,
        casePriceCents: vp?.casePriceCents || 0, onHandUnits: r.expectedUnits, counted: !!r.lastCount, parUnits: r.parUnits, dailyUnits: r.dailyUnits,
        needUnits: s.needUnits, cases: s.cases, units: s.units, costCents: s.costCents });
      g.totalCents += s.costCents;
      byVendor.set(key, g);
    }
    const vendors = [...byVendor.values()].map((g) => ({ ...g, belowMinimum: g.minimumCents > 0 && g.totalCents < g.minimumCents }))
      .sort((a, b) => (a.vendorName ? 0 : 1) - (b.vendorName ? 0 : 1) || a.vendorName.localeCompare(b.vendorName));
    return { date: t, vendors, totalCents: vendors.reduce((s, v) => s + v.totalCents, 0) };
  }

  function priceChanges({ days: d = 30, all = false } = {}) {
    const from = addDaysStr(today(), -Math.max(1, Math.min(366, Number(d) || 30)));
    return store.list('invPrices', (x) => x.date > from && x.prevUnitPriceCents != null && (all || x.alert))
      .sort((a, b) => `${b.date}${b.at}`.localeCompare(`${a.date}${a.at}`))
      .map((x) => ({ ...x, productName: product(x.productId)?.name || '', vendorName: store.get('invVendors', x.vendorId)?.name || '' }));
  }

  /** Rule-based concerns (the AI summary's fallback and its input): plain sentences in both languages. */
  function concerns() {
    const out = [];
    for (const v of variances().filter((x) => x.flag === 'short').slice(0, 5)) out.push({ kind: 'variance', productId: v.productId, en: `${v.name}: ${Math.abs(v.varianceUnits)} short (${v.pct != null ? `${v.pct}% of usage, ` : ''}${money(Math.abs(v.valueCents))}) between ${v.from} and ${v.to}`, es: `${v.name}: faltan ${Math.abs(v.varianceUnits)} (${v.pct != null ? `${v.pct}% del uso, ` : ''}${money(Math.abs(v.valueCents))}) entre ${v.from} y ${v.to}` });
    for (const r of status().filter((x) => x.runsOut).slice(0, 5)) out.push({ kind: 'runout', productId: r.productId, en: `${r.name} may run out in ${r.daysLeft} day(s), before the next delivery (${r.nextDelivery})`, es: `${r.name} podría acabarse en ${r.daysLeft} día(s), antes de la próxima entrega (${r.nextDelivery})` });
    for (const p of priceChanges({ days: 30 }).slice(0, 5)) out.push({ kind: 'price', productId: p.productId, en: `${p.productName} ${p.changePct > 0 ? 'up' : 'down'} ${Math.abs(p.changePct)}% at ${p.vendorName}`, es: `${p.productName} ${p.changePct > 0 ? 'subió' : 'bajó'} ${Math.abs(p.changePct)}% con ${p.vendorName}` });
    const lc = liquorCost(2);
    const last = lc.weeks[lc.weeks.length - 1];
    if (last?.pct != null && last.pct > lc.targetPct) out.push({ kind: 'cost', en: `Liquor cost ${last.pct}% this week, over the ${lc.targetPct}% target`, es: `Costo de licor ${last.pct}% esta semana, arriba de la meta de ${lc.targetPct}%` });
    return out;
  }

  // ---------------- prices
  function recordPrice(vp, { casePriceCents, unitPriceCents, date, source, invoiceId = null }) {
    const prev = store.list('invPrices', (x) => x.vendorProductId === vp.id).sort((a, b) => `${b.date}${b.at}`.localeCompare(`${a.date}${a.at}`))[0];
    const prevUnit = prev?.unitPriceCents ?? null;
    if (prev && prev.unitPriceCents === unitPriceCents && prev.casePriceCents === casePriceCents) return null; // same price: no history row
    const changePct = prevUnit > 0 && unitPriceCents != null ? Math.round(((unitPriceCents - prevUnit) / prevUnit) * 1000) / 10 : null;
    const alert = changePct != null && Math.abs(changePct) >= cfg().priceAlertPct;
    const row = store.insert('invPrices', { id: uid('ipr'), vendorProductId: vp.id, vendorId: vp.vendorId, productId: vp.productId || null, date: date || today(), at: iso(),
      casePriceCents, unitPriceCents, unitMl: vp.unitMl || null, prevUnitPriceCents: prevUnit, changePct, alert, source, invoiceId });
    if (alert) {
      const who = store.list('users', (u) => u.active !== false && canManageInventory(u, settings())).map((u) => u.id);
      const name = product(vp.productId)?.name || vp.description;
      notify(who, TEXT.priceUp(name, store.get('invVendors', vp.vendorId)?.name || '', changePct, money(prevUnit), money(unitPriceCents)), '#/inventory/prices');
    }
    return row;
  }
  function cleanVp(a, cur) {
    const vendorId = typeof a.vendorId === 'string' && store.get('invVendors', a.vendorId) ? a.vendorId : cur?.vendorId;
    if (!vendorId) fail(400, 'Pick a vendor');
    const productId = a.productId === null ? null : typeof a.productId === 'string' && product(a.productId) ? a.productId : cur?.productId || null;
    const pack = text(a.pack ?? cur?.pack, 40);
    const parsed = cleanInvoice({ lines: [{ description: a.description || cur?.description || product(productId)?.name || 'item', pack, packQty: a.packQty ?? cur?.packQty, unitMl: a.unitMl ?? cur?.unitMl }] }).lines[0];
    const casePriceCents = a.casePriceCents != null ? Math.round(Number(a.casePriceCents)) : a.casePrice != null ? toCents(a.casePrice) : cur?.casePriceCents ?? null;
    const packQty = parsed.packQty || 1;
    return { vendorId, productId, sku: text(a.sku ?? cur?.sku, 40), description: text(a.description ?? cur?.description ?? product(productId)?.name, 120), pack, packQty,
      unitMl: parsed.unitMl || (productId ? infoOf(product(productId)).unitMl : null), casePriceCents, unitPriceCents: casePriceCents == null ? null : Math.round(casePriceCents / packQty) };
  }

  // ---------------- invoices
  function matchVendor(name) {
    const k = nameKey(name);
    if (!k) return null;
    return store.list('invVendors').find((v) => v.key === k) || store.list('invVendors').map((v) => ({ v, s: nameScore(name, v.name) })).filter((x) => x.s >= 80).sort((a, b) => b.s - a.s)[0]?.v || null;
  }
  /** Each line matched to a vendor product or a library product (SKU, UPC, then the name), with candidates when unsure. */
  function matchLines(inv, vendorId) {
    const vps = vendorProducts().filter((v) => v.vendorId === vendorId);
    const prods = activeProducts();
    return inv.lines.map((l) => {
      let vp = l.vendorProductId ? store.get('invVendorProducts', l.vendorProductId) : null;
      let p = l.productId ? product(l.productId) : null;
      let by = vp || p ? 'picked' : null;
      if (!vp && !p && l.sku) { vp = vps.find((v) => v.sku && invoiceKey(v.sku) === invoiceKey(l.sku)) || null; if (vp) by = 'sku'; }
      if (!vp && !p && l.upc && gtinOf(l.upc)) { p = productByUpc(store, gtinOf(l.upc)); if (p) by = 'upc'; }
      if (!vp && !p) { const hit = vps.map((v) => ({ v, s: nameScore(l.description, v.description) })).sort((a, b) => b.s - a.s)[0]; if (hit?.s >= 85) { vp = hit.v; by = 'name'; } }
      const cands = [];
      if (!vp && !p) {
        const scored = prods.map((x) => ({ x, s: Math.max(nameScore(l.description, x.name), ...(x.aliases || []).map((al) => nameScore(l.description, al))) })).filter((y) => y.s >= 50).sort((a, b) => b.s - a.s);
        if (scored[0]?.s >= 85 && !(scored[1]?.s >= scored[0].s)) { p = scored[0].x; by = 'name'; }
        else for (const y of scored.slice(0, 4)) cands.push({ productId: y.x.id, name: y.x.name, score: y.s });
      }
      if (vp && !p) p = product(vp.productId);
      return { ...l, vendorProductId: vp?.id || null, productId: p?.id || null, productName: p?.name || '', match: by, candidates: cands, unknown: !p && !l.create && !l.skip };
    });
  }
  /** An invoice draft with its matches and checks (nothing saved). */
  function preview(raw, { id = null } = {}) {
    const inv = cleanInvoice(raw);
    const vendor = (typeof raw.vendorId === 'string' && store.get('invVendors', raw.vendorId)) || matchVendor(inv.vendorName);
    const lines = matchLines(inv, vendor?.id || null);
    const math = checkInvoiceMath({ ...inv, lines });
    const k = invoiceKey(inv.number);
    const dup = k ? store.list('invInvoices', (x) => x.id !== id && x.status === 'received' && invoiceKey(x.number) === k && ((vendor && x.vendorId === vendor.id) || nameKey(x.vendorName) === nameKey(inv.vendorName)))[0] : null;
    const order = vendor ? store.list('invOrders', (o) => o.vendorId === vendor.id && ['approved', 'sent'].includes(o.status)).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] : null;
    return {
      ...inv, vendorId: vendor?.id || null, vendorName: vendor?.name || inv.vendorName, newVendor: !vendor && !!inv.vendorName, lines,
      checks: { ...math, duplicateOf: dup ? { id: dup.id, number: dup.number, date: dup.date, receivedAt: dup.receivedAt } : null, unknown: lines.filter((l) => l.unknown).length, orderId: order?.id || null },
    };
  }
  function invoiceView(x) {
    const p = x.status === 'draft' ? preview(x, { id: x.id }) : { ...x, checks: x.checks || null };
    return { ...p, id: x.id, status: x.status, fileId: x.fileId || null, fileType: x.fileType || null, source: x.source, createdAt: x.createdAt, receivedAt: x.receivedAt || null, orderId: x.orderId || p.checks?.orderId || null };
  }

  /** Receive a checked invoice: vendor and vendor products made or updated, prices into history, stock received, an order matched. */
  function receive(a, x, edits) {
    const raw = edits ? { ...x, ...edits } : x;
    const p = preview(raw, { id: x.id });
    if (!p.vendorName) fail(400, 'Who is the vendor? Add the vendor’s name');
    if (p.checks.duplicateOf && a.allowDuplicate !== true) fail(409, `Invoice ${p.number} from ${p.vendorName} was already received on ${String(p.checks.duplicateOf.receivedAt || p.checks.duplicateOf.date).slice(0, 10)}`);
    const live = p.lines.filter((l) => !l.skip);
    if (!live.length) fail(400, 'Nothing to receive');
    if (live.some((l) => l.unknown)) fail(400, 'Match every line to a product, add it as a new product, or skip it');
    const at = iso();
    const date = DAY.test(p.date) ? p.date : today();
    let vendor = p.vendorId ? store.get('invVendors', p.vendorId) : null;
    if (!vendor) vendor = store.insert('invVendors', { id: uid('ivn'), name: p.vendorName, key: nameKey(p.vendorName), rep: '', phone: '', email: '', accountNumber: '', orderDays: [], deliveryDays: [], leadDays: 1, minimumCents: 0, notes: '', active: true, createdAt: at, updatedAt: at });
    const lines = [];
    let alerts = 0;
    for (const l of live) {
      let prod = l.productId ? product(l.productId) : null;
      if (!prod && l.create) {
        const name = text(l.newName || l.description, 80);
        const guess = guessCategory(name);
        const category = productCategories(store).some((c) => c.id === guess) ? guess : 'other';
        prod = store.insert('products', newProduct({ name, category, unit: l.unitMl ? 'bottle' : 'each', size: l.unitMl ? `${l.unitMl} ml` : '', supplier: vendor.name }, { by: a.id, at, review: 'new', source: 'import' }));
      }
      let vp = l.vendorProductId ? store.get('invVendorProducts', l.vendorProductId) : vendorProducts().find((v) => v.vendorId === vendor.id && v.productId === prod.id && (!l.sku || !v.sku || invoiceKey(v.sku) === invoiceKey(l.sku)));
      const casePriceCents = l.unitCostCents == null ? null : l.uom === 'case' ? l.unitCostCents : l.unitCostCents * (l.packQty || 1);
      const fields = { vendorId: vendor.id, productId: prod.id, sku: l.sku || vp?.sku || '', description: l.description, pack: l.pack || vp?.pack || '', packQty: l.packQty || vp?.packQty || 1, unitMl: l.unitMl || vp?.unitMl || null,
        casePriceCents, unitPriceCents: l.unitCostCents == null ? null : l.uom === 'case' ? Math.round(l.unitCostCents / Math.max(1, l.packQty || 1)) : l.unitCostCents, updatedAt: at };
      if (vp && vp.vendorId === vendor.id) vp = store.update('invVendorProducts', vp.id, fields); else vp = store.insert('invVendorProducts', { id: uid('ivp'), ...fields });
      if (fields.unitPriceCents != null && recordPrice(vp, { casePriceCents, unitPriceCents: fields.unitPriceCents, date, source: 'invoice', invoiceId: x.id })?.alert) alerts++;
      const b = lineBase(l, infoOf(prod));
      store.insert('invMovements', { id: uid('imv'), productId: prod.id, date, kind: 'received', qtyBase: b.qtyBase, costPerBase: b.costPerBase, invoiceId: x.id, lineId: l.id, at });
      lines.push({ ...l, productId: prod.id, productName: prod.name, vendorProductId: vp.id, unknown: false, qtyBase: b.qtyBase, unitsIn: b.unitsIn });
    }
    const order = p.checks.orderId ? store.get('invOrders', p.checks.orderId) : null;
    if (order) store.update('invOrders', order.id, { status: 'received', receivedAt: at, invoiceId: x.id });
    ensureConfig();
    const done = store.update('invInvoices', x.id, { ...pick(p), vendorId: vendor.id, vendorName: vendor.name, date, lines, status: 'received', checks: p.checks, receivedBy: a.id, receivedAt: at, orderId: order?.id || null });
    return { ...invoiceView(done), received: lines.length, priceAlerts: alerts, newProducts: live.filter((l) => l.create).length };
  }
  const pick = (p) => ({ number: p.number, subtotalCents: p.subtotalCents, taxCents: p.taxCents, otherCents: p.otherCents, totalCents: p.totalCents });

  // ---------------- counts
  /** Count lines matched to the library: [{ productId, name, units, qtyBase, valueCents, candidates }]. */
  function matchCountLines(rows) {
    const prods = activeProducts();
    return rows.slice(0, 1000).map((r) => {
      let p = r.productId ? product(r.productId) : null;
      const units = toNum(r.units);
      const cands = [];
      if (!p && r.name) {
        p = sureMatch(store, r.name);
        if (!p) {
          const scored = prods.map((x) => ({ x, s: Math.max(nameScore(r.name, x.name), ...(x.aliases || []).map((al) => nameScore(r.name, al))) })).filter((y) => y.s >= 50).sort((a, b) => b.s - a.s);
          if (scored[0]?.s >= 85 && !(scored[1]?.s >= scored[0].s)) p = scored[0].x;
          else for (const y of scored.slice(0, 4)) cands.push({ productId: y.x.id, name: y.x.name, score: y.s });
        }
      }
      const info = p ? infoOf(p) : null;
      return { name: text(r.name || p?.name, 100), productId: p?.id || null, productName: p?.name || '', units, qtyBase: p && units != null ? fromUnits(units, info) : null,
        valueCents: r.valueCents != null ? Math.round(Number(r.valueCents)) : null, candidates: cands, create: r.create === true, location: text(r.location, 60) };
    });
  }

  const methods = {
    'inventory.config.get': (a) => {
      need(a);
      return { config: cfg(), canManage: true, categories: productCategories(store), vendors: store.list('invVendors').map((v) => ({ id: v.id, name: v.name })), inUse: inventoryInUse(store),
        recipes: store.list('recipes').map((r) => ({ id: r.id, name: r.name, kind: r.kind })).sort((x, y) => x.name.localeCompare(y.name)) };
    },
    'inventory.config.save': (a, b = {}) => {
      need(a);
      const patch = {};
      if (b.priceAlertPct != null) { const n = Number(b.priceAlertPct); if (!(n >= 0 && n <= 100)) fail(400, 'The price alert is a percent from 0 to 100'); patch.priceAlertPct = n; }
      if (b.liquorTargetPct != null) { const n = Number(b.liquorTargetPct); if (!(n > 0 && n <= 100)) fail(400, 'The liquor cost target is a percent from 1 to 100'); patch.liquorTargetPct = n; }
      if (Array.isArray(b.liquorCategories)) patch.liquorCategories = b.liquorCategories.filter((c) => typeof c === 'string').slice(0, 20);
      if (Array.isArray(b.modifierRules)) patch.modifierRules = b.modifierRules.map((r) => ({ match: text(r?.match, 30).toLowerCase(), multiplier: Number(r?.multiplier) })).filter((r) => r.match && r.multiplier > 0 && r.multiplier <= 10).slice(0, 20);
      ensureConfig();
      store.update('invConfig', 'main', { ...patch, updatedAt: iso() });
      return { config: cfg() };
    },

    // vendors
    'inventory.vendors.list': (a) => {
      need(a);
      const vps = vendorProducts();
      return { vendors: store.list('invVendors').sort((x, y) => x.name.localeCompare(y.name)).map((v) => ({ ...v, products: vps.filter((p) => p.vendorId === v.id).length })) };
    },
    'inventory.vendors.save': (a, b = {}) => {
      need(a);
      const cur = b.id ? store.get('invVendors', b.id) : null;
      if (b.id && !cur) fail(404, 'Vendor not found');
      const name = text(b.name ?? cur?.name, 80);
      if (!name) fail(400, 'Give the vendor a name');
      const dupe = store.list('invVendors', (v) => v.key === nameKey(name) && v.id !== cur?.id)[0];
      if (dupe) fail(409, `There’s already a vendor called ${dupe.name}`);
      const minimumCents = b.minimumCents != null ? Math.max(0, Math.round(Number(b.minimumCents) || 0)) : b.minimum != null ? Math.max(0, toCents(b.minimum) || 0) : cur?.minimumCents || 0;
      const doc = { name, key: nameKey(name), rep: text(b.rep ?? cur?.rep, 80), phone: text(b.phone ?? cur?.phone, 40), email: text(b.email ?? cur?.email, 120), accountNumber: text(b.accountNumber ?? cur?.accountNumber, 40),
        orderDays: b.orderDays ? days(b.orderDays) : cur?.orderDays || [], deliveryDays: b.deliveryDays ? days(b.deliveryDays) : cur?.deliveryDays || [],
        leadDays: Math.max(0, Math.min(30, Math.round(Number(b.leadDays ?? cur?.leadDays ?? 1) || 0))), minimumCents, notes: text(b.notes ?? cur?.notes, 300), active: b.active === false ? false : cur?.active !== false || b.active === true, updatedAt: iso() };
      ensureConfig();
      return cur ? store.update('invVendors', cur.id, doc) : store.insert('invVendors', { id: uid('ivn'), ...doc, createdAt: iso() });
    },
    'inventory.vendorProducts.list': (a, b = {}) => {
      need(a);
      return { items: vendorProducts().filter((v) => !b.vendorId || v.vendorId === b.vendorId).map((v) => ({ ...v, productName: product(v.productId)?.name || '', vendorName: store.get('invVendors', v.vendorId)?.name || '' }))
        .sort((x, y) => (x.productName || x.description).localeCompare(y.productName || y.description)) };
    },
    'inventory.vendorProducts.save': (a, b = {}) => {
      need(a);
      const cur = b.id ? store.get('invVendorProducts', b.id) : null;
      if (b.id && !cur) fail(404, 'Not found');
      const fields = { ...cleanVp(b, cur), updatedAt: iso() };
      const vp = cur ? store.update('invVendorProducts', cur.id, fields) : store.insert('invVendorProducts', { id: uid('ivp'), ...fields });
      const price = fields.unitPriceCents != null ? recordPrice(vp, { casePriceCents: fields.casePriceCents, unitPriceCents: fields.unitPriceCents, date: DAY.test(b.date || '') ? b.date : today(), source: 'manual' }) : null;
      ensureConfig();
      return { ...vp, priceAlert: !!price?.alert, changePct: price?.changePct ?? null };
    },
    'inventory.prices.list': (a, b = {}) => { need(a); return { threshold: cfg().priceAlertPct, changes: priceChanges(b) }; },
    'inventory.prices.history.get': (a, b = {}) => {
      need(a);
      return { prices: store.list('invPrices', (x) => (!b.productId || x.productId === b.productId) && (!b.vendorProductId || x.vendorProductId === b.vendorProductId)).sort((x, y) => `${x.date}${x.at}`.localeCompare(`${y.date}${y.at}`)) };
    },
    'inventory.units.save': (a, b = {}) => {
      need(a);
      const p = product(b.productId);
      if (!p) fail(404, 'Product not found');
      const doc = { id: p.id, unitMl: Number(b.unitMl) > 0 ? Number(b.unitMl) : null, base: b.base === 'each' ? 'each' : b.unitMl ? 'ml' : null, packQty: Math.max(1, Math.round(Number(b.packQty) || 1)) };
      if (store.get('invUnits', p.id)) store.update('invUnits', p.id, doc); else store.insert('invUnits', doc);
      return { productId: p.id, ...infoOf(p) };
    },
    'inventory.pars.save': (a, b = {}) => {
      need(a);
      const p = product(b.productId);
      if (!p) fail(404, 'Product not found');
      const pars = {};
      for (const [k, v] of Object.entries(b.pars || {})) { const n = Number(v); if (n >= 0 && n <= 9999) pars[text(k, 60)] = Math.round(n * 10) / 10; }
      store.update('products', p.id, { pars, updatedAt: iso(), updatedBy: a.id });
      return { productId: p.id, pars };
    },

    // invoices
    'inventory.invoices.list': (a, b = {}) => {
      need(a);
      return { invoices: store.list('invInvoices', (x) => x.status !== 'discarded' && (!b.status || x.status === b.status)).sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt))).slice(0, 200)
        .map((x) => ({ id: x.id, status: x.status, vendorName: x.vendorName, number: x.number, date: x.date, totalCents: x.totalCents, lines: x.lines.length, fileId: x.fileId || null, receivedAt: x.receivedAt || null, createdAt: x.createdAt })) };
    },
    'inventory.invoice.get': (a, b = {}) => { need(a); const x = store.get('invInvoices', b.id); if (!x) fail(404, 'Invoice not found'); return invoiceView(x); },
    'inventory.invoices.preview.get': (a, b = {}) => { need(a); return preview(b.invoice || {}); },
    'inventory.invoices.saveDraft': (a, b = {}) => {
      need(a);
      const inv = cleanInvoice(b.invoice || {});
      if (!inv.lines.length && !inv.number) fail(400, 'Nothing was read from that invoice');
      const fileId = typeof b.fileId === 'string' && store.get('inventoryFiles', b.fileId) ? b.fileId : null;
      ensureConfig();
      const x = store.insert('invInvoices', { id: uid('inv'), status: 'draft', ...inv, vendorId: typeof b.invoice?.vendorId === 'string' ? b.invoice.vendorId : null, fileId,
        fileType: fileId ? store.get('inventoryFiles', fileId)?.mediaType || null : null, source: ['ai', 'csv', 'manual', 'tool', 'assistant'].includes(b.source) ? b.source : 'manual', createdBy: a.id, createdAt: iso() });
      return invoiceView(x);
    },
    'inventory.invoices.update': (a, b = {}) => {
      need(a);
      const x = store.get('invInvoices', b.id);
      if (!x || x.status !== 'draft') fail(404, 'Draft invoice not found');
      const inv = cleanInvoice({ ...x, ...(b.invoice || {}) });
      return invoiceView(store.update('invInvoices', x.id, { ...inv, vendorId: typeof b.invoice?.vendorId === 'string' ? b.invoice.vendorId : x.vendorId }));
    },
    'inventory.invoices.confirm': (a, b = {}) => {
      need(a);
      const x = store.get('invInvoices', b.id);
      if (!x) fail(404, 'Invoice not found');
      if (x.status !== 'draft') fail(409, 'This invoice was already received');
      return receive({ ...a, allowDuplicate: b.allowDuplicate === true }, x, b.invoice || null);
    },
    'inventory.invoices.discard': (a, b = {}) => {
      need(a);
      const x = store.get('invInvoices', b.id);
      if (!x || x.status !== 'draft') fail(404, 'Draft invoice not found');
      store.update('invInvoices', x.id, { status: 'discarded', discardedAt: iso() });
      return { ok: true };
    },

    // counts
    'inventory.counts.list': (a) => {
      need(a);
      return { counts: store.list('invCounts').sort((x, y) => `${y.date}${y.at}`.localeCompare(`${x.date}${x.at}`)).slice(0, 100).map((c) => ({ id: c.id, date: c.date, source: c.source, label: c.label, location: c.location, full: c.full, lines: c.lines.length, unmatched: c.unmatched?.length || 0, at: c.at })) };
    },
    'inventory.count.get': (a, b = {}) => { need(a); const c = store.get('invCounts', b.id); if (!c) fail(404, 'Count not found'); return c; },
    'inventory.counts.preview.get': (a, b = {}) => {
      need(a);
      const lines = matchCountLines(Array.isArray(b.rows) ? b.rows : []);
      return { lines, matched: lines.filter((l) => l.productId).length, unmatched: lines.filter((l) => !l.productId).length };
    },
    /** A count snapshot: from a third-party report (full: true), a quick count of a shelf, or a tool. */
    'inventory.counts.save': (a, b = {}) => {
      need(a);
      const date = DAY.test(b.date || '') ? b.date : today();
      if (date > today()) fail(400, 'A count can’t be in the future');
      const at = iso();
      const rows = matchCountLines(Array.isArray(b.rows) ? b.rows : []);
      const lines = [];
      const unmatched = [];
      for (const r of rows) {
        if (r.units == null) continue;
        let pid = r.productId;
        if (!pid && r.create && r.name) pid = store.insert('products', newProduct({ name: r.name, category: guessCategory(r.name) }, { by: a.id, at, review: 'new', source: 'import' })).id;
        if (!pid) { unmatched.push(r.name); continue; }
        const p = product(pid);
        const units = Math.max(0, r.units);
        const line = lines.find((l) => l.productId === pid);
        if (line) { line.units = round1(line.units + units); line.qtyBase = fromUnits(line.units, infoOf(p)); continue; }
        lines.push({ productId: pid, name: p.name, units: round1(units), qtyBase: fromUnits(units, infoOf(p)), ...(r.valueCents != null ? { valueCents: r.valueCents } : {}) });
      }
      if (!lines.length) fail(400, 'No counted products to save');
      ensureConfig();
      const doc = store.insert('invCounts', { id: uid('icn'), date, source: ['report', 'app', 'tool', 'assistant'].includes(b.source) ? b.source : 'app', label: text(b.label, 80), location: text(b.location, 60),
        full: b.full === true, lines, unmatched, by: a.id, at });
      return { ...doc, saved: lines.length };
    },

    // sales and mapping
    'inventory.sales.list': (a, b = {}) => {
      need(a);
      const to = DAY.test(b.to || '') ? b.to : today();
      const from = DAY.test(b.from || '') ? b.from : addDaysStr(to, -7);
      const by = new Map();
      for (const s of salesIn(addDaysStr(from, -1), to)) { const k = s.key || nameKey(s.item); const c = by.get(k) || { item: s.item, qty: 0, salesCents: 0 }; c.qty += s.qty; c.salesCents += s.salesCents || 0; by.set(k, c); }
      return { from, to, items: [...by.values()].map((x) => ({ ...x, map: mapOf(x.item) })).sort((x, y) => y.qty - x.qty), toastDays: new Set(store.list('invSales', (s) => s.source === 'toast').map((s) => s.date)).size };
    },
    'inventory.sales.preview.get': (a, b = {}) => {
      need(a);
      const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, 3000);
      return { items: rows.map((r) => ({ item: text(r.item, 100), qty: Number(r.qty) || 0, salesCents: Math.round(Number(r.salesCents) || 0), date: DAY.test(r.date || '') ? r.date : DAY.test(b.date || '') ? b.date : null, map: mapOf(r.item) })) };
    },
    /** An imported Toast Product Mix / Item Selection Details export: one doc per item and date (an import of the same day replaces the last one). */
    'inventory.sales.import': (a, b = {}) => {
      need(a);
      const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, 3000);
      const fallback = DAY.test(b.date || '') ? b.date : null;
      const clean = rows.map((r) => ({ item: text(r.item, 100), qty: Number(r.qty) || 0, salesCents: Math.round(Number(r.salesCents) || 0), date: DAY.test(r.date || '') ? r.date : fallback, modifiers: r.modifiers && typeof r.modifiers === 'object' ? r.modifiers : {} }))
        .filter((r) => r.item && r.qty && r.date);
      if (!clean.length) fail(400, 'No item sales to import (each row needs an item, a quantity and a date)');
      if (clean.some((r) => r.date > today())) fail(400, 'Sales can’t be in the future');
      const datesIn = new Set(clean.map((r) => r.date));
      for (const d of store.list('invSales', (x) => x.source === 'import' && datesIn.has(x.date))) store.remove('invSales', d.id);
      const by = new Map();
      for (const r of clean) { const k = `${r.date}|${nameKey(r.item)}`; const c = by.get(k) || { ...r, qty: 0, salesCents: 0, modifiers: {} }; c.qty += r.qty; c.salesCents += r.salesCents; for (const [m, n] of Object.entries(r.modifiers)) c.modifiers[m] = (c.modifiers[m] || 0) + (Number(n) || 0); by.set(k, c); }
      for (const [k, v] of by) store.insert('invSales', { id: `import|${k}`, date: v.date, item: v.item, key: nameKey(v.item), qty: v.qty, salesCents: v.salesCents, modifiers: v.modifiers, source: 'import' });
      ensureConfig();
      const items = [...new Set(clean.map((r) => nameKey(r.item)))];
      return { imported: by.size, days: datesIn.size, unmapped: items.filter((k) => !mapOf(clean.find((r) => nameKey(r.item) === k).item)).length };
    },
    'inventory.mapping.get': (a) => {
      need(a);
      const seen = new Map();
      for (const s of store.list('invSales')) { const k = s.key || nameKey(s.item); const c = seen.get(k) || { item: s.item, qty: 0 }; c.qty += s.qty; seen.set(k, c); }
      for (const m of store.list('invItemMap')) if (!seen.has(m.id)) seen.set(m.id, { item: m.item, qty: 0 });
      const rs = recipes();
      const items = [...seen.entries()].map(([k, v]) => {
        const saved = store.get('invItemMap', k);
        const auto = saved ? null : autoRecipe(v.item);
        const m = saved || (auto ? { recipeId: auto.recipeId, multiplier: 1 } : null);
        return { item: v.item, key: k, qty: Math.round(v.qty * 100) / 100, recipeId: m?.recipeId || null, recipeName: rs.get(m?.recipeId)?.name || '', ignore: !!saved?.ignore, multiplier: m?.multiplier || 1, status: saved ? (saved.ignore ? 'ignored' : 'saved') : auto ? 'auto' : 'unmapped' };
      }).sort((x, y) => ({ unmapped: 0, auto: 1, saved: 2, ignored: 3 }[x.status] - { unmapped: 0, auto: 1, saved: 2, ignored: 3 }[y.status]) || y.qty - x.qty);
      return { items, recipes: [...rs.values()].map((r) => ({ id: r.id, name: r.name, kind: r.kind })).sort((x, y) => x.name.localeCompare(y.name)), modifierRules: cfg().modifierRules };
    },
    'inventory.mapping.save': (a, b = {}) => {
      need(a);
      let saved = 0;
      for (const it of (Array.isArray(b.items) ? b.items : []).slice(0, 500)) {
        const item = text(it?.item, 100);
        if (!item) continue;
        const k = nameKey(item);
        if (it.clear === true) { if (store.get('invItemMap', k)) store.remove('invItemMap', k); continue; }
        const recipeId = typeof it.recipeId === 'string' && store.get('recipes', it.recipeId) ? it.recipeId : null;
        if (!recipeId && it.ignore !== true) fail(400, `Pick a recipe for ${item}, or ignore it`);
        const doc = { id: k, item, recipeId, ignore: it.ignore === true, multiplier: Number(it.multiplier) > 0 && Number(it.multiplier) <= 10 ? Number(it.multiplier) : 1, updatedAt: iso(), by: a.id };
        if (store.get('invItemMap', k)) store.update('invItemMap', k, doc); else store.insert('invItemMap', doc);
        saved++;
      }
      ensureConfig();
      return { saved };
    },

    // the picture
    'inventory.status.get': (a) => { need(a); return { date: today(), products: status() }; },
    'inventory.variances.get': (a) => { need(a); return { variances: variances() }; },
    'inventory.cost.get': (a, b = {}) => { need(a); return liquorCost(Math.max(1, Math.min(26, Number(b.weeks) || 6))); },
    'inventory.shopping.get': (a) => { need(a); return shopping(); },
    'inventory.dashboard.get': (a) => {
      need(a);
      const st = status();
      const vs = variances();
      return {
        date: today(), config: cfg(),
        variances: vs.slice(0, 20), flagged: vs.filter((v) => v.flag).length,
        runningOut: st.filter((r) => r.runsOut).slice(0, 20),
        signals: st.filter((r) => r.signal).map((r) => ({ productId: r.productId, name: r.name, status: r.signal.status })),
        cost: liquorCost(6), prices: priceChanges({ days: 30 }).slice(0, 10),
        counts: store.list('invCounts').length, invoices: store.list('invInvoices', (x) => x.status === 'received').length, drafts: store.list('invInvoices', (x) => x.status === 'draft').length,
        unmapped: usageIn(addDaysStr(today(), -28), today()).unmapped.slice(0, 10),
        valueCents: st.reduce((s, r) => s + (r.valueCents || 0), 0),
        summary: store.list('invSummaries').sort((x, y) => String(y.at).localeCompare(String(x.at)))[0] || null,
        concerns: concerns(),
      };
    },
    'inventory.concerns.get': (a) => { need(a); return { concerns: concerns() }; },

    // orders
    'inventory.orders.list': (a) => {
      need(a);
      return { orders: store.list('invOrders').sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt))).slice(0, 100).map((o) => ({ ...o, vendorName: store.get('invVendors', o.vendorId)?.name || '' })) };
    },
    /** Approve a vendor's order (the manager's edited quantities): saved, never sent by itself. */
    'inventory.orders.approve': (a, b = {}) => {
      need(a);
      const vendor = store.get('invVendors', b.vendorId);
      if (!vendor) fail(400, 'Pick a vendor');
      const lines = [];
      for (const l of (Array.isArray(b.lines) ? b.lines : []).slice(0, 300)) {
        const p = product(l?.productId);
        const cases = Math.max(0, Math.round(Number(l?.cases) || 0));
        if (!p || !cases) continue;
        const vp = (l.vendorProductId && store.get('invVendorProducts', l.vendorProductId)) || preferredVp(p.id);
        const casePriceCents = l.casePriceCents != null ? Math.round(Number(l.casePriceCents)) : vp?.casePriceCents || 0;
        lines.push({ productId: p.id, name: p.name, vendorProductId: vp?.id || null, sku: vp?.sku || '', packQty: vp?.packQty || 1, cases, casePriceCents, totalCents: cases * casePriceCents });
      }
      if (!lines.length) fail(400, 'Add at least one product to order');
      ensureConfig();
      const delivery = nextDelivery(today(), vendor);
      return store.insert('invOrders', { id: uid('ior'), vendorId: vendor.id, status: 'approved', lines, totalCents: lines.reduce((s, l) => s + l.totalCents, 0), deliveryDate: delivery.deliveryDate,
        notes: text(b.notes, 300), createdBy: a.id, createdAt: iso() });
    },
    'inventory.orders.setStatus': (a, b = {}) => {
      need(a);
      const o = store.get('invOrders', b.id);
      if (!o) fail(404, 'Order not found');
      if (!['sent', 'received', 'canceled'].includes(b.status)) fail(400, 'Pick sent, received or canceled');
      return store.update('invOrders', o.id, { status: b.status, ...(b.status === 'sent' ? { sentAt: iso() } : b.status === 'received' ? { receivedAt: iso() } : { canceledAt: iso() }) });
    },

    // the weekly summary card (server/inventory-routes.js writes the AI's; rules when AI isn't available)
    'inventory.summaries.list': (a) => { need(a); return { summaries: store.list('invSummaries').sort((x, y) => String(y.at).localeCompare(String(x.at))).slice(0, 12) }; },
    'inventory.summary.save': (a, b = {}) => {
      need(a);
      const week = weekOf(today());
      const clean = (list) => (Array.isArray(list) ? list : []).map((x) => text(typeof x === 'string' ? x : x?.text, 300)).filter(Boolean).slice(0, 10);
      const doc = { week, concerns: clean(b.concerns), actions: clean(b.actions), text: text(b.text, 1500), source: b.source === 'ai' ? 'ai' : 'rules', lang: langOf(fresh(a)), at: iso(), by: a.id };
      if (!doc.concerns.length && !doc.text) { const c = concerns(); const l = langOf(fresh(a)) === 'es' ? 'es' : 'en'; doc.concerns = c.map((x) => x[l]); }
      if (store.get('invSummaries', week)) store.update('invSummaries', week, doc); else store.insert('invSummaries', { id: week, ...doc });
      return store.get('invSummaries', week);
    },
  };

  return {
    methods,
    // For server/inventory-routes.js and the tools: the same views, computed as of now.
    views: { status, variances, liquorCost, shopping, priceChanges, concerns, preview, cfg, canManage },
  };
}

/** Is this an order day for a vendor (for the shopping list's "order today")? */
export const ordersToday = (vendor, date) => !vendor?.orderDays?.length || vendor.orderDays.includes(dowOf(date));
export { daysApart };
