// Menu training → Study: four ways to learn the menu, each for one menu section or all of them.
//   Flashcards      one item per card (its section and n/total); the front is the name (or the photo), and the back
//                   shows the field picked: description, how to describe it to a guest, memory cues (key ingredients),
//                   price, allergens or dietary notes. "Need practice" / "I know it ✓" / "Skip".
//   Review          only the cards marked "Need practice" or missed in a quiz; "I know it" takes them out.
//   Guest practice  "A guest asks: Can you tell me about the …?"; the answer is everything about the item.
//   Ingredients     front: the name; back: its ingredients (its linked recipe's, else its key ingredients: decks.ingredients).
//   What's in it?   front: an ingredient (or two); back: the items that have it (pages/TrainingDecks.jsx WhatsInDeck).
//   Allergens       the menu with every item's allergens and dietary notes, searchable.
// At the top: the bar chips (All bars, each bar; pages/TrainingAuto.jsx), which filter every mode and the auto decks.
// Above the modes: the auto decks (Food, Cocktails, Mocktails, per bar) and the flashcard decks for me (core/decks.js; a deck opens at #/training/study/deck/<id>).
// Marks are kept per person on the server (training.flashcards.*, core/training.js). Routes: #/training/study[/<mode>].
// Words are in web/src/i18n/en-flashcards.js and es-flashcards.js.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useApp, Icon, Empty } from '../ui.jsx';
import { useT as useI18nT, translateError } from '../i18n/index.js';
import { dietaryLabel, priceText, reviewDeck } from '../../../core/training.js';
import { Photo, TIcon, useLang, useT as useTrainingT } from './TrainingShared.jsx';
import { useMenu } from './TrainingMenu.jsx';
import { DeckShelf, WhatsInDeck } from './TrainingDecks.jsx';
import { AutoDeckShelf, BarChips, useBars, useBarChoice, servedAtBar } from './TrainingAuto.jsx';

export const STUDY_MODES = ['cards', 'review', 'guest', 'ingredients', 'whatsin', 'allergens'];
export const FIELDS = ['description', 'selling', 'cues', 'ingredients', 'price', 'allergens', 'dietary', 'photo'];

/** Every item's ingredient list for the ingredient decks (decks.ingredients): { byItem: Map(itemId → row), whatsIn, marks }. */
export function useIngredients() {
  const { call, version } = useApp();
  const [data, setData] = useState(null);
  const load = () => call('decks.ingredients').then((d) => setData({ ...d, byItem: new Map(d.items.map((x) => [x.itemId, x])) })).catch(() => setData({ items: [], whatsIn: [], marks: {}, byItem: new Map() }));
  useEffect(() => { load(); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  return [data, setData];
}
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const remember = (k, v) => { try { localStorage.setItem(`sb_study_${k}`, v); } catch { /* private window */ } };
const recall = (k, ok, dflt) => { try { const v = localStorage.getItem(`sb_study_${k}`); return ok(v) ? v : dflt; } catch { return dflt; } };

export function StudyHub({ mode: asked }) {
  const { call, toast } = useApp();
  const t = useI18nT();
  const [allMenu] = useMenu();
  const [bars] = useBars();
  const [bar, setBar] = useBarChoice(bars?.bars);
  // The bar filter: menu items served at that bar (nothing ticked: every bar).
  const menu = useMemo(() => (allMenu && bar && bars ? { ...allMenu, items: allMenu.items.filter((it) => servedAtBar(bars.items[it.id] || [], bar)) } : allMenu), [allMenu, bar, bars]);
  const { loading } = useTrainingT();
  const mode = STUDY_MODES.includes(asked) ? asked : 'cards';
  const [progress, setProgress] = useState(null);
  const [ing, setIng] = useIngredients();
  const [cat, setCat] = useState('');
  const [field, setFieldState] = useState(() => recall('field', (v) => FIELDS.includes(v), 'description'));
  const setField = (v) => { setFieldState(v); remember('field', v); };
  useEffect(() => { call('training.flashcards.get').then(setProgress).catch(() => {}); }, []);

  async function mark(itemId, status) {
    // Show it at once; the server's answer (with the quiz score) replaces it.
    setProgress((p) => p && {
      ...p,
      mastered: status === 'mastered' ? [...p.mastered.filter((x) => x !== itemId), itemId] : p.mastered.filter((x) => x !== itemId),
      practice: status === 'practice' ? [...p.practice.filter((x) => x !== itemId), itemId] : p.practice.filter((x) => x !== itemId),
      marks: { ...p.marks, [itemId]: { status, from: 'card' } },
    });
    try { setProgress(await call('training.flashcards.mark', { itemId, status })); } catch (e) { toast(translateError(e.message), 'bad'); }
  }
  async function reset() {
    try { setProgress(await call('training.flashcards.reset')); toast(t('flashcards.resetDone')); } catch (e) { toast(translateError(e.message), 'bad'); }
  }

  if (!menu) return <div className="empty">{loading}</div>;
  const go = (m) => { location.hash = m === 'cards' ? '#/training/study' : `#/training/study/${m}`; };
  return (
    <div className="tr-study st">
      <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
        <a className="btn sm ghost" href="#/training/menu"><Icon name="left" />{t('flashcards.backToMenu')}</a>
        <h2 className="st-title">{t('flashcards.title')}</h2>
      </div>
      <BarChips bars={bars?.bars} bar={bar} onPick={setBar} />
      <AutoDeckShelf bar={bar} />
      <DeckShelf />
      {mode !== 'allergens' && mode !== 'whatsin' && <ProgressCard progress={progress} onReset={reset} />}
      <div className="seg tr-seg-wrap st-modes" role="tablist">
        {STUDY_MODES.map((m) => (
          <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? 'on' : ''} onClick={() => go(m)}>
            {t(`flashcards.mode_${m}`)}{m === 'review' && progress?.practice.length ? <span className="st-count">{progress.practice.length}</span> : null}
          </button>
        ))}
      </div>
      <div className="tr-cats" role="tablist" aria-label={t('flashcards.section')}>
        <button className={`chip ${!cat ? 'on' : ''}`} onClick={() => setCat('')}>{t('flashcards.allSections')}</button>
        {menu.categories.map((c) => <button key={c} className={`chip ${cat === c ? 'on' : ''}`} onClick={() => setCat(cat === c ? '' : c)}>{menu.cat(c)}</button>)}
      </div>
      {mode === 'allergens' ? <AllergenList key={bar} menu={menu} cat={cat} />
        : mode === 'whatsin' ? <WhatsInDeck key={`${cat}|${bar}`} ing={ing} setIng={setIng} menu={menu} cat={cat} />
          : <Deck key={`${mode}|${bar}`} mode={mode} menu={menu} cat={cat} field={field} setField={setField} progress={progress} onMark={mark} ing={ing} />}
      <p className="st-disclaimer">{t('flashcards.disclaimer')}</p>
    </div>
  );
}

/** Mastered n of total · Needs practice n · Quiz score %. */
function ProgressCard({ progress, onReset }) {
  const t = useI18nT();
  const [sure, setSure] = useState(false);
  useEffect(() => { if (!sure) return undefined; const id = setTimeout(() => setSure(false), 4000); return () => clearTimeout(id); }, [sure]);
  if (!progress) return null;
  const any = progress.mastered.length + progress.practice.length > 0;
  return (
    <div className="card st-progress">
      <div className="st-stat ok"><b className="num">{progress.mastered.length}</b><span>{t('flashcards.mastered')}</span><span className="tiny faint">{t('flashcards.ofTotal', { total: progress.total })}</span></div>
      <div className="st-stat warn"><b className="num">{progress.practice.length}</b><span>{t('flashcards.needsPractice')}</span></div>
      <div className="st-stat"><b className="num">{progress.quizPct == null ? '—' : `${progress.quizPct}%`}</b><span>{t('flashcards.quizScore')}</span>{progress.quizPct == null && <span className="tiny faint">{t('flashcards.noQuizYet')}</span>}</div>
      {any && <button className={`btn sm ${sure ? 'danger' : 'ghost'} st-reset`} onClick={() => (sure ? (setSure(false), onReset()) : setSure(true))}>{sure ? t('flashcards.resetSure') : t('flashcards.resetProgress')}</button>}
    </div>
  );
}

/**
 * The menu's flashcards. only: the item ids of a deck made from menu items (pages/TrainingDecks.jsx), lockField: that
 * deck's field (no picker). ing: useIngredients() for the ingredients field.
 */
export function Deck({ mode, menu, cat, field, setField, progress, onMark, ing, only = null, lockField = null }) {
  const t = useI18nT();
  const [seed, setSeed] = useState(0);
  const [i, setI] = useState(0);
  const [open, setOpen] = useState(false);
  const touch = useRef(null);
  const useField = lockField || (mode === 'cards' ? field : mode === 'ingredients' ? 'ingredients' : 'all');
  const lines = (it) => ing?.byItem?.get(it.id)?.lines || [];
  // A random order per shuffle, kept while marks change (a card leaving the review deck doesn't reshuffle it).
  const order = useMemo(() => new Map(menu.items.map((it, k) => [it.id, seed ? Math.random() : k])), [menu, seed]);
  const deck = useMemo(() => {
    const base = mode === 'review'
      ? (progress ? reviewDeck(menu.items, progress, { category: cat }) : [])
      : menu.items.filter((it) => !it.eightySixed && (!only || only.includes(it.id)) && (!cat || it.category === cat) && (useField !== 'photo' || it.photos.length)
        && (useField !== 'ingredients' || lines(it).length));
    return [...base].sort((a, b) => order.get(a.id) - order.get(b.id));
  }, [menu, mode, cat, useField, progress, order, ing, only]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setI(0); setOpen(false); }, [cat, useField, seed]);
  const card = deck[i];
  const step = (d) => { setOpen(false); setI((x) => Math.max(0, Math.min(deck.length, x + d))); };
  function answer(status) {
    if (!card) return;
    if (status) onMark(card.id, status);
    // In review, "I know it" takes the card out of the deck, so the next one moves into its place.
    if (mode === 'review' && status === 'mastered') setOpen(false); else step(1);
  }
  useEffect(() => {
    const onKey = (e) => {
      if (e.target.closest?.('input, select, textarea, button, a')) return;
      if (e.key === ' ') { e.preventDefault(); setOpen((o) => !o); } else if (e.key === 'ArrowRight') step(1); else if (e.key === 'ArrowLeft') step(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const picker = mode === 'cards' && !lockField && (
    <label className="st-picker">
      <span className="tr-kicker">{t('flashcards.backShows')}</span>
      <select className="input" value={field} onChange={(e) => setField(e.target.value)}>
        {FIELDS.map((f) => <option key={f} value={f}>{t(`flashcards.field_${f}`)}</option>)}
      </select>
    </label>
  );
  const toolbar = <div className="st-tools">{picker}<button className="btn sm" onClick={() => setSeed((s) => s + 1)}><TIcon name="shuffle" />{t('flashcards.shuffle')}</button></div>;

  if (mode === 'review' && progress && !deck.length && i === 0) {
    return <>{toolbar}<div className="card"><Empty icon="check" title={t('flashcards.reviewEmpty')}>{t('flashcards.reviewEmptyBody')}</Empty></div></>;
  }
  if (!deck.length && !(mode === 'review' && i > 0)) {
    if (useField === 'ingredients' && !ing) return <div className="empty">…</div>;
    return <>{toolbar}<div className="card"><Empty icon="star" title={useField === 'photo' ? t('flashcards.noPhotos') : useField === 'ingredients' ? t('flashcards.noIngredients') : t('flashcards.noItems')} /></div></>;
  }
  if (!card) {
    return (
      <>{toolbar}
        <div className="card card-pad st-done">
          <Icon name="check" size={28} />
          <div className="st-done-text">{t('flashcards.deckDone', { count: deck.length || i })}</div>
          <div className="row wrap" style={{ gap: 8, justifyContent: 'center' }}>
            <button className="btn primary" onClick={() => { setI(0); setOpen(false); }}>{t('flashcards.startAgain')}</button>
            <button className="btn" onClick={() => setSeed((s) => s + 1)}><TIcon name="shuffle" />{t('flashcards.shuffle')}</button>
          </div>
        </div>
      </>
    );
  }
  const status = progress?.marks?.[card.id];
  return (
    <>
      {toolbar}
      <div className={`st-card ${open ? 'open' : ''}`}
        onTouchStart={(e) => { touch.current = e.touches[0].clientX; }}
        onTouchEnd={(e) => { const dx = e.changedTouches[0].clientX - (touch.current ?? e.changedTouches[0].clientX); if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1); }}>
        <div className="st-card-top">
          <span className="st-section">{menu.cat(card.category)}</span>
          {status && <span className={`badge ${status.status === 'mastered' ? 'ok' : 'warn'}`}>{status.status === 'mastered' ? t('flashcards.mastered') : status.from === 'quiz' ? t('flashcards.missedInQuiz') : t('flashcards.needsPractice')}</span>}
          <span className="spacer" />
          <span className="small muted num">{t('flashcards.position', { n: i + 1, total: deck.length })}</span>
        </div>
        <div className="st-front">
          {mode === 'guest' ? <>
            <div className="st-ask">{t('flashcards.guestAsks')}</div>
            <div className="st-name">{t('flashcards.guestQuestion', { item: card.name })}</div>
          </> : useField === 'photo' ? <>
            <Photo id={card.photos[0].id} alt="" className="st-photo" />
            {!open && <div className="st-ask">{t('flashcards.whichItem')}</div>}
          </> : <div className="st-name">{card.name}</div>}
        </div>
        {open && <div className="st-back" aria-live="polite">{useField === 'all' ? <FullDetail it={card} menu={menu} /> : <Back it={card} menu={menu} field={useField} ing={ing} />}</div>}
        <button className={`btn ${open ? '' : 'primary'} st-reveal`} onClick={() => setOpen(!open)} aria-expanded={open}>{open ? t('flashcards.hide') : t('flashcards.reveal')}</button>
      </div>
      <div className="st-actions">
        <button className="btn st-practice" onClick={() => answer('practice')}>{t('flashcards.needPractice')}</button>
        <button className="btn st-know" onClick={() => answer('mastered')}>{t('flashcards.knowIt')}</button>
        <button className="btn ghost st-skip" onClick={() => answer(null)}>{t('flashcards.skip')}<Icon name="right" size={14} /></button>
      </div>
      <div className="help st-help">{t('flashcards.keysHelp')}</div>
    </>
  );
}

const Nothing = () => { const t = useI18nT(); return <div className="muted">{t('flashcards.nothingWritten')}</div>; };
function AllergenBadges({ it, menu }) {
  const t = useI18nT();
  return it.allergens.length
    ? <div className="st-badges">{it.allergens.map((a) => <span key={a} className="badge bad">{menu.allergenName(a)}</span>)}</div>
    : <div className="muted">{t('flashcards.noAllergens')}</div>;
}
function DietaryBadges({ it }) {
  const t = useI18nT();
  const lang = useLang();
  return it.dietary.length
    ? <div className="st-badges">{it.dietary.map((d) => <span key={d} className="badge ok">{dietaryLabel(d, lang)}</span>)}</div>
    : <div className="muted">{t('flashcards.noDietary')}</div>;
}
const hasSelling = (it) => !!(it.selling?.notes || it.selling?.pairings);
/** Our selling notes, and what it pairs with. */
function Selling({ it, className = '' }) {
  const t = useI18nT();
  return (
    <div className={className}>
      {it.selling.notes && <div className="tr-pre">{it.selling.notes}</div>}
      {it.selling.pairings && <div className="st-pairs">{t('flashcards.pairsWith', { list: it.selling.pairings })}</div>}
    </div>
  );
}

/** The back of a flashcard: the one field picked. */
function Back({ it, menu, field, ing }) {
  const t = useI18nT();
  if (field === 'photo') return <div className="st-answer-big">{it.name}</div>;
  if (field === 'ingredients') {
    const row = ing?.byItem?.get(it.id);
    return row?.lines.length ? (
      <div className="st-answer">
        <ul className="st-ings">{row.lines.map((l, k) => <li key={k}>{l}</li>)}</ul>
        {row.source === 'recipe' && <div className="tiny faint">{t('flashcards.fromRecipe')}</div>}
      </div>
    ) : <Nothing />;
  }
  if (field === 'description') return it.description ? <div className="st-answer">{it.description}</div> : <Nothing />;
  if (field === 'selling') return hasSelling(it) ? <Selling it={it} className="st-answer" /> : <Nothing />;
  if (field === 'cues') return it.keyIngredients.length ? <div className="st-answer">{it.keyIngredients.join(' · ')}</div> : <Nothing />;
  if (field === 'price') return <div className="st-answer-big num">{it.price != null ? priceText(it.price) : t('flashcards.noPrice')}</div>;
  if (field === 'allergens') return <AllergenBadges it={it} menu={menu} />;
  return <DietaryBadges it={it} />;
}

/** Everything about an item: what a server would tell a guest. */
function FullDetail({ it, menu }) {
  const t = useI18nT();
  const rows = [
    ['section', <div>{menu.cat(it.category)}</div>],
    ['description', it.description ? <div>{it.description}</div> : <Nothing />],
    ['selling', hasSelling(it) ? <Selling it={it} /> : <Nothing />],
    ['cues', it.keyIngredients.length ? <div>{it.keyIngredients.join(' · ')}</div> : <Nothing />],
    ['allergens', <AllergenBadges it={it} menu={menu} />],
    ['dietary', <DietaryBadges it={it} />],
    ['price', <div className="num">{it.price != null ? priceText(it.price) : t('flashcards.noPrice')}</div>],
  ];
  return (
    <dl className="st-detail">
      {rows.map(([k, v]) => <div key={k}><dt className="tr-kicker">{t(`flashcards.${k}`)}</dt><dd>{v}</dd></div>)}
    </dl>
  );
}

/** Every item with its allergens and dietary notes showing, searchable. */
function AllergenList({ menu, cat }) {
  const t = useI18nT();
  const lang = useLang();
  const [q, setQ] = useState('');
  const words = norm(q).split(/\s+/).filter(Boolean);
  const shown = menu.items.filter((it) => {
    if (cat && it.category !== cat) return false;
    if (!words.length) return true;
    const hay = norm([it.name, it.raw.name, menu.cat(it.category), ...it.allergens.map(menu.allergenName), ...it.dietary.map((d) => dietaryLabel(d, lang)), ...it.keyIngredients].join(' '));
    return words.every((w) => hay.includes(w));
  });
  const groups = menu.categories.map((c) => [c, shown.filter((it) => it.category === c)]).filter(([, l]) => l.length);
  return (
    <div>
      <label className="tr-search st-search"><TIcon name="search" /><input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('flashcards.searchAllergens')} aria-label={t('flashcards.searchAllergens')} /></label>
      {!menu.items.length && <div className="card"><Empty icon="star" title={t('flashcards.noItems')} /></div>}
      {menu.items.length > 0 && !shown.length && <div className="card"><Empty icon="search" title={t('flashcards.nothingMatches')} /></div>}
      {groups.map(([c, list]) => (
        <div key={c} className="section">
          <div className="tr-cat-title">{menu.cat(c)}<span className="faint"> · {list.length}</span></div>
          <div className="card st-allergen-list">
            {list.map((it) => (
              <div key={it.id} className={`st-allergen-row ${it.eightySixed ? 'is86' : ''}`}>
                <div className="st-allergen-name">
                  <b>{it.name}</b>
                  {it.eightySixed && <span className="badge bad">{t('flashcards.eightySixed')}</span>}
                  {it.price != null && <span className="small muted num">{priceText(it.price)}</span>}
                </div>
                <div className="st-allergen-facts">
                  <div><span className="tr-kicker">{t('flashcards.allergens')}</span><AllergenBadges it={it} menu={menu} /></div>
                  <div><span className="tr-kicker">{t('flashcards.dietary')}</span><DietaryBadges it={it} /></div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
