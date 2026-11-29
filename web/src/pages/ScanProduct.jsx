// Scan to add: point the camera at a bottle's barcode (or type the digits), and the product comes back from the
// library (it's here already: open it) or from the barcode databases (server/upc/), as a form ready to save with its
// name, brand, category, size and picture. The camera uses the browser's BarcodeDetector where there is one (Chrome,
// Android) and otherwise ZXing, loaded only when the camera opens so it never weighs on the rest of the app.
// The picture is shown from our server (/api/stock/upc-image/<code>), never from the provider's site.
import React, { useEffect, useRef, useState } from 'react';
import { useApp, Icon, Modal, Field } from '../ui.jsx';
import { IS_DEMO } from '../api.js';
import { useT } from '../i18n/index.js';
import { validUpc } from '../../../core/upc.js';
import { ProductPhoto } from './Stock.jsx';

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
const catName = (cats, id, lang) => { const c = (cats || []).find((x) => x.id === id); return c ? (lang === 'es' ? c.nameEs || c.name : c.name) : ''; };

/** The camera, reading barcodes until one is a real UPC/EAN: onCode(digits). state: starting | on | denied | none. */
function Camera({ onCode }) {
  const t = useT();
  const video = useRef(null);
  const [state, setState] = useState('starting');
  const said = useRef(onCode);
  said.current = onCode;
  useEffect(() => {
    let stopped = false;
    let stream = null;
    let controls = null;
    let timer = null;
    const done = (code) => { if (stopped) return; stopped = true; said.current(String(code).replace(/\D/g, '')); };
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) { setState('none'); return; }
      try {
        const formats = typeof window.BarcodeDetector === 'function' ? (await window.BarcodeDetector.getSupportedFormats?.()) || [] : [];
        const want = FORMATS.filter((f) => formats.includes(f));
        if (want.length) {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
          if (stopped) return;
          video.current.srcObject = stream;
          await video.current.play().catch(() => {});
          setState('on');
          const detector = new window.BarcodeDetector({ formats: want });
          const tick = async () => {
            if (stopped) return;
            try {
              const found = await detector.detect(video.current);
              const hit = found.find((b) => validUpc(b.rawValue));
              if (hit) return done(hit.rawValue);
            } catch { /* a frame that wasn't ready */ }
            timer = setTimeout(tick, 180);
          };
          tick();
          return;
        }
        // No BarcodeDetector (Safari, Firefox, desktop): ZXing, loaded now.
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([import('@zxing/browser'), import('@zxing/library')]);
        if (stopped) return;
        const hints = new Map([[DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E]]]);
        const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 150 });
        controls = await reader.decodeFromConstraints({ video: { facingMode: { ideal: 'environment' } }, audio: false }, video.current, (res) => {
          const text = res?.getText?.();
          if (text && validUpc(text)) done(text);
        });
        if (stopped) controls.stop(); else setState('on');
      } catch (e) {
        setState(e?.name === 'NotAllowedError' || e?.name === 'SecurityError' ? 'denied' : 'none');
      }
    })();
    return () => { stopped = true; clearTimeout(timer); try { controls?.stop(); } catch { /* gone */ } stream?.getTracks().forEach((x) => x.stop()); };
  }, []);
  return (
    <div className="scan-cam" data-state={state}>
      <video ref={video} muted playsInline autoPlay />
      {state === 'on' && <div className="scan-aim" aria-hidden="true" />}
      {state !== 'on' && <div className="scan-msg" role="status">{t(`scan.cam_${state}`)}</div>}
    </div>
  );
}

/**
 * The whole flow in a dialog. cat: products.list (categories, units). onOpen(product): it's in the library (open it);
 * onAdded(product): just added. start: digits to look up at once (typed in the library's search).
 */
export function ScanDialog({ cat, onClose, onOpen, onAdded, start = '' }) {
  const t = useT();
  const { call, toast } = useApp();
  const [code, setCode] = useState(start);
  const [camera, setCamera] = useState(!start && !IS_DEMO);
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState(null); // products.lookupUpc's answer (or { code, failed } when the lookup couldn't run)
  const [f, setF] = useState(null);
  const ok = validUpc(code);

  const look = async (raw) => {
    const digits = String(raw || '').replace(/\D/g, '');
    setCode(digits);
    if (!validUpc(digits)) { toast(t('scan.badCode'), 'bad'); return; }
    setCamera(false);
    setBusy(true);
    try {
      const out = await call('products.lookupUpc', { code: digits });
      setR(out);
      const p = out.product;
      setF({ name: p?.name || '', brand: p?.brand || '', category: p?.libraryCategory || '', size: p?.size || '', unit: 'bottle', supplier: '', location: '', useImage: !!p?.imageUrl });
    } catch (e) {
      toast(e.message, 'bad');
      setR({ code: digits, found: false, failed: e.message });
      setF({ name: '', brand: '', category: '', size: '', unit: 'bottle', supplier: '', location: '', useImage: false });
    } finally { setBusy(false); }
  };
  useEffect(() => { if (start && validUpc(start)) look(start); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (attachTo) => {
    setBusy(true);
    try {
      const out = await call('products.addFromScan', attachTo ? { code: r.code, attachTo } : { code: r.code, ...f });
      if (out.created) toast(t('scan.added', { name: out.product.name }));
      else toast(t(out.attached ? 'scan.attached' : 'scan.alreadyThere', { name: out.product.name }));
      (out.created ? onAdded : onOpen)(out.product);
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  const again = () => { setR(null); setF(null); setCode(''); setCamera(!IS_DEMO); };
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const mine = r?.existing && r.existingBy === 'upc' ? r.existing : null;

  let footer = <button className="btn" onClick={onClose}>{t('common.cancel')}</button>;
  if (r && !mine) footer = <><button className="btn" onClick={again}>{t('scan.another')}</button><button className="btn primary" disabled={busy || !f?.name.trim()} onClick={() => save()}>{t('scan.save')}</button></>;
  if (mine) footer = <><button className="btn" onClick={again}>{t('scan.another')}</button><button className="btn primary" onClick={() => onOpen(mine)}>{t('scan.openIt')}</button></>;

  return (
    <Modal title={t('scan.title')} sub={r ? t('scan.code', { code: r.code }) : t('scan.sub')} onClose={onClose} footer={footer}>
      {!r && (
        <div className="col" style={{ gap: 12 }}>
          {camera ? <Camera onCode={look} /> : (
            <button type="button" className="btn" onClick={() => setCamera(true)} disabled={busy}><Icon name="camera" />{t('scan.useCamera')}</button>
          )}
          <form className="scan-type" onSubmit={(e) => { e.preventDefault(); look(code); }}>
            <input className="input" inputMode="numeric" autoComplete="off" maxLength={18} value={code} placeholder={t('scan.typePh')} aria-label={t('scan.type')}
              onChange={(e) => setCode(e.target.value.replace(/[^\d\s-]/g, ''))} data-testid="scan-code" />
            <button className="btn primary" type="submit" disabled={busy || !ok}><Icon name="search" />{busy ? t('scan.looking') : t('scan.lookUp')}</button>
          </form>
          <div className="help">{t('scan.typeHelp')}</div>
        </div>
      )}
      {mine && (
        <div className="scan-found" role="status">
          <ProductPhoto product={mine} className="stk-thumb" />
          <span className="scan-found-text"><b>{t('scan.inLibrary')}</b><span>{mine.name}</span>
            <span className="small muted">{[mine.size, catName(cat?.categories, mine.category, t.lang), mine.location].filter(Boolean).join(' · ')}</span></span>
        </div>
      )}
      {r && !mine && f && (
        <div className="scan-form">
          <div className={`alert ${r.found ? 'ok' : 'info'}`} role="status" style={{ marginBottom: 10 }}>
            <Icon name={r.found ? 'check' : 'alert'} size={16} />
            <div>{r.found ? t('scan.found', { source: t(`scan.src_${r.source}`) }) : r.failed ? t('scan.failed') : r.needsLookup ? t('scan.demo') : t('scan.notFound')}</div>
          </div>
          {r.existing && r.existingBy === 'name' && (
            <div className="stk-dups">
              <div className="small"><b>{t('scan.isItThis')}</b></div>
              <div className="stk-dup">
                <ProductPhoto product={r.existing} className="stk-thumb" />
                <span className="stk-result-text"><b>{r.existing.name}</b><span className="tiny faint">{[r.existing.size, r.existing.location].filter(Boolean).join(' · ')}</span></span>
                <button type="button" className="btn sm primary" disabled={busy} onClick={() => save(r.existing.id)}>{t('scan.useThis')}</button>
              </div>
            </div>
          )}
          {r.product?.imageUrl && (
            <div className="field">
              <span>{t('stock.photo')}</span>
              <label className="scan-pic">
                <img src={`/api/stock/upc-image/${encodeURIComponent(r.code)}`} alt="" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
                <span><input type="checkbox" checked={f.useImage} onChange={set('useImage')} /> {t('scan.usePicture')}</span>
              </label>
            </div>
          )}
          <Field label={t('stock.productName')}><input className="input" value={f.name} maxLength={80} onChange={set('name')} data-testid="scan-name" /></Field>
          <div className="stk-two">
            <Field label={t('scan.brand')}><input className="input" value={f.brand} maxLength={80} onChange={set('brand')} /></Field>
            <Field label={t('stock.category')}>
              <select className="input" value={f.category} onChange={set('category')} data-testid="scan-category">
                <option value="">{t('stock.pickCategory')}</option>
                {(cat?.categories || []).map((c) => <option key={c.id} value={c.id}>{catName(cat.categories, c.id, t.lang)}</option>)}
              </select>
            </Field>
          </div>
          <div className="stk-two">
            <Field label={t('stock.size')}><input className="input" value={f.size} maxLength={30} placeholder={t('stock.sizePh')} onChange={set('size')} /></Field>
            <Field label={t('stock.unit')}>
              <select className="input" value={f.unit} onChange={set('unit')}>
                <option value="">—</option>
                {(cat?.units || []).map((u) => <option key={u.id} value={u.id}>{u[t.lang === 'es' ? 'es' : 'en']}</option>)}
              </select>
            </Field>
          </div>
          <div className="stk-two">
            <Field label={t('scan.supplier')}><input className="input" value={f.supplier} maxLength={80} onChange={set('supplier')} /></Field>
            <Field label={t('stock.location')}><input className="input" value={f.location} maxLength={80} placeholder={t('stock.locationPh')} onChange={set('location')} /></Field>
          </div>
          {r.product?.abv ? <div className="help">{t('scan.abv', { abv: r.product.abv })}</div> : null}
          {Number.isFinite(r.remainingToday) && r.remainingToday < 25 ? <div className="help">{t('scan.left', { count: r.remainingToday })}</div> : null}
        </div>
      )}
    </Modal>
  );
}

/** "Scan" button that opens the flow. */
export function ScanButton({ cat, onOpen, onAdded, className = 'btn' }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}><Icon name="barcode" />{t('scan.button')}</button>
      {open && <ScanDialog cat={cat} onClose={() => setOpen(false)} onOpen={(p) => { setOpen(false); onOpen?.(p); }} onAdded={(p) => { setOpen(false); onAdded?.(p); }} />}
    </>
  );
}
