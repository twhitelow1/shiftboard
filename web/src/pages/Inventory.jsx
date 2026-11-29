// Inventory control (core/inventory.js, plan add-on `inventory`, role feature inventoryManage): the dashboard, receiving
// stock from invoices (photo, PDF or CSV, read by AI or by columns), counts (an outside service's report or a quick shelf
// count), Toast item sales and their recipe mapping, the weekly shopping list and orders, vendors and prices, and the
// AI inventory helper. Routes: #/inventory/<tab>[/<id>]. Who may do what is checked on the server.
import React, { useEffect, useMemo, useState } from 'react';
import { useApp, Icon, Modal, Field, Empty } from '../ui.jsx';
import { inventoryPost } from '../api.js';
import { useT } from '../i18n/index.js';
import { readTable, readXlsx } from '../../../core/smart-import.js';
import { photoFromFile } from './TrainingShared.jsx';
import '../inventory.css';

const TABS = [['overview', 'chart'], ['receive', 'download'], ['counts', 'check'], ['sales', 'report'], ['shopping', 'dollar'], ['vendors', 'users'], ['ask', 'sparkle']];
const go = (path) => { location.hash = `#/inventory${path ? `/${path}` : ''}`; };
const usd = (c) => (c == null ? '—' : `${c < 0 ? '−' : ''}$${(Math.abs(c) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const num = (n) => (n == null ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: 1 }));
const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const DOW = [0, 1, 2, 3, 4, 5, 6];

/** A file → what /api/inventory/read takes: rows (CSV, XLSX), or the file itself (a picture shrunk in the browser, a PDF). */
async function fileBody(file) {
  const name = file.name || 'file';
  const ext = name.split('.').pop().toLowerCase();
  if (ext === 'csv' || ext === 'txt' || file.type === 'text/csv') return { rows: readTable(await file.text()) };
  if (ext === 'xlsx') return { rows: readXlsx(new Uint8Array(await file.arrayBuffer())) };
  if (ext === 'pdf' || file.type === 'application/pdf') {
    if (file.size > 1_500_000) throw new Error('big');
    const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(file); });
    return { file: { name, mediaType: 'application/pdf', data: data.replace(/^data:[^,]*,/, '') } };
  }
  const { dataUrl } = await photoFromFile(file, { max: 2000, limit: 1_100_000 });
  return { file: { name, mediaType: dataUrl.slice(5, dataUrl.indexOf(';')), data: dataUrl.replace(/^data:[^,]*,/, '') } };
}

export default function Inventory({ parts = [] }) {
  const t = useT();
  const tab = TABS.some(([k]) => k === parts[1]) ? parts[1] : 'overview';
  return (
    <div className="inv">
      <div className="tabs" role="tablist">
        {TABS.map(([k, icon]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => go(k)}><Icon name={icon} size={16} />{t(`inventory.tab_${k}`)}</button>
        ))}
      </div>
      {tab === 'overview' ? <Overview /> : tab === 'receive' ? <Receive id={parts[2]} /> : tab === 'counts' ? <Counts /> : tab === 'sales' ? <Sales />
        : tab === 'shopping' ? <Shopping /> : tab === 'vendors' ? <Vendors /> : <Ask />}
    </div>
  );
}

function useLoad(method, args = {}, deps = []) {
  const { call, version, toast } = useApp();
  const [data, setData] = useState(null);
  const [n, setN] = useState(0);
  useEffect(() => { let live = true; call(method, args).then((d) => live && setData(d)).catch((e) => toast(e.message, 'bad')); return () => { live = false; }; }, [version, n, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  return [data, () => setN((x) => x + 1), setData];
}

// ---------------------------------------------------------------- overview

function Overview() {
  const t = useT();
  const { toast } = useApp();
  const [d, reload] = useLoad('inventory.dashboard.get');
  const [busy, setBusy] = useState(false);
  if (!d) return <div className="muted">{t('common.loading')}</div>;
  const weeks = d.cost.weeks.filter((w) => w.salesCents > 0);
  const last = weeks[weeks.length - 1];
  const max = Math.max(d.cost.targetPct * 1.5, ...weeks.map((w) => w.pct || 0));
  const summarize = async () => {
    setBusy(true);
    try { await inventoryPost('summary', {}); reload(); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  const l = t.lang === 'es' ? 'es' : 'en';
  return (
    <div className="inv-grid">
      <div className="kpis">
        <div className="card kpi"><div className="l">{t('inventory.kpiValue')}</div><div className="v">{usd(d.valueCents)}</div><div className="s">{t('inventory.kpiValueHelp')}</div></div>
        <div className={`card kpi ${d.flagged ? 'warn' : ''}`}><div className="l">{t('inventory.kpiFlagged')}</div><div className="v">{d.flagged}</div><div className="s">{t('inventory.kpiFlaggedHelp')}</div></div>
        <div className={`card kpi ${d.runningOut.length ? 'warn' : ''}`}><div className="l">{t('inventory.kpiRunningOut')}</div><div className="v">{d.runningOut.length}</div><div className="s">{t('inventory.kpiRunningOutHelp')}</div></div>
        <div className={`card kpi ${last?.pct > d.cost.targetPct ? 'bad' : ''}`}><div className="l">{t('inventory.kpiLiquorCost')}</div><div className="v">{last?.pct != null ? `${last.pct}%` : '—'}</div><div className="s">{t('inventory.kpiTarget', { pct: d.cost.targetPct })}</div></div>
      </div>

      <section className="card inv-summary">
        <div className="card-head"><Icon name="sparkle" size={16} /><b>{t('inventory.summaryTitle')}</b>
          <span className="grow" />
          <button className="btn sm" disabled={busy} onClick={summarize}>{busy ? t('inventory.thinking') : d.summary ? t('inventory.summaryRefresh') : t('inventory.summaryMake')}</button>
        </div>
        <div className="card-pad">
          {d.summary ? (
            <>
              <div className="small muted">{t(d.summary.source === 'ai' ? 'inventory.summaryAi' : 'inventory.summaryRules', { week: d.summary.week })}</div>
              <ul className="inv-list">{d.summary.concerns.map((c, i) => <li key={i}>{c}</li>)}</ul>
              {d.summary.actions?.length > 0 && <><b className="small">{t('inventory.summaryActions')}</b><ul className="inv-list">{d.summary.actions.map((c, i) => <li key={i}>{c}</li>)}</ul></>}
            </>
          ) : d.concerns.length ? <ul className="inv-list">{d.concerns.map((c, i) => <li key={i}>{c[l]}</li>)}</ul> : <div className="muted">{t('inventory.noConcerns')}</div>}
          <div className="help">{t('inventory.aiNever')}</div>
        </div>
      </section>

      <section className="card">
        <div className="card-head"><b>{t('inventory.topVariances')}</b><span className="grow" />{d.variances[0] && <span className="small muted">{t('inventory.between', { from: d.variances[0].from, to: d.variances[0].to })}</span>}</div>
        {d.variances.length ? (
          <div className="table-wrap"><table className="table inv-table">
            <thead><tr><th>{t('inventory.product')}</th><th className="num">{t('inventory.start')}</th><th className="num">{t('inventory.received')}</th><th className="num">{t('inventory.used')}</th><th className="num">{t('inventory.expected')}</th><th className="num">{t('inventory.counted')}</th><th className="num">{t('inventory.variance')}</th><th className="num">%</th><th className="num">$</th><th /></tr></thead>
            <tbody>{d.variances.slice(0, 12).map((v) => (
              <tr key={v.productId} className={v.flag ? `flag-${v.flag}` : ''}>
                <td>{v.name}</td><td className="num">{num(v.startUnits)}</td><td className="num">{num(v.receivedUnits)}</td><td className="num">{num(v.usedUnits)}</td><td className="num">{num(v.expectedUnits)}</td>
                <td className="num">{num(v.actualUnits)}</td><td className="num"><b>{num(v.varianceUnits)}</b></td><td className="num">{v.pct == null ? '—' : `${v.pct}%`}</td><td className="num">{usd(v.valueCents)}</td>
                <td>{v.flag && <span className={`badge ${v.flag === 'short' ? 'bad' : 'warn'}`}>{t(`inventory.flag_${v.flag}`)}</span>}</td>
              </tr>))}</tbody>
          </table></div>
        ) : <div className="card-pad muted">{t('inventory.noVariances')}</div>}
        <div className="card-pad help">{t('inventory.varianceHelp')}</div>
      </section>

      <div className="grid2 inv-two">
        <section className="card">
          <div className="card-head"><b>{t('inventory.runningOut')}</b></div>
          {d.runningOut.length ? <ul className="inv-rows">{d.runningOut.map((r) => (
            <li key={r.productId}><span>{r.name}</span><span className="small muted">{t('inventory.daysLeft', { days: r.daysLeft, onHand: num(r.expectedUnits), date: r.nextDelivery || '—' })}</span></li>
          ))}</ul> : <div className="card-pad muted">{t('inventory.noneRunningOut')}</div>}
          {d.signals.length > 0 && <div className="card-pad small"><b>{t('inventory.signals')}</b> {d.signals.map((s) => `${s.name} (${t(`inventory.signal_${s.status}`)})`).join(', ')}</div>}
        </section>
        <section className="card">
          <div className="card-head"><b>{t('inventory.priceChanges')}</b><span className="grow" /><a className="small" href="#/inventory/vendors">{t('inventory.seeAll')}</a></div>
          {d.prices.length ? <ul className="inv-rows">{d.prices.map((p) => (
            <li key={p.id}><span>{p.productName} <span className="muted small">· {p.vendorName}</span></span><span className={`badge ${p.changePct > 0 ? 'bad' : 'ok'}`}>{p.changePct > 0 ? '+' : ''}{p.changePct}% · {usd(p.prevUnitPriceCents)} → {usd(p.unitPriceCents)}</span></li>
          ))}</ul> : <div className="card-pad muted">{t('inventory.noPriceChanges')}</div>}
        </section>
      </div>

      <section className="card">
        <div className="card-head"><b>{t('inventory.liquorCostTitle')}</b><span className="grow" />
          {d.cost.actual && <span className="small muted">{t('inventory.actualCost', { pct: d.cost.actual.pct ?? '—', from: d.cost.actual.from, to: d.cost.actual.to })}</span>}</div>
        {weeks.length ? (
          <div className="card-pad">
            <div className="inv-bars">
              {weeks.map((w) => (
                <div key={w.week} className="b" title={`${usd(w.costCents)} / ${usd(w.salesCents)}`}>
                  <div className="lbl">{w.pct ?? '—'}%</div>
                  <div className={`bar ${w.pct > d.cost.targetPct ? 'over' : ''}`} style={{ height: `${Math.max(4, ((w.pct || 0) / max) * 120)}px` }} />
                  <div className="wk small muted">{w.week.slice(5)}</div>
                </div>
              ))}
              <div className="target" style={{ bottom: `${(d.cost.targetPct / max) * 120 + 22}px` }}><span>{t('inventory.target')} {d.cost.targetPct}%</span></div>
            </div>
            {last?.byCategory?.length > 0 && <div className="small muted">{t('inventory.byCategory')} {last.byCategory.map((c) => `${(l === 'es' ? c.nameEs : c.name) || c.category} ${c.pct ?? '—'}%`).join(' · ')}</div>}
          </div>
        ) : <div className="card-pad muted">{t('inventory.noSales')}</div>}
        <div className="card-pad help">{t('inventory.costHelp')}</div>
      </section>

      {d.unmapped.length > 0 && (
        <div className="alert warn"><Icon name="alert" size={16} /><span>{t('inventory.unmappedAlert', { items: d.unmapped.map((u) => u.item).join(', ') })} <a href="#/inventory/sales">{t('inventory.mapThem')}</a></span></div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- receive

function Receive({ id }) {
  const t = useT();
  const { toast } = useApp();
  const [list, reload] = useLoad('inventory.invoices.list');
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState({ vendorName: '', number: '', date: todayStr() });
  const read = async (file) => {
    if (!file) return;
    setBusy(true);
    try {
      const body = await fileBody(file);
      const r = await inventoryPost('read', { kind: 'invoice', ...body, fields });
      toast(t(r.source === 'csv' ? 'inventory.readCsv' : 'inventory.readAi'));
      reload();
      go(`receive/${r.invoice.id}`);
    } catch (e) { toast(e.message === 'big' ? t('inventory.fileTooBig') : e.message, 'bad'); } finally { setBusy(false); }
  };
  if (id) return <InvoiceReview id={id} onDone={() => { reload(); go('receive'); }} />;
  const drafts = (list?.invoices || []).filter((x) => x.status === 'draft');
  const done = (list?.invoices || []).filter((x) => x.status === 'received');
  return (
    <div className="inv-grid">
      <section className="card card-pad inv-upload">
        <h3>{t('inventory.receiveTitle')}</h3>
        <p className="muted">{t('inventory.receiveHelp')}</p>
        <div className="row wrap">
          <label className={`btn primary ${busy ? 'disabled' : ''}`}><Icon name="camera" />{busy ? t('inventory.reading') : t('inventory.takePhoto')}
            <input type="file" accept="image/*" capture="environment" hidden disabled={busy} onChange={(e) => { read(e.target.files[0]); e.target.value = ''; }} /></label>
          <label className={`btn ${busy ? 'disabled' : ''}`}><Icon name="upload" />{t('inventory.uploadFile')}
            <input type="file" accept="image/*,application/pdf,.pdf,.csv,.xlsx" hidden disabled={busy} onChange={(e) => { read(e.target.files[0]); e.target.value = ''; }} /></label>
        </div>
        <details className="small"><summary>{t('inventory.csvFields')}</summary>
          <div className="row wrap" style={{ marginTop: 8 }}>
            <input className="input sm" placeholder={t('inventory.vendor')} value={fields.vendorName} onChange={(e) => setFields({ ...fields, vendorName: e.target.value })} />
            <input className="input sm" placeholder={t('inventory.invoiceNumber')} value={fields.number} onChange={(e) => setFields({ ...fields, number: e.target.value })} />
            <input className="input sm" type="date" value={fields.date} onChange={(e) => setFields({ ...fields, date: e.target.value })} />
          </div>
        </details>
        <div className="help">{t('inventory.privacy')}</div>
      </section>
      {drafts.length > 0 && <InvoiceList title={t('inventory.drafts')} rows={drafts} />}
      <InvoiceList title={t('inventory.receivedInvoices')} rows={done} empty={t('inventory.noInvoices')} />
    </div>
  );
}

function InvoiceList({ title, rows, empty }) {
  const t = useT();
  return (
    <section className="card">
      <div className="card-head"><b>{title}</b></div>
      {rows.length ? <ul className="inv-rows">{rows.map((x) => (
        <li key={x.id}><a href={`#/inventory/receive/${x.id}`}>{x.vendorName || t('inventory.unknownVendor')} {x.number && `#${x.number}`}</a>
          <span className="small muted">{x.date} · {t('inventory.nLines', { count: x.lines })} · {usd(x.totalCents)} {x.status === 'draft' && <span className="badge warn">{t('inventory.draft')}</span>}</span></li>
      ))}</ul> : <div className="card-pad muted">{empty}</div>}
    </section>
  );
}

function InvoiceReview({ id, onDone }) {
  const t = useT();
  const { call, toast } = useApp();
  const [inv, setInv] = useState(null);
  const [products, setProducts] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { call('inventory.invoice.get', { id }).then(setInv).catch((e) => toast(e.message, 'bad')); call('products.list').then((r) => setProducts(r.products)).catch(() => {}); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!inv) return <div className="muted">{t('common.loading')}</div>;
  const draft = inv.status === 'draft';
  const setLine = (i, patch) => setInv({ ...inv, lines: inv.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const edits = () => ({ vendorName: inv.vendorName, number: inv.number, date: inv.date, totalCents: inv.totalCents, taxCents: inv.taxCents, otherCents: inv.otherCents,
    lines: inv.lines.map((l) => ({ ...l, productId: l.productId || null, vendorProductId: l.productId === inv.lines.find((x) => x.id === l.id)?.productId ? l.vendorProductId : null })) });
  const recheck = async () => { try { setInv({ ...inv, ...(await call('inventory.invoices.update', { id, invoice: edits() })) }); } catch (e) { toast(e.message, 'bad'); } };
  const confirm = async (allowDuplicate = false) => {
    setBusy(true);
    try {
      const r = await call('inventory.invoices.confirm', { id, invoice: edits(), allowDuplicate });
      toast(t('inventory.receivedToast', { count: r.received, alerts: r.priceAlerts }));
      onDone();
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  const discard = async () => { try { await call('inventory.invoices.discard', { id }); onDone(); } catch (e) { toast(e.message, 'bad'); } };
  const c = inv.checks || {};
  return (
    <div className="inv-grid">
      <div className="row"><button className="btn ghost" onClick={() => go('receive')}><Icon name="left" />{t('inventory.back')}</button><span className="grow" />
        {inv.fileId && <a className="btn sm" href={`/api/inventory/files/${inv.fileId}`} target="_blank" rel="noreferrer"><Icon name="file" />{t('inventory.viewFile')}</a>}</div>
      <section className="card card-pad">
        <div className="grid4">
          <Field label={t('inventory.vendor')}><input className="input" disabled={!draft} value={inv.vendorName || ''} onChange={(e) => setInv({ ...inv, vendorName: e.target.value, vendorId: null })} onBlur={draft ? recheck : undefined} /></Field>
          <Field label={t('inventory.invoiceNumber')}><input className="input" disabled={!draft} value={inv.number || ''} onChange={(e) => setInv({ ...inv, number: e.target.value })} onBlur={draft ? recheck : undefined} /></Field>
          <Field label={t('inventory.date')}><input className="input" type="date" disabled={!draft} value={inv.date || ''} onChange={(e) => setInv({ ...inv, date: e.target.value })} /></Field>
          <Field label={t('inventory.total')}><input className="input" disabled={!draft} value={inv.totalCents == null ? '' : (inv.totalCents / 100).toFixed(2)} onChange={(e) => setInv({ ...inv, totalCents: Math.round(Number(e.target.value) * 100) || null })} onBlur={draft ? recheck : undefined} /></Field>
        </div>
        <div className="row wrap inv-checks">
          {inv.newVendor && <span className="badge warn">{t('inventory.newVendor')}</span>}
          <span className={`badge ${c.linesOk === false ? 'bad' : 'ok'}`}>{t(c.linesOk === false ? 'inventory.linesOff' : 'inventory.linesOk')}</span>
          {c.totalOk != null && <span className={`badge ${c.totalOk ? 'ok' : 'bad'}`}>{t(c.totalOk ? 'inventory.totalOk' : 'inventory.totalOff', { sum: usd(c.computedTotalCents) })}</span>}
          {c.unknown > 0 && <span className="badge warn">{t('inventory.unknownLines', { count: c.unknown })}</span>}
          {c.duplicateOf && <span className="badge bad">{t('inventory.duplicate', { date: String(c.duplicateOf.receivedAt || c.duplicateOf.date).slice(0, 10) })}</span>}
          {c.orderId && <span className="badge brand">{t('inventory.matchesOrder')}</span>}
          {!draft && <span className="badge ok">{t('inventory.receivedOn', { date: String(inv.receivedAt).slice(0, 10) })}</span>}
        </div>
      </section>
      <section className="card">
        <div className="table-wrap"><table className="table inv-table">
          <thead><tr><th>{t('inventory.line')}</th><th className="num">{t('inventory.qty')}</th><th>{t('inventory.pack')}</th><th className="num">{t('inventory.unitCost')}</th><th className="num">{t('inventory.extended')}</th><th>{t('inventory.product')}</th></tr></thead>
          <tbody>{inv.lines.map((l, i) => {
            const bad = c.lines?.find((x) => x.id === l.id)?.ok === false;
            return (
              <tr key={l.id} className={l.skip ? 'skipped' : l.unknown ? 'flag-short' : ''}>
                <td><div>{l.description}</div><div className="small muted">{l.sku}{l.unsure?.length ? ` · ${t('inventory.unsure')}` : ''}</div></td>
                <td className="num">{draft ? <input className="input sm qty" value={l.qty ?? ''} onChange={(e) => setLine(i, { qty: Number(e.target.value) || 0 })} onBlur={recheck} /> : num(l.qty)} <span className="small muted">{t(`inventory.uom_${l.uom}`)}</span></td>
                <td>{l.pack || (l.packQty > 1 ? `${l.packQty}/${l.unitMl || ''}` : '')}</td>
                <td className="num">{usd(l.unitCostCents)}</td>
                <td className={`num ${bad ? 'bad-text' : ''}`}>{usd(l.extendedCents)}{bad && <div className="small">{t('inventory.shouldBe', { amount: usd(c.lines.find((x) => x.id === l.id).expectedCents) })}</div>}</td>
                <td>{draft ? (
                  <select className="input sm" value={l.skip ? '__skip' : l.create ? '__new' : l.productId || ''} onChange={(e) => {
                    const v = e.target.value;
                    setLine(i, v === '__skip' ? { skip: true, create: false, productId: null, unknown: false } : v === '__new' ? { create: true, skip: false, productId: null, unknown: false } : { productId: v || null, skip: false, create: false, unknown: !v, vendorProductId: null });
                  }}>
                    <option value="">{t('inventory.pickProduct')}</option>
                    {l.candidates?.length > 0 && <optgroup label={t('inventory.likely')}>{l.candidates.map((x) => <option key={x.productId} value={x.productId}>{x.name}</option>)}</optgroup>}
                    <option value="__new">{t('inventory.createProduct', { name: l.description.slice(0, 40) })}</option>
                    <option value="__skip">{t('inventory.skipLine')}</option>
                    <optgroup label={t('inventory.allProducts')}>{products.map((p) => <option key={p.id} value={p.id}>{p.name}{p.size ? ` (${p.size})` : ''}</option>)}</optgroup>
                  </select>
                ) : l.productName}
                {draft && l.match && l.productId && <div className="small muted">{t(`inventory.matchBy_${l.match}`)}</div>}</td>
              </tr>
            );
          })}</tbody>
        </table></div>
      </section>
      {draft && (
        <div className="row end">
          <button className="btn ghost" onClick={discard}>{t('inventory.discard')}</button>
          {c.duplicateOf ? <button className="btn" disabled={busy} onClick={() => window.confirm(t('inventory.duplicateConfirm')) && confirm(true)}>{t('inventory.receiveAnyway')}</button>
            : <button className="btn primary" disabled={busy} onClick={() => confirm(false)}><Icon name="check" />{t('inventory.receiveStock')}</button>}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- counts

function Counts() {
  const t = useT();
  const { call, toast } = useApp();
  const [list, reload] = useLoad('inventory.counts.list');
  const [status, reloadStatus] = useLoad('inventory.status.get');
  const [catalog, setCatalog] = useState([]);
  const [preview, setPreview] = useState(null); // a report's lines
  const [meta, setMeta] = useState({ date: todayStr(), location: '', full: true });
  const [quick, setQuick] = useState({}); // productId → units
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { call('products.list').then((r) => setCatalog(r.products)).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const importReport = async (file) => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await inventoryPost('read', { kind: 'count', ...(await fileBody(file)) });
      const p = await call('inventory.counts.preview.get', { rows: r.rows });
      setPreview(p.lines);
      if (r.rows[0]?.date) setMeta((m) => ({ ...m, date: r.rows[0].date }));
    } catch (e) { toast(e.message === 'big' ? t('inventory.fileTooBig') : e.message, 'bad'); } finally { setBusy(false); }
  };
  const saveReport = async () => {
    try {
      const r = await call('inventory.counts.save', { date: meta.date, rows: preview, source: 'report', full: true, label: t('inventory.monthlyLabel') });
      toast(t('inventory.countSaved', { count: r.saved }));
      setPreview(null); reload(); reloadStatus();
    } catch (e) { toast(e.message, 'bad'); }
  };
  const saveQuick = async () => {
    const rows = Object.entries(quick).filter(([, v]) => v !== '' && v != null).map(([productId, units]) => ({ productId, units: Number(units) }));
    try {
      const r = await call('inventory.counts.save', { date: meta.date, location: meta.location, rows, source: 'app', full: false });
      toast(t('inventory.countSaved', { count: r.saved }));
      setQuick({}); reload(); reloadStatus();
    } catch (e) { toast(e.message, 'bad'); }
  };
  const tracked = new Set((status?.products || []).map((p) => p.productId));
  const shown = catalog.filter((p) => (q ? fold(p.name).includes(fold(q)) : tracked.has(p.id) || ['spirits', 'wine', 'beer'].includes(p.category))).slice(0, 80);
  const expected = Object.fromEntries((status?.products || []).map((p) => [p.productId, p]));
  return (
    <div className="inv-grid">
      <section className="card card-pad">
        <h3>{t('inventory.importReport')}</h3>
        <p className="muted">{t('inventory.importReportHelp')}</p>
        <label className={`btn ${busy ? 'disabled' : ''}`}><Icon name="upload" />{busy ? t('inventory.reading') : t('inventory.chooseReport')}
          <input type="file" accept=".csv,.xlsx,.pdf,application/pdf,image/*" hidden onChange={(e) => { importReport(e.target.files[0]); e.target.value = ''; }} /></label>
        {preview && (
          <div className="inv-preview">
            <div className="row wrap"><Field label={t('inventory.date')}><input className="input sm" type="date" value={meta.date} onChange={(e) => setMeta({ ...meta, date: e.target.value })} /></Field>
              <span className="small muted">{t('inventory.previewCounts', { matched: preview.filter((l) => l.productId).length, total: preview.length })}</span></div>
            <div className="table-wrap"><table className="table inv-table"><thead><tr><th>{t('inventory.onReport')}</th><th className="num">{t('inventory.units')}</th><th>{t('inventory.product')}</th></tr></thead>
              <tbody>{preview.map((l, i) => (
                <tr key={i} className={l.productId || l.create ? '' : 'flag-short'}><td>{l.name}</td><td className="num">{num(l.units)}</td>
                  <td><select className="input sm" value={l.create ? '__new' : l.productId || ''} onChange={(e) => setPreview(preview.map((x, j) => (j === i ? { ...x, productId: e.target.value && e.target.value !== '__new' ? e.target.value : null, create: e.target.value === '__new' } : x)))}>
                    <option value="">{t('inventory.notCounted')}</option>
                    {l.candidates?.map((c) => <option key={c.productId} value={c.productId}>{c.name}</option>)}
                    <option value="__new">{t('inventory.createProduct', { name: l.name.slice(0, 40) })}</option>
                    {catalog.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select></td></tr>))}</tbody></table></div>
            <div className="row end"><button className="btn ghost" onClick={() => setPreview(null)}>{t('common.cancel')}</button><button className="btn primary" onClick={saveReport}>{t('inventory.saveCount')}</button></div>
          </div>
        )}
      </section>

      <section className="card card-pad">
        <h3>{t('inventory.quickCount')}</h3>
        <p className="muted">{t('inventory.quickCountHelp')}</p>
        <div className="row wrap">
          <Field label={t('inventory.date')}><input className="input sm" type="date" value={meta.date} onChange={(e) => setMeta({ ...meta, date: e.target.value })} /></Field>
          <Field label={t('inventory.location')}><input className="input sm" placeholder={t('inventory.locationPlaceholder')} value={meta.location} onChange={(e) => setMeta({ ...meta, location: e.target.value })} /></Field>
          <Field label={t('inventory.search')}><input className="input sm" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
        </div>
        <ul className="inv-count">
          {shown.map((p) => (
            <li key={p.id}><span>{p.name} <span className="small muted">{p.size}</span>{expected[p.id]?.expectedUnits != null && <span className="small muted"> · {t('inventory.expectedShort', { n: num(expected[p.id].expectedUnits) })}</span>}</span>
              <input className="input sm qty" inputMode="decimal" placeholder="0.0" value={quick[p.id] ?? ''} onChange={(e) => setQuick({ ...quick, [p.id]: e.target.value.replace(',', '.') })} aria-label={p.name} /></li>
          ))}
        </ul>
        <div className="row end"><button className="btn primary" disabled={!Object.values(quick).some((v) => v !== '')} onClick={saveQuick}>{t('inventory.saveCount')}</button></div>
      </section>

      <section className="card">
        <div className="card-head"><b>{t('inventory.countHistory')}</b></div>
        {list?.counts?.length ? <ul className="inv-rows">{list.counts.map((c) => (
          <li key={c.id}><span>{c.date} · {c.label || t(`inventory.source_${c.source}`)}{c.location ? ` · ${c.location}` : ''}</span><span className="small muted">{t('inventory.nProducts', { count: c.lines })}{c.unmatched ? ` · ${t('inventory.nUnmatched', { count: c.unmatched })}` : ''}</span></li>
        ))}</ul> : <div className="card-pad muted">{t('inventory.noCounts')}</div>}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- sales & mapping

function Sales() {
  const t = useT();
  const { call, toast } = useApp();
  const [map, reload, setMap] = useLoad('inventory.mapping.get');
  const [rows, setRows] = useState(null);
  const [date, setDate] = useState(todayStr());
  const [busy, setBusy] = useState(false);
  const read = async (file) => {
    if (!file) return;
    setBusy(true);
    try { const r = await inventoryPost('read', { kind: 'sales', date, ...(await fileBody(file)) }); setRows(r.rows); } catch (e) { toast(e.message === 'big' ? t('inventory.fileTooBig') : e.message, 'bad'); } finally { setBusy(false); }
  };
  const doImport = async () => {
    try {
      const r = await call('inventory.sales.import', { rows, date });
      toast(t('inventory.salesImported', { count: r.imported, days: r.days }));
      setRows(null); reload();
    } catch (e) { toast(e.message, 'bad'); }
  };
  const setItem = (i, patch) => setMap({ ...map, items: map.items.map((x, j) => (j === i ? { ...x, ...patch, dirty: true } : x)) });
  const saveMap = async () => {
    const items = map.items.filter((x) => x.dirty || x.status === 'auto').filter((x) => x.recipeId || x.ignore).map((x) => ({ item: x.item, recipeId: x.recipeId, ignore: x.ignore, multiplier: x.multiplier }));
    try { const r = await call('inventory.mapping.save', { items }); toast(t('inventory.mappingSaved', { count: r.saved })); reload(); } catch (e) { toast(e.message, 'bad'); }
  };
  return (
    <div className="inv-grid">
      <section className="card card-pad">
        <h3>{t('inventory.importSales')}</h3>
        <p className="muted">{t('inventory.importSalesHelp')}</p>
        <div className="row wrap">
          <Field label={t('inventory.salesDate')}><input className="input sm" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <label className={`btn ${busy ? 'disabled' : ''}`}><Icon name="upload" />{busy ? t('inventory.reading') : t('inventory.chooseExport')}
            <input type="file" accept=".csv,.xlsx,.pdf,application/pdf" hidden onChange={(e) => { read(e.target.files[0]); e.target.value = ''; }} /></label>
        </div>
        {rows && (
          <div className="inv-preview">
            <div className="small muted">{t('inventory.salesPreview', { count: rows.length, qty: num(rows.reduce((s, r) => s + r.qty, 0)) })}</div>
            <ul className="inv-rows compact">{rows.slice(0, 12).map((r, i) => <li key={i}><span>{r.item}</span><span className="small muted">{num(r.qty)} · {usd(r.salesCents)} · {r.date || date}</span></li>)}</ul>
            <div className="row end"><button className="btn ghost" onClick={() => setRows(null)}>{t('common.cancel')}</button><button className="btn primary" onClick={doImport}>{t('inventory.importThem')}</button></div>
          </div>
        )}
        <div className="help">{t('inventory.toastSyncHelp')}</div>
      </section>
      <section className="card">
        <div className="card-head"><b>{t('inventory.mappingTitle')}</b><span className="grow" /><button className="btn sm primary" disabled={!map} onClick={saveMap}>{t('inventory.saveMapping')}</button></div>
        <div className="card-pad help">{t('inventory.mappingHelp')}</div>
        {map?.items?.length ? (
          <div className="table-wrap"><table className="table inv-table">
            <thead><tr><th>{t('inventory.soldItem')}</th><th className="num">{t('inventory.sold')}</th><th>{t('inventory.recipe')}</th><th className="num">×</th><th>{t('inventory.ignore')}</th><th /></tr></thead>
            <tbody>{map.items.map((x, i) => (
              <tr key={x.key} className={x.status === 'unmapped' && !x.dirty ? 'flag-short' : ''}>
                <td>{x.item}</td><td className="num">{num(x.qty)}</td>
                <td><select className="input sm" disabled={x.ignore} value={x.recipeId || ''} onChange={(e) => setItem(i, { recipeId: e.target.value || null })} aria-label={t('inventory.recipe')}>
                  <option value="">{t('inventory.pickRecipe')}</option>
                  {map.recipes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select></td>
                <td className="num"><input className="input sm qty" value={x.multiplier} onChange={(e) => setItem(i, { multiplier: Number(e.target.value) || 1 })} aria-label="×" /></td>
                <td><input type="checkbox" checked={x.ignore} onChange={(e) => setItem(i, { ignore: e.target.checked })} aria-label={t('inventory.ignore')} /></td>
                <td><span className={`badge ${x.status === 'unmapped' ? 'warn' : x.status === 'auto' ? 'brand' : x.status === 'ignored' ? '' : 'ok'}`}>{t(`inventory.map_${x.dirty ? 'changed' : x.status}`)}</span></td>
              </tr>))}</tbody>
          </table></div>
        ) : <div className="card-pad muted">{t('inventory.noSalesYet')}</div>}
        {map?.modifierRules?.length > 0 && <div className="card-pad small muted">{t('inventory.modifierRules', { rules: map.modifierRules.map((r) => `“${r.match}” ×${r.multiplier}`).join(', ') })}</div>}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- shopping list

function Shopping() {
  const t = useT();
  const { call, toast } = useApp();
  const [list, reload] = useLoad('inventory.shopping.get');
  const [orders, reloadOrders] = useLoad('inventory.orders.list');
  const [vendors] = useLoad('inventory.vendors.list');
  const [cases, setCases] = useState({}); // `${vendor}|${productId}` → cases
  const qty = (v, l) => cases[`${v.vendorId}|${l.productId}`] ?? l.cases;
  const approve = async (v) => {
    try {
      const o = await call('inventory.orders.approve', { vendorId: v.vendorId, lines: v.lines.map((l) => ({ productId: l.productId, vendorProductId: l.vendorProductId, cases: Number(qty(v, l)) || 0 })) });
      toast(t('inventory.orderApproved', { total: usd(o.totalCents) }));
      reloadOrders(); reload();
    } catch (e) { toast(e.message, 'bad'); }
  };
  const setStatus = async (o, status) => { try { await call('inventory.orders.setStatus', { id: o.id, status }); reloadOrders(); } catch (e) { toast(e.message, 'bad'); } };
  const mail = (o) => {
    const v = (vendors?.vendors || []).find((x) => x.id === o.vendorId);
    const body = [`${t('inventory.orderFor')} ${v?.accountNumber ? `(${t('inventory.account')} ${v.accountNumber})` : ''}`, '', ...o.lines.map((l) => `${l.cases} × ${l.name}${l.sku ? ` [${l.sku}]` : ''}`), '', `${t('inventory.deliveryOn')} ${o.deliveryDate || ''}`].join('\n');
    return `mailto:${encodeURIComponent(v?.email || '')}?subject=${encodeURIComponent(t('inventory.orderSubject'))}&body=${encodeURIComponent(body)}`;
  };
  if (!list) return <div className="muted">{t('common.loading')}</div>;
  return (
    <div className="inv-grid">
      <div className="row"><p className="muted grow">{t('inventory.shoppingHelp')}</p><button className="btn sm no-print" onClick={() => window.print()}><Icon name="print" />{t('inventory.print')}</button></div>
      {!list.vendors.length && <Empty icon="check" title={t('inventory.nothingToOrder')} />}
      {list.vendors.map((v) => {
        const total = v.lines.reduce((s, l) => s + (Number(qty(v, l)) || 0) * l.casePriceCents, 0);
        const below = v.minimumCents > 0 && total < v.minimumCents;
        return (
          <section key={v.vendorId || 'none'} className="card inv-vendor">
            <div className="card-head"><b>{v.vendorName || t('inventory.noVendor')}</b>
              <span className="small muted">{v.orderDate && t('inventory.orderBy', { order: v.orderDate, delivery: v.deliveryDate })}</span><span className="grow" />
              <b>{usd(total)}</b>{below && <span className="badge warn">{t('inventory.belowMinimum', { min: usd(v.minimumCents) })}</span>}</div>
            <div className="table-wrap"><table className="table inv-table">
              <thead><tr><th>{t('inventory.product')}</th><th className="num">{t('inventory.onHand')}</th><th className="num">{t('inventory.par')}</th><th className="num">{t('inventory.perDay')}</th><th className="num">{t('inventory.cases')}</th><th className="num">{t('inventory.casePrice')}</th><th className="num">{t('inventory.cost')}</th></tr></thead>
              <tbody>{v.lines.map((l) => (
                <tr key={l.productId}><td>{l.name} <span className="small muted">{l.pack || l.size}</span>{!l.counted && <span className="badge warn">{t('inventory.notCountedYet')}</span>}{l.onOrderUnits > 0 && <span className="badge brand">{t('inventory.onOrder', { n: num(l.onOrderUnits) })}</span>}</td>
                  <td className="num">{num(l.onHandUnits)}</td><td className="num">{num(l.parUnits)}</td><td className="num">{num(l.dailyUnits)}</td>
                  <td className="num"><input className="input sm qty" inputMode="numeric" value={qty(v, l)} onChange={(e) => setCases({ ...cases, [`${v.vendorId}|${l.productId}`]: e.target.value.replace(/\D/g, '') })} aria-label={`${t('inventory.cases')} ${l.name}`} /></td>
                  <td className="num">{usd(l.casePriceCents)}</td><td className="num">{usd((Number(qty(v, l)) || 0) * l.casePriceCents)}</td></tr>))}</tbody>
            </table></div>
            {v.vendorId && <div className="row end card-pad no-print"><button className="btn primary" onClick={() => approve(v)}><Icon name="check" />{t('inventory.approveOrder')}</button></div>}
          </section>
        );
      })}
      <section className="card">
        <div className="card-head"><b>{t('inventory.orders')}</b></div>
        {orders?.orders?.length ? <ul className="inv-rows">{orders.orders.map((o) => (
          <li key={o.id}><span>{o.vendorName} · {usd(o.totalCents)} <span className={`badge ${o.status === 'received' ? 'ok' : o.status === 'canceled' ? '' : 'brand'}`}>{t(`inventory.status_${o.status}`)}</span></span>
            <span className="row">
              {o.status === 'approved' && <><a className="btn sm" href={mail(o)}>{t('inventory.emailRep')}</a><button className="btn sm" onClick={() => setStatus(o, 'sent')}>{t('inventory.markSent')}</button></>}
              {['approved', 'sent'].includes(o.status) && <button className="btn sm ghost" onClick={() => setStatus(o, 'canceled')}>{t('inventory.cancelOrder')}</button>}
            </span></li>
        ))}</ul> : <div className="card-pad muted">{t('inventory.noOrders')}</div>}
        <div className="card-pad help">{t('inventory.neverSent')}</div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- vendors & prices

function Vendors() {
  const t = useT();
  const { call, toast } = useApp();
  const [list, reload] = useLoad('inventory.vendors.list');
  const [vps, reloadVps] = useLoad('inventory.vendorProducts.list');
  const [prices, reloadPrices] = useLoad('inventory.prices.list', { days: 90 });
  const [cfg, reloadCfg] = useLoad('inventory.config.get');
  const [edit, setEdit] = useState(null);
  const [editVp, setEditVp] = useState(null);
  const [catalog, setCatalog] = useState([]);
  useEffect(() => { call('products.list').then((r) => setCatalog(r.products)).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => { try { await call('inventory.vendors.save', edit); setEdit(null); reload(); } catch (e) { toast(e.message, 'bad'); } };
  const saveVp = async () => {
    try { const r = await call('inventory.vendorProducts.save', editVp); if (r.priceAlert) toast(t('inventory.priceAlertToast', { pct: r.changePct }), 'warn'); setEditVp(null); reloadVps(); reloadPrices(); } catch (e) { toast(e.message, 'bad'); }
  };
  const saveCfg = async (patch) => { try { await call('inventory.config.save', patch); reloadCfg(); reloadPrices(); toast(t('inventory.saved')); } catch (e) { toast(e.message, 'bad'); } };
  const dayName = (d) => t(`inventory.dow_${d}`);
  return (
    <div className="inv-grid">
      <section className="card">
        <div className="card-head"><b>{t('inventory.priceChanges')}</b><span className="small muted">{t('inventory.threshold', { pct: prices?.threshold ?? 3 })}</span></div>
        {prices?.changes?.length ? <ul className="inv-rows">{prices.changes.map((p) => (
          <li key={p.id}><span>{p.productName} <span className="small muted">· {p.vendorName} · {p.date}</span></span><span className={`badge ${p.changePct > 0 ? 'bad' : 'ok'}`}>{p.changePct > 0 ? '+' : ''}{p.changePct}% · {usd(p.prevUnitPriceCents)} → {usd(p.unitPriceCents)}</span></li>
        ))}</ul> : <div className="card-pad muted">{t('inventory.noPriceChanges')}</div>}
      </section>
      <section className="card">
        <div className="card-head"><b>{t('inventory.vendors')}</b><span className="grow" /><button className="btn sm" onClick={() => setEdit({ name: '', orderDays: [], deliveryDays: [], leadDays: 1 })}><Icon name="plus" />{t('inventory.addVendor')}</button></div>
        {list?.vendors?.length ? <ul className="inv-rows">{list.vendors.map((v) => (
          <li key={v.id}><span><b>{v.name}</b> <span className="small muted">{[v.rep, v.phone, v.email].filter(Boolean).join(' · ')}</span><br />
            <span className="small muted">{t('inventory.orderDeliver', { order: v.orderDays.map(dayName).join(', ') || '—', deliver: v.deliveryDays.map(dayName).join(', ') || '—', min: usd(v.minimumCents), n: v.products })}</span></span>
            <button className="btn sm ghost" onClick={() => setEdit({ ...v, minimum: (v.minimumCents / 100).toFixed(2) })}><Icon name="edit" /></button></li>
        ))}</ul> : <div className="card-pad muted">{t('inventory.noVendors')}</div>}
      </section>
      <section className="card">
        <div className="card-head"><b>{t('inventory.vendorProducts')}</b><span className="grow" />{list?.vendors?.length > 0 && <button className="btn sm" onClick={() => setEditVp({ vendorId: list.vendors[0].id, productId: '', sku: '', pack: '', casePrice: '' })}><Icon name="plus" />{t('inventory.addVendorProduct')}</button>}</div>
        {vps?.items?.length ? <div className="table-wrap"><table className="table inv-table">
          <thead><tr><th>{t('inventory.product')}</th><th>{t('inventory.vendor')}</th><th>SKU</th><th>{t('inventory.pack')}</th><th className="num">{t('inventory.casePrice')}</th><th className="num">{t('inventory.unitPrice')}</th><th /></tr></thead>
          <tbody>{vps.items.map((x) => (
            <tr key={x.id}><td>{x.productName || x.description}</td><td>{x.vendorName}</td><td>{x.sku}</td><td>{x.pack || x.packQty}</td><td className="num">{usd(x.casePriceCents)}</td><td className="num">{usd(x.unitPriceCents)}</td>
              <td><button className="btn sm ghost" onClick={() => setEditVp({ id: x.id, vendorId: x.vendorId, productId: x.productId, sku: x.sku, pack: x.pack, casePrice: x.casePriceCents == null ? '' : (x.casePriceCents / 100).toFixed(2) })}><Icon name="edit" /></button></td></tr>))}</tbody>
        </table></div> : <div className="card-pad muted">{t('inventory.noVendorProducts')}</div>}
      </section>
      {cfg && (
        <section className="card card-pad">
          <h3>{t('inventory.settings')}</h3>
          <div className="row wrap">
            <Field label={t('inventory.priceAlertPct')} help={t('inventory.priceAlertHelp')}><input className="input sm" type="number" step="0.5" min="0" defaultValue={cfg.config.priceAlertPct} onBlur={(e) => saveCfg({ priceAlertPct: Number(e.target.value) })} /></Field>
            <Field label={t('inventory.liquorTarget')} help={t('inventory.liquorTargetHelp')}><input className="input sm" type="number" step="0.5" min="1" defaultValue={cfg.config.liquorTargetPct} onBlur={(e) => saveCfg({ liquorTargetPct: Number(e.target.value) })} /></Field>
          </div>
        </section>
      )}
      {edit && (
        <Modal title={edit.id ? t('inventory.editVendor') : t('inventory.addVendor')} onClose={() => setEdit(null)} footer={<><button className="btn ghost" onClick={() => setEdit(null)}>{t('common.cancel')}</button><button className="btn primary" onClick={save}>{t('common.save')}</button></>}>
          <div className="grid2">
            {['name', 'rep', 'phone', 'email', 'accountNumber', 'minimum'].map((k) => (
              <Field key={k} label={t(`inventory.v_${k}`)}><input className="input" value={edit[k] ?? ''} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></Field>
            ))}
            <Field label={t('inventory.v_leadDays')}><input className="input" type="number" min="0" value={edit.leadDays ?? 1} onChange={(e) => setEdit({ ...edit, leadDays: Number(e.target.value) })} /></Field>
          </div>
          {['orderDays', 'deliveryDays'].map((k) => (
            <Field key={k} label={t(`inventory.v_${k}`)}><div className="row wrap">{DOW.map((d) => (
              <button key={d} type="button" className={`chip ${edit[k]?.includes(d) ? 'on' : ''}`} onClick={() => setEdit({ ...edit, [k]: edit[k]?.includes(d) ? edit[k].filter((x) => x !== d) : [...(edit[k] || []), d] })}>{dayName(d)}</button>
            ))}</div></Field>
          ))}
          <Field label={t('inventory.v_notes')}><input className="input" value={edit.notes ?? ''} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></Field>
        </Modal>
      )}
      {editVp && (
        <Modal title={t('inventory.vendorProduct')} onClose={() => setEditVp(null)} footer={<><button className="btn ghost" onClick={() => setEditVp(null)}>{t('common.cancel')}</button><button className="btn primary" onClick={saveVp}>{t('common.save')}</button></>}>
          <div className="grid2">
            <Field label={t('inventory.vendor')}><select className="input" value={editVp.vendorId} onChange={(e) => setEditVp({ ...editVp, vendorId: e.target.value })}>{list.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
            <Field label={t('inventory.product')}><select className="input" value={editVp.productId || ''} onChange={(e) => setEditVp({ ...editVp, productId: e.target.value })}><option value="">—</option>{catalog.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
            <Field label="SKU"><input className="input" value={editVp.sku || ''} onChange={(e) => setEditVp({ ...editVp, sku: e.target.value })} /></Field>
            <Field label={t('inventory.pack')} help={t('inventory.packHelp')}><input className="input" value={editVp.pack || ''} onChange={(e) => setEditVp({ ...editVp, pack: e.target.value })} /></Field>
            <Field label={t('inventory.casePrice')}><input className="input" inputMode="decimal" value={editVp.casePrice ?? ''} onChange={(e) => setEditVp({ ...editVp, casePrice: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- the inventory helper

function Ask() {
  const t = useT();
  const { toast } = useApp();
  const [q, setQ] = useState('');
  const [log, setLog] = useState([]);
  const [busy, setBusy] = useState(false);
  const examples = useMemo(() => ['ex1', 'ex2', 'ex3', 'ex4'].map((k) => t(`inventory.${k}`)), [t]);
  const ask = async (question) => {
    const text = String(question || q).trim();
    if (!text) return;
    setBusy(true);
    try {
      const r = await inventoryPost('ask', { question: text });
      setLog((l) => [...l, { q: text, a: r.answer }]);
      setQ('');
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <div className="inv-grid">
      <section className="card card-pad inv-ask">
        <h3><Icon name="sparkle" size={18} /> {t('inventory.askTitle')}</h3>
        <p className="muted">{t('inventory.askHelp')}</p>
        <div className="row wrap">{examples.map((e) => <button key={e} className="chip" disabled={busy} onClick={() => ask(e)}>{e}</button>)}</div>
        {log.map((x, i) => (
          <div key={i} className="inv-qa"><div className="q"><b>{x.q}</b></div><div className="a">{x.a.split('\n').map((p, j) => <p key={j}>{p}</p>)}</div></div>
        ))}
        <form className="row" onSubmit={(e) => { e.preventDefault(); ask(); }}>
          <input className="input grow" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('inventory.askPlaceholder')} aria-label={t('inventory.askTitle')} />
          <button className="btn primary" disabled={busy || !q.trim()}>{busy ? t('inventory.thinking') : t('inventory.askButton')}</button>
        </form>
        <div className="help">{t('inventory.askPrivacy')}</div>
      </section>
    </div>
  );
}
