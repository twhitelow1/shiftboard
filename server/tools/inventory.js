// Inventory control (core/inventory.js, plan add-on `inventory`): managers with inventory access (role feature
// inventoryManage). The Claude connector and Ask ShiftBoard both get these. Reads answer at once; the two writes are
// preview tools: without confirm: true they only show what would happen (nothing saved), with it they do it. The AI
// never changes inventory on its own.
//   get_inventory_status  on hand (last count + received − used per recipes), daily use, days left, next delivery, low-stock reports
//   get_variances         per product between the last two counts: expected vs counted, %, $; flags
//   get_price_changes     vendor price changes (over the alert threshold, or all), last N days
//   get_shopping_list     this week's suggested orders per vendor (pars, usage, packs, minimums, delivery days)
//   receive_invoice       an invoice (a draft read from a photo, or lines typed in): preview matches and checks; confirm receives it
//   record_count          a count (products and how many, partials in tenths): preview the matches; confirm saves it
import { z } from 'zod';
import { defineTool } from './registry.js';
import { AppError } from '../../core/service.js';
import { canManageInventory } from '../../core/inventory.js';
import { confirmArg } from './helpers.js';

const can = (user, info) => canManageInventory(user, info.settings || {});
const base = { feature: 'inventory', consent: 'inventory', role: 'supervisor', can };
const usd = (c) => (c == null ? null : Math.round(c) / 100);
const fold = (s) => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** A product name as typed → its id (exact name or alias, else the only one containing it), or null. */
async function productIdOf(ctx, name) {
  if (!name) return null;
  ctx._products ||= (await ctx.read('products.list')).products;
  const q = fold(name);
  const exact = ctx._products.filter((p) => fold(p.name) === q || (p.aliases || []).some((a) => fold(a) === q));
  if (exact.length === 1) return exact[0].id;
  const some = ctx._products.filter((p) => fold(p.name).includes(q));
  return some.length === 1 ? some[0].id : null;
}

const invoiceOut = (p) => ({
  vendor: p.vendorName, newVendor: !!p.newVendor, number: p.number, date: p.date, totalUsd: usd(p.totalCents),
  lines: p.lines.map((l) => ({ description: l.description, qty: l.qty, uom: l.uom, pack: l.pack, unitCostUsd: usd(l.unitCostCents), extendedUsd: usd(l.extendedCents), product: l.productName || null, matchedBy: l.match || null, unknown: !!l.unknown, ...(l.candidates?.length ? { maybe: l.candidates.map((c) => c.name) } : {}) })),
  checks: { linesAddUp: p.checks?.linesOk, totalMatches: p.checks?.totalOk, duplicateOf: p.checks?.duplicateOf || null, unknownLines: p.checks?.unknown || 0, matchesOrder: !!p.checks?.orderId },
});

export default [
  defineTool({
    name: 'get_inventory_status', title: 'Inventory status',
    description: 'Inventory control (managers): every tracked product\'s last count, received and used since (theoretical usage from item sales × recipes), expected on hand now (in bottles/units with tenths), par, daily use, days left, next delivery, and staff low-stock/86 reports. Optional product filter; runningOut: only products likely to run out before the next delivery.',
    input: { product: z.string().max(80).optional(), runningOut: z.boolean().optional() }, ...base,
    async handler(user, args, ctx) {
      const r = await ctx.read('inventory.status.get');
      let rows = r.products;
      if (args.product) rows = rows.filter((x) => fold(x.name).includes(fold(args.product)));
      if (args.runningOut) rows = rows.filter((x) => x.runsOut);
      return { summary: `${rows.length} product(s) as of ${r.date}.`, data: { date: r.date, products: rows.slice(0, 60).map((x) => ({ product: x.name, lastCount: x.lastCount, received: x.receivedUnits, used: x.usedUnits, expectedOnHand: x.expectedUnits, par: x.parUnits, perDay: x.dailyUnits, daysLeft: x.daysLeft, vendor: x.vendorName || null, nextDelivery: x.nextDelivery, runsOut: x.runsOut, unitCostUsd: usd(x.unitCostCents), lowStockReport: x.signal?.status || null })) } };
    },
  }),
  defineTool({
    name: 'get_variances', title: 'Inventory variances',
    description: 'Inventory control (managers): per product between its last two counts: start + received − used per recipes = expected, vs counted; variance in units, % of usage and dollars; flag "short" (possible over-pouring, unrung comps, waste or theft — never accuse a person) or "over".',
    input: { product: z.string().max(80).optional() }, ...base,
    async handler(user, args, ctx) {
      let vs = (await ctx.read('inventory.variances.get')).variances;
      if (args.product) vs = vs.filter((v) => fold(v.name).includes(fold(args.product)));
      return { summary: `${vs.length} variance(s); ${vs.filter((v) => v.flag === 'short').length} flagged short.`, data: { variances: vs.slice(0, 40).map((v) => ({ product: v.name, from: v.from, to: v.to, start: v.startUnits, received: v.receivedUnits, used: v.usedUnits, expected: v.expectedUnits, counted: v.actualUnits, variance: v.varianceUnits, pctOfUsage: v.pct, usd: usd(v.valueCents), flag: v.flag })) } };
    },
  }),
  defineTool({
    name: 'get_price_changes', title: 'Vendor price changes',
    description: 'Inventory control (managers): vendor price changes from invoices and price updates, newest first: product, vendor, old and new unit price, % change. By default only the ones over the restaurant\'s alert threshold; all: true for every change. days: how far back (default 30).',
    input: { days: z.number().int().min(1).max(366).optional(), all: z.boolean().optional() }, ...base,
    async handler(user, args, ctx) {
      const r = await ctx.read('inventory.prices.list', { days: args.days || 30, all: !!args.all });
      return { summary: `${r.changes.length} price change(s) (alert threshold ${r.threshold}%).`, data: { thresholdPct: r.threshold, changes: r.changes.map((p) => ({ product: p.productName, vendor: p.vendorName, date: p.date, fromUsd: usd(p.prevUnitPriceCents), toUsd: usd(p.unitPriceCents), changePct: p.changePct, overThreshold: p.alert })) } };
    },
  }),
  defineTool({
    name: 'get_shopping_list', title: 'Shopping list',
    description: 'Inventory control (managers): suggested orders per vendor from pars, expected on hand, the last 4 weeks\' usage, delivery days, case packs and minimums: cases, cost, the order and delivery dates, and whether the vendor minimum is met. Nothing is ordered or sent: a manager approves an order in Inventory → Shopping list.',
    input: {}, ...base,
    async handler(user, args, ctx) {
      const s = await ctx.read('inventory.shopping.get');
      return { summary: `${s.vendors.length} vendor(s), about $${usd(s.totalCents)} in all.`, data: { date: s.date, totalUsd: usd(s.totalCents), vendors: s.vendors.map((v) => ({ vendor: v.vendorName || '(no vendor)', orderBy: v.orderDate, delivery: v.deliveryDate, minimumUsd: usd(v.minimumCents), belowMinimum: v.belowMinimum, totalUsd: usd(v.totalCents), lines: v.lines.map((l) => ({ product: l.name, onHand: l.onHandUnits, par: l.parUnits, perDay: l.dailyUnits, cases: l.cases, packOf: l.packQty, usd: usd(l.costCents) })) })) } };
    },
  }),
  defineTool({
    name: 'receive_invoice', title: 'Receive an invoice',
    description: 'Inventory control (managers): receive stock from a supplier invoice. Pass invoiceId (a draft read from a photo or PDF in Inventory → Receive or a file attached to Ask ShiftBoard), or the vendor, number, date and lines. '
      + 'Without confirm it only previews: the matches to library products (by SKU, barcode, name), lines it can\'t match, whether the line math and total add up, and whether this invoice number was already received (nothing saved). '
      + 'Show the user the preview and ask; then call again with confirm: true: stock is received (in bottles/ml) and prices go into price history (price alerts notify admins). A line no product matches needs product (a library product name), create: true (add it as a new product) or skip: true.',
    input: {
      invoiceId: z.string().max(40).optional(),
      vendor: z.string().max(80).optional(), number: z.string().max(40).optional(), date: z.string().max(10).optional().describe('YYYY-MM-DD'),
      lines: z.array(z.object({
        description: z.string().min(1).max(120), sku: z.string().max(40).optional(), qty: z.number().min(0).max(100000), pack: z.string().max(40).optional().describe('e.g. "12/750ml"'),
        uom: z.enum(['case', 'unit']).optional().describe('what qty counts: cases or single bottles/units'), unitCost: z.number().min(0).optional().describe('USD per uom'), extended: z.number().optional().describe('line total, USD'),
        product: z.string().max(80).optional().describe('the library product it is'), create: z.boolean().optional(), skip: z.boolean().optional(),
      })).max(300).optional(),
      tax: z.number().optional(), total: z.number().optional(), allowDuplicate: z.boolean().optional().describe('only when the user says to receive an invoice number again'),
      confirm: confirmArg,
    },
    write: true, preview: true, ...base,
    async handler(user, args, ctx) {
      let invoice = null;
      if (args.lines?.length || args.vendor || args.number) {
        const lines = [];
        for (const l of args.lines || []) lines.push({ ...l, unitCost: l.unitCost, extended: l.extended, productId: await productIdOf(ctx, l.product) });
        invoice = { vendorName: args.vendor, number: args.number, date: args.date, tax: args.tax, total: args.total, lines };
      }
      if (!args.invoiceId && !invoice) throw new AppError(400, 'Pass invoiceId (a draft) or the invoice\'s vendor and lines');
      if (args.confirm !== true) {
        const p = args.invoiceId ? await ctx.read('inventory.invoice.get', { id: args.invoiceId }) : await ctx.read('inventory.invoices.preview.get', { invoice });
        if (args.invoiceId && invoice) Object.assign(p, await ctx.read('inventory.invoices.preview.get', { invoice: { ...p, ...invoice, lines: invoice.lines.length ? invoice.lines : p.lines } }));
        return { summary: `Preview only, nothing saved: ${p.lines.length} line(s) from ${p.vendorName || 'an unknown vendor'}${p.checks?.duplicateOf ? '; ALREADY RECEIVED once' : ''}${p.checks?.unknown ? `; ${p.checks.unknown} line(s) not matched` : ''}. Ask the user, then call with confirm: true.`, data: { preview: true, invoice: invoiceOut(p) } };
      }
      const r = await ctx.write((call) => {
        const id = args.invoiceId || call('inventory.invoices.saveDraft', { invoice, source: 'tool' }).id;
        return call('inventory.invoices.confirm', { id, ...(args.invoiceId && invoice ? { invoice } : {}), allowDuplicate: args.allowDuplicate === true });
      });
      return { summary: `Received ${r.received} line(s) from ${r.vendorName}${r.priceAlerts ? `; ${r.priceAlerts} price change(s) over the threshold (admins notified)` : ''}.`, data: { received: true, invoice: invoiceOut(r) } };
    },
  }),
  defineTool({
    name: 'record_count', title: 'Record a count',
    description: 'Inventory control (managers): record an inventory count — products and how many (bottles/units, partial bottles in tenths: 3.4), optionally for one location or shelf. Without confirm it only previews the matches to library products (nothing saved). '
      + 'Show the user and ask; then call with confirm: true to save it (variance and the shopping list update at once).',
    input: {
      date: z.string().max(10).optional().describe('YYYY-MM-DD, default today'), location: z.string().max(60).optional(), label: z.string().max(80).optional(),
      counts: z.array(z.object({ product: z.string().min(1).max(100), units: z.number().min(0).max(100000) })).min(1).max(500),
      confirm: confirmArg,
    },
    write: true, preview: true, ...base,
    async handler(user, args, ctx) {
      const rows = [];
      for (const c of args.counts) rows.push({ name: c.product, units: c.units, productId: await productIdOf(ctx, c.product) });
      if (args.confirm !== true) {
        const p = await ctx.read('inventory.counts.preview.get', { rows });
        return { summary: `Preview only, nothing saved: ${p.matched} matched, ${p.unmatched} not in the library. Ask the user, then call with confirm: true.`, data: { preview: true, lines: p.lines.map((l) => ({ counted: l.name, product: l.productName || null, units: l.units, ...(l.candidates.length ? { maybe: l.candidates.map((x) => x.name) } : {}) })) } };
      }
      const r = await ctx.write('inventory.counts.save', { date: args.date, location: args.location || '', label: args.label || '', rows, source: 'tool' });
      return { summary: `Saved a count of ${r.saved} product(s) for ${r.date}${r.unmatched.length ? `; not saved (not in the library): ${r.unmatched.join(', ')}` : ''}.`, data: { saved: r.saved, date: r.date, unmatched: r.unmatched } };
    },
  }),
];
