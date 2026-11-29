// Ask ShiftBoard's file drop → Inventory control (core/inventory.js): a supplier invoice (a photo, a PDF or a CSV) becomes
// a DRAFT invoice a manager reviews and receives in Inventory → Receive. "Import now" only saves the draft: receiving stock
// and recording prices is always the manager's tap there (or receive_invoice with confirm: true). Registered from
// server/assistant/imports.js, after the registry itself is loaded.
import { registerImportTarget } from './import-registry.js';
import { wordHits } from '../../core/import-detect.js';
import { invoiceRows } from '../../core/inventory-math.js';
import { AiUnavailable } from '../ai/index.js';
import { INVOICE_SYSTEM, invoiceFromReply, PURPOSE } from '../inventory-routes.js';

const L = (lang, en, es) => (lang === 'es' ? es : en);
const WORDS = ['invoice', 'invoice no', 'invoice #', 'bill to', 'ship to', 'sold to', 'remit', 'qty shipped', 'unit price', 'extended', 'subtotal', 'case', 'factura', 'remision'];
const HINT = ['invoice', 'invoices', 'delivery', 'receipt', 'bill', 'factura', 'facturas', 'pedido', 'entrega'];
const usd = (c) => (c == null ? '' : `$${(c / 100).toFixed(2)}`);

registerImportTarget({
  id: 'invoices', order: 35, label: { en: 'Supplier invoice', es: 'Factura de proveedor' }, phrase: { en: 'a supplier invoice', es: 'una factura de proveedor' }, wizard: null, importNow: true,
  about: 'a supplier or distributor invoice for stock delivered (liquor, beer, wine, supplies): vendor, invoice number, lines with quantities, packs and prices, totals',
  allowed: (user, has) => has('inventory') && has('inventoryManage'),
  detect(doc, { hint = '' } = {}) {
    let score = 0;
    const sample = String(doc.text || '').slice(0, 8000);
    const hits = wordHits(sample, WORDS);
    if (hits >= 4) score = Math.min(88, 50 + hits * 6);
    if (doc.sheets?.length && invoiceRows(doc.sheets[0].rows)?.length) score = Math.max(score, 60);
    if (wordHits(`${hint} ${String(doc.name || '').replace(/[_.-]+/g, ' ')}`, HINT)) score += score ? 12 : (doc.image || doc.pdf) ? 78 : 30;
    return Math.max(0, Math.min(100, score));
  },
  async parse(doc, x) {
    const lines = doc.sheets?.length ? invoiceRows(doc.sheets[0].rows) : null;
    if (lines?.length) return { done: true, source: 'file', payload: { invoice: { lines } } };
    const block = doc.image ? { type: 'image', source: { type: 'base64', media_type: doc.image.mediaType, data: doc.image.data } } : doc.pdf ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: doc.pdf } } : null;
    const text = String(doc.text || '').slice(0, 40_000);
    if (x.ai?.available && (block || text.trim())) {
      try {
        const out = await x.ai.complete({ purpose: PURPOSE, user: x.user, lang: x.lang, system: INVOICE_SYSTEM, maxTokens: 8000,
          messages: [{ role: 'user', content: block && !text.trim() ? [block, { type: 'text', text: 'Read this invoice. JSON only.' }] : `<document>\n${text}\n</document>` }] });
        const inv = invoiceFromReply(out.text);
        if (inv?.lines.length) return { done: true, source: 'ai', payload: { invoice: inv } };
      } catch (e) { if (e instanceof AiUnavailable) x.noteAi?.(e); else throw e; }
    }
    return { done: true, source: 'none', payload: { invoice: null }, notes: [x.ai?.available ? null : x.aiNote].filter(Boolean) };
  },
  async preview(payload, x) {
    if (!payload.invoice?.lines?.length) return { counts: { total: 0 }, checks: 0, problems: 1, line: L(x.lang, 'Invoice: no lines could be read', 'Factura: no se pudo leer ninguna línea'), details: [], toImport: 0 };
    const p = await x.ctx.read('inventory.invoices.preview.get', { invoice: payload.invoice });
    const c = p.checks || {};
    const flags = [c.duplicateOf && L(x.lang, 'already received once', 'ya se recibió una vez'), c.unknown && L(x.lang, `${c.unknown} line(s) not matched`, `${c.unknown} línea(s) sin producto`), c.linesOk === false && L(x.lang, 'a line doesn’t add up', 'una línea no cuadra'), c.totalOk === false && L(x.lang, 'the total doesn’t add up', 'el total no cuadra')].filter(Boolean);
    return {
      counts: { new: p.lines.length, total: p.lines.length, check: c.duplicateOf ? 1 : 0, problem: (c.unknown || 0) },
      checks: c.duplicateOf ? 1 : 0, problems: 0, toImport: p.lines.length,
      line: L(x.lang, `Invoice ${p.number || ''} from ${p.vendorName || 'an unknown vendor'}: ${p.lines.length} line(s), ${usd(p.totalCents ?? c.sumCents)}${flags.length ? ` (${flags.join(', ')})` : ''}. Import now saves it as a draft to review and receive in Inventory → Receive.`,
        `Factura ${p.number || ''} de ${p.vendorName || 'un proveedor desconocido'}: ${p.lines.length} línea(s), ${usd(p.totalCents ?? c.sumCents)}${flags.length ? ` (${flags.join(', ')})` : ''}. Importar ahora la guarda como borrador para revisarla y recibirla en Inventario → Recibir.`),
      details: p.lines.slice(0, 12).map((l) => `${l.qty ?? '?'} × ${l.description}${l.productName ? ` → ${l.productName}` : ` (${L(x.lang, 'no match', 'sin producto')})`}`),
    };
  },
  async apply(payload, x) {
    const d = await x.write('inventory.invoices.saveDraft', { invoice: payload.invoice, source: 'assistant' });
    return { line: L(x.lang, `Saved invoice ${d.number || ''} from ${d.vendorName || 'the vendor'} as a draft. Check it and tap Receive in Inventory → Receive: nothing is in stock until then.`,
      `Guardé la factura ${d.number || ''} de ${d.vendorName || 'el proveedor'} como borrador. Revísala y toca Recibir en Inventario → Recibir: nada entra al inventario hasta entonces.`) };
  },
});
