// Recipes (core/recipes.js): food and beverage recipes, the batch version of every cocktail, and the editor.
// Routes: #/recipes (the list: Beverage | Food, search) · #/recipes/<id> (a recipe, its batch panel) · #/recipes/new · #/recipes/study (fill-in-the-blank drills, pages/RecipeStudy.jsx).
// Everyone with Recipes reads; people with "Add and edit recipes" (managers and up by default) get New, Edit, Delete and
// Import (the smart import's wizard, target 'recipes'), and "Served at": the bars a recipe is poured at (pages/TrainingAuto.jsx,
// bars.*), on the editor, the recipe page, and Select → "Served at…" on the list for many at once. The server checks again. The batch is worked out here with the
// same code the server uses (core/recipe-batch.js), so changing the size is instant.
import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { useApp, Icon, Modal, Field, Empty } from '../ui.jsx';
import { useT, translateError } from '../i18n/index.js';
import { Photo } from './TrainingShared.jsx';
import { computeBatch, batchDefault, readLine, ouncesRecipe, UNITS, BATCH_LITERS, QUART_LITERS, fmtLiters } from '../../../core/recipe-batch.js';
import { priceText, parsePrices, BEVERAGE_SECTIONS, FOOD_SECTIONS } from '../../../core/recipe-import.js';
import { RecipeMenuSync } from './RecipeMenuSync.jsx';
import { useBars, ServedAtChips, BarBadges, Group } from './TrainingAuto.jsx';
import '../recipes.css';

const SmartImportDialog = lazy(() => import('./SmartImport.jsx'));
const RecipeStudy = lazy(() => import('./RecipeStudy.jsx'));
const go = (path = '') => { location.hash = `#/recipes${path ? `/${path}` : ''}`; };
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const sectionLabel = (t, s) => { const k = `recipes.sections.${s}`; const v = t(k); return v === k ? s : v; };
const unitLabel = (t, u) => (u ? (t(`recipes.units.${u}`) === `recipes.units.${u}` ? u : t(`recipes.units.${u}`)) : '');
const NOT_MEASURED = { top: 'top', spray: 'spray', rinse: 'rinse' };
/** "2 oz", ".5 oz", "Top", "" */
const amountText = (t, i) => (NOT_MEASURED[i.unit] && !i.amount ? unitLabel(t, i.unit) : [i.amount, unitLabel(t, i.unit)].filter(Boolean).join(' '));
const num = (n, lang) => String(n).replace('.', lang === 'es' ? ',' : '.');

export default function Recipes({ parts = [] }) {
  const sub = parts[1] || '';
  if (sub === 'new') return <RecipePage id={null} />;
  if (sub === 'study') return <Suspense fallback={<div className="help">…</div>}><RecipeStudy /></Suspense>;
  if (sub) return <RecipePage id={sub} />;
  return <RecipeList />;
}

// ---------------------------------------------------------------- the list

function RecipeList() {
  const t = useT();
  const { call, version, toast, isMgr, refresh } = useApp();
  const [data, setData] = useState(null);
  const [sending, setSending] = useState(false); // Send beverage recipes to Menu training
  const [kind, setKind] = useState(() => { try { return localStorage.getItem('sb.recipes.kind') || 'beverage'; } catch { return 'beverage'; } });
  const [q, setQ] = useState('');
  const [importing, setImporting] = useState(false);
  const [bars, reloadBars] = useBars();
  const [picking, setPicking] = useState(false); // Select mode: tick recipes, then "Served at…"
  const [picked, setPicked] = useState(() => new Set());
  const [bulk, setBulk] = useState(false);
  const togglePick = (id) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  useEffect(() => { call('recipes.list').then(setData).catch((e) => toast(translateError(e.message), 'bad')); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickKind = (k) => { setKind(k); try { localStorage.setItem('sb.recipes.kind', k); } catch { /* private mode */ } };
  const shown = useMemo(() => (data?.recipes || []).filter((r) => r.kind === kind && (!q || norm(r.name).includes(norm(q)))), [data, kind, q]);
  const groups = useMemo(() => {
    const order = data?.sections?.[kind] || [];
    const by = new Map();
    for (const r of shown) { if (!by.has(r.section)) by.set(r.section, []); by.get(r.section).push(r); }
    return [...by.entries()].sort((a, b) => (order.indexOf(a[0]) + 1 || 99) - (order.indexOf(b[0]) + 1 || 99) || a[0].localeCompare(b[0]));
  }, [shown, data, kind]);
  return (
    <div className="rcp">
      <div className="rcp-head">
        <div className="rcp-head-text">
          <h2>{t('recipes.title')}</h2>
          <div className="help">{t('recipes.intro')}</div>
        </div>
        {kind === 'beverage' && <a className="btn sm" href="#/training/study/auto/cocktails"><Icon name="cards" />{t('recipes.flashcards')}</a>}
        {kind === 'beverage' && <a className="btn sm" href="#/recipes/study"><Icon name="book" />{t('recipes.study.open')}</a>}
        {data?.canEdit && (
          <div className="rcp-head-btns">
            <button className="btn primary sm" onClick={() => go('new')}><Icon name="plus" />{t('recipes.newRecipe')}</button>
            <button className="btn sm" onClick={() => setImporting(true)}><Icon name="upload" />{t('smartImport.importRecipes')}</button>
            {isMgr && kind === 'beverage' && <button className="btn sm" onClick={() => setSending(true)}><Icon name="book" />{t('decks.syncBulk')}</button>}
            {bars?.rooms?.length > 0 && <button className={`btn sm ${picking ? 'primary' : ''}`} onClick={() => { setPicking(!picking); setPicked(new Set()); }}><Icon name="check" />{picking ? t('bars.selectDone') : t('bars.select')}</button>}
          </div>
        )}
      </div>
      <div className="rcp-bar">
        <div className="seg" role="tablist">
          {['beverage', 'food'].map((k) => <button key={k} type="button" role="tab" aria-selected={kind === k} className={kind === k ? 'on' : ''} onClick={() => pickKind(k)}>{t(`recipes.${k}`)}</button>)}
        </div>
        <input className="input rcp-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('recipes.search')} aria-label={t('recipes.search')} />
      </div>
      {picking && (
        <div className="card card-pad row wrap bt-pickbar" style={{ gap: 8, alignItems: 'center', marginBottom: 10 }}>
          <b>{t('bars.selected', { count: picked.size })}</b>
          <button className="btn sm ghost" onClick={() => setPicked(new Set(shown.map((r) => r.id)))}>{t('bars.selectAll')}</button>
          <span className="spacer" />
          <button className="btn sm primary" disabled={!picked.size} onClick={() => setBulk(true)}><Icon name="glass" />{t('bars.servedAtBulk')}</button>
        </div>
      )}
      {!data ? <div className="help">…</div> : !shown.length ? <Empty icon="book" title={q ? t('recipes.noneFound') : t('recipes.none')} /> : groups.map(([section, list]) => (
        <section key={section} className="rcp-group">
          <h3 className="rcp-group-title">{sectionLabel(t, section)}</h3>
          <div className="rcp-grid">
            {list.map((r) => (
              <button key={r.id} type="button" className={`card rcp-card ${picking && picked.has(r.id) ? 'bt-picked' : ''}`} aria-pressed={picking ? picked.has(r.id) : undefined} onClick={() => (picking ? togglePick(r.id) : go(r.id))}>
                <span className="rcp-card-top">
                  <b className="rcp-card-name">{r.mark ? <span className="rcp-mark">{r.mark}</span> : null}{r.name}</b>
                  {r.prices.length > 0 && <span className="rcp-price">{priceText(r.prices)}</span>}
                </span>
                <span className="tiny faint">{[t('recipes.nIngredients', { count: r.ingredients }), r.glass].filter(Boolean).join(' · ')}</span>
                {picking && <span className={`bt-tick ${picked.has(r.id) ? 'on' : ''}`} aria-hidden="true"><Icon name="check" size={12} /></span>}
                <BarBadges list={bars?.recipes?.[r.id]} />
              </button>
            ))}
          </div>
        </section>
      ))}
      {sending && <RecipeMenuSync onClose={() => setSending(false)} onDone={() => refresh()} />}
      {bulk && <BulkServedAt ids={[...picked]} rooms={bars?.rooms || []} onClose={(n) => { setBulk(false); if (n) { toast(t('bars.bulkDone', { count: n })); reloadBars(); setPicking(false); setPicked(new Set()); } }} />}
      {importing && <Suspense fallback={null}><SmartImportDialog target="recipes" onClose={() => setImporting(false)} /></Suspense>}
    </div>
  );
}

/** Served at… for the ticked recipes: only these bars, add them, or take them off. */
function BulkServedAt({ ids, rooms, onClose }) {
  const t = useT();
  const { call, toast } = useApp();
  const [value, setValue] = useState([]);
  const [mode, setMode] = useState('set');
  const [busy, setBusy] = useState(false);
  const apply = async () => {
    setBusy(true);
    try { await call('bars.assign', { recipeIds: ids, rooms: value, mode }); onClose(ids.length); } catch (e) { toast(translateError(e.message), 'bad'); } finally { setBusy(false); }
  };
  return (
    <Modal title={t('bars.bulkTitle', { count: ids.length })} onClose={() => onClose(0)}
      footer={<><span className="spacer" /><button className="btn" onClick={() => onClose(0)}>{t('recipes.cancel')}</button><button className="btn primary" disabled={busy || (mode !== 'set' && !value.length)} onClick={apply}><Icon name="check" />{t('bars.bulkApply')}</button></>}>
      <Group label={t('bars.bulkHow')}>
        <div className="seg" role="radiogroup">
          {['set', 'add', 'remove'].map((m) => <button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>{t(`bars.bulk${m[0].toUpperCase()}${m.slice(1)}`)}</button>)}
        </div>
      </Group>
      <Group label={t('bars.servedAt')}><ServedAtChips rooms={rooms} value={value} onChange={setValue} /></Group>
    </Modal>
  );
}

// ---------------------------------------------------------------- one recipe

function RecipePage({ id }) {
  const t = useT();
  const { call, version, toast, refresh, isMgr } = useApp();
  const [r, setR] = useState(id ? null : undefined);
  const [sending, setSending] = useState(false); // Add to / Update in Menu training
  const [editing, setEditing] = useState(!id);
  const [err, setErr] = useState('');
  const [bars, reloadBars] = useBars();
  useEffect(() => {
    if (!id) return;
    call('recipes.get', { id }).then(setR).catch((e) => setErr(translateError(e.message)));
  }, [id, version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <div className="rcp"><a className="rcp-back" href="#/recipes"><Icon name="left" size={16} />{t('recipes.back')}</a><div className="alert bad">{err}</div></div>;
  if (id && !r) return <div className="rcp"><div className="help">…</div></div>;
  const del = async () => {
    if (!window.confirm(t('recipes.deleteConfirm'))) return;
    try { await call('recipes.delete', { id: r.id }); toast(t('recipes.deleted')); refresh(); go(''); } catch (e) { toast(translateError(e.message), 'bad'); }
  };
  return (
    <div className="rcp">
      <a className="rcp-back" href="#/recipes"><Icon name="left" size={16} />{t('recipes.back')}</a>
      {r && (
        <>
          <div className="rcp-title-row">
            <div style={{ minWidth: 0, flex: '1 1 240px' }}>
              <h2 className="rcp-title">{r.mark ? <span className="rcp-mark">{r.mark}</span> : null}{r.name}</h2>
              <div className="row wrap" style={{ gap: 6 }}>
                <span className="badge">{sectionLabel(t, r.section)}</span>
                {r.prices.length > 0 && <span className="badge brand">{priceText(r.prices)}</span>}
                {r.yield && <span className="badge">{t('recipes.yield')}: {r.yield}</span>}
                <BarBadges list={bars?.recipes?.[r.id]} />
              </div>
            </div>
            {r.canEdit && (
              <div className="row wrap" style={{ gap: 6 }}>
                {isMgr && <button className="btn sm" onClick={() => setSending(true)}><Icon name="book" />{r.menuItemId ? t('decks.syncUpdate') : t('decks.syncAdd')}</button>}
                <button className="btn sm" onClick={() => setEditing(true)}><Icon name="edit" />{t('recipes.edit')}</button>
                <button className="btn sm danger" onClick={del}><Icon name="trash" />{t('recipes.delete')}</button>
              </div>
            )}
          </div>
          <div className="rcp-detail">
            <div className="rcp-main">
              <RecipeCard r={r} />
            </div>
            {r.batchable && <div className="rcp-side"><BatchPanel r={r} /></div>}
          </div>
          {!r.canEdit && <div className="tiny faint" style={{ marginTop: 10 }}>{t('recipes.readOnly')}</div>}
          {r.updatedBy?.name && <div className="tiny faint" style={{ marginTop: 4 }}>{t('recipes.updatedBy', { name: r.updatedBy.name })}</div>}
        </>
      )}
      {sending && r && <RecipeMenuSync recipeIds={[r.id]} onClose={() => setSending(false)} onDone={() => { refresh(); call('recipes.get', { id: r.id }).then(setR).catch(() => {}); }} />}
      {editing && <RecipeEditor recipe={r || null} rooms={bars?.rooms || []} servedAt={(r && bars?.recipes?.[r.id]) || []} onBarsSaved={reloadBars} onClose={() => { setEditing(false); if (!r) go(''); }} onSaved={(saved) => { setEditing(false); setR(saved); toast(t('recipes.saved')); refresh(); if (!id) go(saved.id); }} />}
    </div>
  );
}

function RecipeCard({ r }) {
  const t = useT();
  return (
    <div className="card card-pad rcp-card-body">
      {r.menuItem?.photoId && <Photo id={r.menuItem.photoId} className="rcp-photo" alt={r.menuItem.name} />}
      <h3>{t('recipes.ingredients')}</h3>
      <ul className="rcp-ings">
        {r.ingredients.map((i) => (
          <li key={i.id}>
            <span className="rcp-amt">{amountText(t, i)}</span>
            <span className="rcp-ing-name">
              {i.recipe ? <a href={`#/recipes/${i.recipe.id}`}>{i.name}</a> : i.name}
              {i.note && <span className="muted"> ({i.note})</span>}
              {i.assumedOz && <span className="badge warn rcp-flag">{t('recipes.assumedOz')}</span>}
              {r.batchable && i.inBatch && <span className="badge ok rcp-flag">{t('recipes.inBatch')}</span>}
            </span>
          </li>
        ))}
      </ul>
      {r.method.length > 0 && (<><h3>{t('recipes.method')}</h3><ol className="rcp-steps">{r.method.map((s, n) => <li key={n}>{s}</li>)}</ol></>)}
      <dl className="rcp-facts">
        {r.glass && <><dt>{t('recipes.glass')}</dt><dd>{r.glass}</dd></>}
        {r.garnish && <><dt>{t('recipes.garnish')}</dt><dd>{r.garnish}</dd></>}
        {r.notes && <><dt>{t('recipes.notes')}</dt><dd className="rcp-pre">{r.notes}</dd></>}
        {r.menuItem && <><dt>{t('recipes.menuItem')}</dt><dd>{r.menuItem.name}</dd></>}
        {r.usedIn.length > 0 && <><dt>{t('recipes.usedIn')}</dt><dd>{r.usedIn.map((x, n) => <React.Fragment key={x.id}>{n ? ', ' : ''}<a href={`#/recipes/${x.id}`}>{x.name}</a></React.Fragment>)}</dd></>}
      </dl>
    </div>
  );
}

// ---------------------------------------------------------------- the batch panel

function BatchPanel({ r }) {
  const t = useT();
  const lang = t.lang;
  const [mode, setMode] = useState('equal'); // default: each oz becomes 1 L
  const [liters, setLiters] = useState(1);
  const [custom, setCustom] = useState('');
  const [drinks, setDrinks] = useState(10);
  const quart = mode === 'liters' && custom === '' && liters === QUART_LITERS; // a quart container, filled to the top
  const size = mode === 'equal' ? { equal: true } : mode === 'drinks' ? { drinks: Math.max(1, Math.round(Number(drinks) || 1)) } : quart ? { liters, fill: true } : { liters: custom !== '' ? Number(String(custom).replace(',', '.')) || 0 : liters };
  const catOf = (pid) => r.ingredients.find((i) => i.productId === pid)?.product?.category || '';
  const b = useMemo(() => computeBatch(r, size, { productCategoryOf: catOf }), [r, mode, liters, custom, drinks]); // eslint-disable-line react-hooks/exhaustive-deps
  const print = () => {
    document.body.classList.add('rcp-printing');
    const done = () => { document.body.classList.remove('rcp-printing'); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    window.print();
    setTimeout(done, 1500);
  };
  return (
    <div className="card card-pad rcp-batch">
      <div className="rcp-batch-head">
        <h3><Icon name="glass" size={18} />{t('recipes.batch')}</h3>
        <div className="seg" role="radiogroup">
          {['equal', 'liters', 'drinks'].map((m) => <button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>{t(m === 'equal' ? 'recipes.byEqual' : m === 'liters' ? 'recipes.byLiters' : 'recipes.byDrinks')}</button>)}
        </div>
      </div>
      <div className="tiny faint">{t('recipes.batchHelp')}</div>
      {mode === 'equal' ? <div className="small rcp-sizes">{t('recipes.equalHelp')}</div> : mode === 'liters' ? (
        <div className="row wrap rcp-sizes" role="group" aria-label={t('recipes.litersLabel')}>
          {BATCH_LITERS.map((l) => <button key={l} type="button" className={`chip ${custom === '' && liters === l ? 'on' : ''}`} onClick={() => { setLiters(l); setCustom(''); }}>{fmtLiters(l, lang)}</button>)}
          <button type="button" className={`chip ${quart ? 'on' : ''}`} title={t('recipes.quartHelp')} onClick={() => { setLiters(QUART_LITERS); setCustom(''); }}>{t('recipes.quart')}</button>
          <label className="row rcp-custom"><span className="small">{t('recipes.custom')}</span>
            <input className="input sm" inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="2.5" aria-label={t('recipes.litersLabel')} /><span className="small">L</span></label>
        </div>
      ) : (
        <label className="row rcp-sizes"><span className="small">{t('recipes.drinksLabel')}</span>
          <input className="input sm" type="number" min="1" max="5000" value={drinks} onChange={(e) => setDrinks(e.target.value)} style={{ maxWidth: 100 }} /></label>
      )}
      <div className="rcp-batch-card">
        <div className="rcp-print-only"><h2>{t('recipes.printTitle', { name: r.name })}</h2></div>
        {b.empty ? <div className="alert info">{t('recipes.nothingToBatch')}</div> : (
          <>
            <div className="small muted rcp-makes">{mode !== 'drinks' ? t('recipes.makes', { count: num(b.drinks, lang) }) : t('recipes.forDrinks', { count: b.drinks })} · {fmtLiters(b.totalLiters, lang)}{quart ? ` · ${t('recipes.quartFull')}` : ''}</div>
            <table className="rcp-table">
              <thead><tr><th>{t('recipes.ingredient')}</th><th className="num">ml</th><th className="num">L</th></tr></thead>
              <tbody>
                {b.lines.map((l) => <tr key={l.name}><td>{l.name}{l.note ? <span className="muted"> ({l.note})</span> : null}<div className="tiny faint">{[l.amount, unitLabel(t, l.unit)].filter(Boolean).join(' ')}{b.mode === 'equal' ? ` → ${num(l.liters, lang)} L` : ` × ${num(b.drinks, lang)}`}</div></td><td className="num">{l.ml.toLocaleString(lang)}</td><td className="num">{num(l.liters, lang)}</td></tr>)}
              </tbody>
              <tfoot><tr><th>{t('recipes.total')}</th><th className="num">{b.totalMl.toLocaleString(lang)}</th><th className="num">{num(b.totalLiters, lang)}</th></tr></tfoot>
            </table>
            <div className="rcp-perdrink">
              <b>{t('recipes.perDrink')}:</b> {t('recipes.pour', { ml: b.perDrinkMl, oz: num(b.perDrinkOz, lang) })}{b.fresh.length ? `, ${t('recipes.thenAdd')}` : '.'}
              {b.fresh.length ? <ul>{b.fresh.map((f, n) => <li key={n}>{[amountText(t, f), f.name].filter(Boolean).join(' ')}{f.note ? ` (${f.note})` : ''}</li>)}</ul> : <div className="small muted">{t('recipes.nothingFresh')}</div>}
            </div>
            {r.glass && <div className="small rcp-print-only">{t('recipes.glass')}: {r.glass}{r.garnish ? ` · ${t('recipes.garnish')}: ${r.garnish}` : ''}</div>}
          </>
        )}
        {b.warnings.map((w, n) => <div key={n} className="small rcp-warn"><Icon name="alert" size={14} />{t(`recipes.w_${w.code}`, { name: w.name })}</div>)}
      </div>
      {!b.empty && <button type="button" className="btn sm" onClick={print}><Icon name="print" />{t('recipes.print')}</button>}
    </div>
  );
}

// ---------------------------------------------------------------- the editor

const blankIng = () => ({ id: `new_${Math.random().toString(36).slice(2, 9)}`, amount: '', unit: 'oz', name: '', note: '', recipeId: null, productId: null, batch: null });

function RecipeEditor({ recipe, rooms = [], servedAt = [], onBarsSaved, onClose, onSaved }) {
  const t = useT();
  const { call, toast } = useApp();
  const [links, setLinks] = useState(null);
  const [busy, setBusy] = useState(false);
  const [d, setD] = useState(() => ({
    name: recipe?.name || '', kind: recipe?.kind || 'beverage', section: recipe?.section || 'Cocktails', price: priceText(recipe?.prices || []), mark: recipe?.mark || '',
    glass: recipe?.glass || '', garnish: recipe?.garnish || '', notes: recipe?.notes || '', yield: recipe?.yield || '', menuItemId: recipe?.menuItemId || '',
    method: (recipe?.method || []).join('\n'),
    ingredients: recipe?.ingredients?.length ? recipe.ingredients.map(({ id, amount, unit, name, note, recipeId, productId, batch }) => ({ id, amount, unit, name, note, recipeId, productId, batch })) : [blankIng(), blankIng()],
  }));
  const [open, setOpen] = useState(null); // the ingredient whose links are showing
  const [served, setServed] = useState(servedAt);
  useEffect(() => { call('recipes.links').then(setLinks).catch(() => setLinks({ menuItems: [], products: [], recipes: [], units: UNITS })); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k, v) => setD((x) => ({ ...x, [k]: v }));
  const setIng = (i, patch) => setD((x) => ({ ...x, ingredients: x.ingredients.map((g, n) => (n === i ? { ...g, ...patch } : g)) }));
  const builtIn = d.kind === 'food' ? FOOD_SECTIONS : BEVERAGE_SECTIONS;
  const customSection = !builtIn.includes(d.section);
  const ounces = ouncesRecipe(d.ingredients);
  const catOf = (pid) => links?.products.find((p) => p.id === pid)?.category || '';
  const save = async () => {
    if (!d.name.trim()) { toast(t('recipes.nameNeeded'), 'bad'); return; }
    setBusy(true);
    try {
      const out = await call('recipes.save', {
        ...(recipe ? { id: recipe.id } : {}), name: d.name, kind: d.kind, section: d.section, prices: parsePrices(d.price), mark: d.mark, glass: d.glass, garnish: d.garnish,
        notes: d.notes, yield: d.yield, menuItemId: d.menuItemId || null, method: d.method.split('\n'),
        ingredients: d.ingredients.filter((g) => g.name.trim()).map((g) => ({ ...g, id: String(g.id).startsWith('new_') ? undefined : g.id })),
      });
      // "Served at" is its own RPC (bars.assign keeps the linked menu item in step); only when it changed.
      if (rooms.length && JSON.stringify(served) !== JSON.stringify(servedAt)) { await call('bars.assign', { recipeIds: [out.id], rooms: served, mode: 'set' }); onBarsSaved?.(); }
      onSaved(out);
    } catch (e) { toast(translateError(e.message), 'bad'); } finally { setBusy(false); }
  };
  const footer = (<><span className="spacer" /><button className="btn" onClick={onClose}>{t('recipes.cancel')}</button><button className="btn primary" disabled={busy} onClick={save}><Icon name="check" />{t('recipes.save')}</button></>);
  return (
    <Modal wide title={recipe ? t('recipes.editTitle', { name: recipe.name }) : t('recipes.newTitle')} onClose={onClose} footer={footer}>
      <div className="rcp-form">
        <div className="rcp-form-row">
          <Field label={t('recipes.name')}><input className="input" value={d.name} onChange={(e) => set('name', e.target.value)} maxLength={80} autoFocus /></Field>
          <Field label={t('recipes.kind')}>
            <div className="seg" role="radiogroup">
              {['beverage', 'food'].map((k) => <button key={k} type="button" role="radio" aria-checked={d.kind === k} className={d.kind === k ? 'on' : ''} onClick={() => setD((x) => ({ ...x, kind: k, section: (k === 'food' ? FOOD_SECTIONS : BEVERAGE_SECTIONS).includes(x.section) ? x.section : k === 'food' ? 'Dishes' : 'Cocktails' }))}>{t(`recipes.${k}`)}</button>)}
            </div>
          </Field>
        </div>
        <div className="rcp-form-row">
          <Field label={t('recipes.section')}>
            <select className="input" value={customSection ? '__custom' : d.section} onChange={(e) => set('section', e.target.value === '__custom' ? '' : e.target.value)}>
              {builtIn.map((s) => <option key={s} value={s}>{sectionLabel(t, s)}</option>)}
              <option value="__custom">{t('recipes.custom')}…</option>
            </select>
            {customSection && <input className="input" style={{ marginTop: 6 }} value={d.section} onChange={(e) => set('section', e.target.value)} maxLength={40} aria-label={t('recipes.section')} />}
          </Field>
          <Field label={t('recipes.prices')} help={t('recipes.pricesHelp')}><input className="input" value={d.price} onChange={(e) => set('price', e.target.value)} placeholder="$14/$26" inputMode="decimal" /></Field>
        </div>

        <h3 className="rcp-form-h">{t('recipes.ingredients')}</h3>
        <div className="rcp-ing-rows">
          {d.ingredients.map((g, i) => {
            const line = readLine(g, { ounces, productCategory: catOf(g.productId) });
            const def = batchDefault(g.name, catOf(g.productId));
            const checked = typeof g.batch === 'boolean' ? g.batch : line.include && line.ml != null;
            return (
              <div key={g.id} className="rcp-ing-row">
                <input className="input sm rcp-in-amt" value={g.amount} onChange={(e) => setIng(i, { amount: e.target.value })} placeholder="1 1/2" aria-label={t('recipes.amount')} />
                <select className="input sm rcp-in-unit" value={g.unit} onChange={(e) => setIng(i, { unit: e.target.value })} aria-label={t('recipes.unit')}>
                  <option value="">{t('recipes.noUnit')}</option>
                  {(links?.units || UNITS).map((u) => <option key={u} value={u}>{unitLabel(t, u)}</option>)}
                  {g.unit && !UNITS.includes(g.unit) && <option value={g.unit}>{g.unit}</option>}
                </select>
                <input className="input sm rcp-in-name" value={g.name} onChange={(e) => setIng(i, { name: e.target.value })} placeholder={t('recipes.ingredient')} aria-label={t('recipes.ingredient')} maxLength={80} />
                <input className="input sm rcp-in-note" value={g.note} onChange={(e) => setIng(i, { note: e.target.value })} placeholder={t('recipes.notePlaceholder')} aria-label={t('recipes.note')} maxLength={80} />
                {d.kind === 'beverage' && (
                  <label className="check small rcp-in-batch" title={t(`recipes.why_${typeof g.batch === 'boolean' ? 'override' : line.why}`)}>
                    <input type="checkbox" checked={checked} onChange={(e) => setIng(i, { batch: e.target.checked === (def.include && (line.ml != null || line.qty == null)) ? null : e.target.checked })} />
                    {t('recipes.inBatch')}{g.batch == null && <span className="tiny faint"> ({t('recipes.batchAuto')})</span>}
                  </label>
                )}
                <span className="rcp-in-btns">
                  <button type="button" className={`btn ghost sm icon ${g.recipeId || g.productId ? 'on' : ''}`} aria-expanded={open === g.id} title={`${t('recipes.linkRecipe')} / ${t('recipes.linkProduct')}`} onClick={() => setOpen(open === g.id ? null : g.id)}><Icon name="link" size={15} /></button>
                  {i > 0 && <button type="button" className="btn ghost sm icon" title={t('recipes.moveUp')} aria-label={t('recipes.moveUp')} onClick={() => setD((x) => { const a = [...x.ingredients]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; return { ...x, ingredients: a }; })}><Icon name="up" size={15} /></button>}
                  <button type="button" className="btn ghost sm icon" title={t('recipes.removeIngredient')} aria-label={t('recipes.removeIngredient')} onClick={() => setD((x) => ({ ...x, ingredients: x.ingredients.filter((_, n) => n !== i) }))}><Icon name="x" size={15} /></button>
                </span>
                {open === g.id && (
                  <div className="rcp-in-links">
                    <label className="small">{t('recipes.linkRecipe')}
                      <select className="input sm" value={g.recipeId || ''} onChange={(e) => setIng(i, { recipeId: e.target.value || null })}>
                        <option value="">{t('recipes.none')}</option>
                        {(links?.recipes || []).filter((x) => x.id !== recipe?.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </select></label>
                    <label className="small">{t('recipes.linkProduct')}
                      <select className="input sm" value={g.productId || ''} onChange={(e) => setIng(i, { productId: e.target.value || null })}>
                        <option value="">{t('recipes.none')}</option>
                        {(links?.products || []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </select></label>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <button type="button" className="btn sm" onClick={() => setD((x) => ({ ...x, ingredients: [...x.ingredients, blankIng()] }))}><Icon name="plus" />{t('recipes.addIngredient')}</button>

        <Field label={t('recipes.method')} help={t('recipes.methodHelp')}><textarea className="input" rows={4} value={d.method} onChange={(e) => set('method', e.target.value)} /></Field>
        <div className="rcp-form-row">
          <Field label={t('recipes.glass')}><input className="input" value={d.glass} onChange={(e) => set('glass', e.target.value)} maxLength={80} /></Field>
          <Field label={t('recipes.garnish')}><input className="input" value={d.garnish} onChange={(e) => set('garnish', e.target.value)} maxLength={120} /></Field>
        </div>
        {rooms.length > 0 && <Group label={t('bars.servedAt')}><ServedAtChips rooms={rooms} value={served} onChange={setServed} /></Group>}
        <Field label={t('recipes.notes')}><textarea className="input" rows={2} value={d.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
        <div className="rcp-form-row">
          <Field label={t('recipes.yield')}><input className="input" value={d.yield} onChange={(e) => set('yield', e.target.value)} maxLength={60} /></Field>
          <Field label={t('recipes.menuLink')}>
            <select className="input" value={d.menuItemId} onChange={(e) => set('menuItemId', e.target.value)}>
              <option value="">{t('recipes.noMenuLink')}</option>
              {(links?.menuItems || []).map((m) => <option key={m.id} value={m.id}>{m.name}{m.category ? ` · ${m.category}` : ''}</option>)}
            </select>
          </Field>
        </div>
      </div>
    </Modal>
  );
}
