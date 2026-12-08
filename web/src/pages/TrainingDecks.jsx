// Menu training → Study: the flashcard decks (core/decks.js) and the "What's in it?" deck.
//   DeckShelf     the decks I may study (for my position first, with my progress and due date), above Study's modes
//   DeckStudy     one deck (#/training/study/deck/<id>): its own cards, or, for a deck made from menu items, the menu's
//                 flashcards for those items with the deck's field on the back (the menu's own marks)
//   WhatsInDeck   front: an ingredient (or two); back: the items that have it. Marks kept per person (deckId 'ingredients')
// "Need practice" / "I know it ✓" / "Skip" like the menu's flashcards; "Only cards I need to practice" is the review.
// Words: web/src/i18n/en-decks.js, en-flashcards.js (and es-*).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useApp, Icon, Empty } from '../ui.jsx';
import { useT, translateError, prettyDate } from '../i18n/index.js';
import { Photo, TIcon, useLang } from './TrainingShared.jsx';
import { useMenu } from './TrainingMenu.jsx';
import { Deck, useIngredients } from './TrainingStudy.jsx';

const pickLang = (lang, en, es) => (lang === 'es' && es && String(es).trim() ? es : en);

/** The decks I may study. Nothing when there are none (managers get a link to build one). */
export function DeckShelf() {
  const t = useT();
  const { call, version, has } = useApp();
  const lang = useLang();
  const [list, setList] = useState(null);
  useEffect(() => { call('decks.list').then(setList).catch(() => setList({ decks: [], canAuthor: false })); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!list) return null;
  const shown = list.decks.filter((d) => d.status === 'published');
  if (!shown.length && !list.canAuthor) return null;
  return (
    <div className="dk-shelf">
      <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
        <span className="tr-kicker" style={{ flex: 1 }}>{t('decks.yourDecks')}</span>
        {list.canAuthor && has('quizAuthor') && <a className="btn sm ghost" href="#/learning/decks"><Icon name="plus" size={14} />{t('decks.buildDecks')}</a>}
      </div>
      {!shown.length ? <div className="small muted">{t('decks.noDecks')}</div> : (
        <div className="dk-shelf-row">
          {shown.map((d) => (
            <a key={d.id} className={`card dk-tile ${d.my.done ? 'done' : ''}`} href={`#/training/study/deck/${d.id}`}>
              <b className="dk-tile-title">{pickLang(lang, d.title, d.es.title)}</b>
              <span className="tiny faint">{t('decks.cards', { count: d.cardCount })} · {t('decks.known', { known: d.my.known, total: d.my.total })}</span>
              <span className="row wrap" style={{ gap: 4 }}>
                {d.assigned && <span className="badge brand">{t('decks.forYou')}</span>}
                {d.dueDate && !d.my.done && <span className={`badge ${d.overdue ? 'bad' : 'warn'}`}>{d.overdue ? t('decks.overdue') : t('decks.dueOn', { date: prettyDate(d.dueDate) })}</span>}
                {d.my.done && <span className="badge ok"><Icon name="check" size={12} /></span>}
              </span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

/** One deck, from Study or the to-do list. */
export function DeckStudy({ id }) {
  const t = useT();
  const { call, toast, version } = useApp();
  const lang = useLang();
  const [d, setD] = useState(null);
  const [menu] = useMenu();
  const [ing] = useIngredients();
  const [progress, setProgress] = useState(null);
  useEffect(() => { call('decks.get', { id }).then(setD).catch(() => setD(false)); }, [id, version]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (d?.kind === 'items') call('training.flashcards.get').then(setProgress).catch(() => {}); }, [d?.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  if (d === false) return <div className="tr-study st"><Back /><div className="card"><Empty icon="alert" title={t('decks.notFound')} /></div></div>;
  if (!d || (d.kind === 'items' && !menu)) return <div className="empty">…</div>;
  async function markItem(itemId, status) {
    try { setProgress(await call('training.flashcards.mark', { itemId, status })); } catch (e) { toast(translateError(e.message), 'bad'); }
  }
  return (
    <div className="tr-study st">
      <Back />
      <div className="card card-pad dk-head">
        <h2 className="st-title" style={{ margin: 0 }}>{pickLang(lang, d.title, d.es.title)}</h2>
        {d.description && <div className="small muted">{d.description}</div>}
        <div className="row wrap" style={{ gap: 6 }}>
          <span className="badge">{t('decks.cards', { count: d.cardCount })}</span>
          {d.dueDate && <span className={`badge ${d.overdue ? 'bad' : 'warn'}`}>{t('decks.dueOn', { date: prettyDate(d.dueDate) })}</span>}
        </div>
      </div>
      {d.kind === 'items'
        ? <Deck mode="cards" menu={menu} cat="" field={d.field} setField={() => {}} progress={progress} onMark={markItem} ing={ing} only={d.cards.map((c) => c.itemId)} lockField={d.field} />
        : <CustomDeck deck={d} setDeck={setD} />}
      <p className="st-disclaimer">{t('flashcards.disclaimer')}</p>
    </div>
  );
}
const Back = () => { const t = useT(); return <div className="row" style={{ marginBottom: 10 }}><a className="btn sm ghost" href="#/training/study"><Icon name="left" />{t('decks.backToStudy')}</a></div>; };

/**
 * A player for cards that aren't menu items: [{ key, front: node, back: node, status }]. onMark(key, status).
 * practiceOnly shows only the cards marked "Need practice" (the review).
 */
function Player({ cards, onMark, extra = null }) {
  const t = useT();
  const [only, setOnly] = useState(false);
  const [seed, setSeed] = useState(0);
  const [i, setI] = useState(0);
  const [open, setOpen] = useState(false);
  const touch = useRef(null);
  const order = useMemo(() => new Map(cards.map((c, k) => [c.key, seed ? Math.random() : k])), [cards.length, seed]); // eslint-disable-line react-hooks/exhaustive-deps
  // The review: only cards marked "Need practice"; "I know it" takes one out and the next moves into its place.
  const deck = useMemo(() => cards.filter((c) => !only || c.status === 'practice').sort((a, b) => order.get(a.key) - order.get(b.key)), [cards, only, order]);
  useEffect(() => { setI(0); setOpen(false); }, [seed, only]);
  const card = deck[i];
  const step = (dx) => { setOpen(false); setI((x) => Math.max(0, Math.min(deck.length, x + dx))); };
  const answer = (status) => {
    if (!card) return;
    if (status) onMark(card.key, status);
    if (only && status === 'mastered') setOpen(false); else step(1);
  };
  useEffect(() => {
    const onKey = (e) => {
      if (e.target.closest?.('input, select, textarea, button, a')) return;
      if (e.key === ' ') { e.preventDefault(); setOpen((o) => !o); } else if (e.key === 'ArrowRight') step(1); else if (e.key === 'ArrowLeft') step(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const toolbar = (
    <div className="st-tools">
      <label className="check small"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />{t('decks.practiceOnly')}</label>
      {extra}
      <button className="btn sm" onClick={() => setSeed((s) => s + 1)}><TIcon name="shuffle" />{t('flashcards.shuffle')}</button>
    </div>
  );
  if (!deck.length && i === 0) return <>{toolbar}<div className="card"><Empty icon="check" title={only ? t('decks.noPractice') : t('flashcards.noItems')} /></div></>;
  if (!card) {
    return (
      <>{toolbar}
        <div className="card card-pad st-done">
          <Icon name="check" size={28} />
          <div className="st-done-text">{cards.every((c) => c.status === 'mastered') ? t('decks.allKnown') : t('decks.deckDone', { count: deck.length || i })}</div>
          <div className="row wrap" style={{ gap: 8, justifyContent: 'center' }}>
            <button className="btn primary" onClick={() => { setI(0); setOpen(false); }}>{t('flashcards.startAgain')}</button>
            <button className="btn" onClick={() => setSeed((s) => s + 1)}><TIcon name="shuffle" />{t('flashcards.shuffle')}</button>
          </div>
        </div>
      </>
    );
  }
  return (
    <>
      {toolbar}
      <div className={`st-card ${open ? 'open' : ''}`}
        onTouchStart={(e) => { touch.current = e.touches[0].clientX; }}
        onTouchEnd={(e) => { const dx = e.changedTouches[0].clientX - (touch.current ?? e.changedTouches[0].clientX); if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1); }}>
        <div className="st-card-top">
          {card.status && <span className={`badge ${card.status === 'mastered' ? 'ok' : 'warn'}`}>{card.status === 'mastered' ? t('flashcards.mastered') : t('flashcards.needsPractice')}</span>}
          <span className="spacer" />
          <span className="small muted num">{t('flashcards.position', { n: i + 1, total: deck.length })}</span>
        </div>
        <div className="st-front">{card.front}</div>
        {open && <div className="st-back" aria-live="polite">{card.back}</div>}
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

/** A deck of a manager's own (or the AI's) cards: front/back in my language, a menu item's photo on the front. */
function CustomDeck({ deck, setDeck }) {
  const { call, toast } = useApp();
  const lang = useLang();
  const marks = deck.my.marks || {};
  const cards = deck.cards.map((c) => ({
    key: c.id, status: marks[c.id] || null,
    front: <>{c.photoId && <Photo id={c.photoId} alt="" className="st-photo" />}<div className="st-name">{pickLang(lang, c.front, c.es?.front)}</div></>,
    back: <div className="st-answer tr-pre">{pickLang(lang, c.back, c.es?.back)}</div>,
  }));
  async function onMark(cardId, status) {
    setDeck((d) => ({ ...d, my: { ...d.my, marks: { ...d.my.marks, [cardId]: status } } }));
    try {
      const r = await call('decks.mark', { deckId: deck.id, cardId, status });
      setDeck((d) => ({ ...d, my: { ...d.my, marks: r.marks, known: r.known, practice: r.practice, done: r.done } }));
    } catch (e) { toast(translateError(e.message), 'bad'); }
  }
  return <Player cards={cards} onMark={onMark} />;
}

/** "What's in it?": an ingredient (or two) on the front, the items that have it on the back. */
export function WhatsInDeck({ ing, setIng, menu, cat }) {
  const t = useT();
  const { call, toast } = useApp();
  if (!ing) return <div className="empty">…</div>;
  const inCat = (id) => { const it = menu.items.find((x) => x.id === id); return !!it && (!cat || it.category === cat); }; // menu: as the bar filter leaves it
  const cards = ing.whatsIn.filter((c) => c.items.some((x) => inCat(x.id))).map((c) => ({
    key: c.key, status: ing.marks[c.key] || null,
    front: <><div className="st-ask">{t('flashcards.whichHave', { count: c.ingredients.length })}</div><div className="st-name">{c.ingredients.join(' + ')}</div></>,
    back: <ul className="st-ings big">{c.items.map((x) => <li key={x.id}>{menu.items.find((m) => m.id === x.id)?.name || x.name}</li>)}</ul>,
  }));
  async function onMark(key, status) {
    setIng((d) => ({ ...d, marks: { ...d.marks, [key]: status } }));
    try { const r = await call('decks.mark', { deckId: 'ingredients', cardId: key, status }); setIng((d) => ({ ...d, marks: r.marks })); } catch (e) { toast(translateError(e.message), 'bad'); }
  }
  if (!ing.whatsIn.length) return <div className="card"><Empty icon="star" title={t('flashcards.noIngredients')} /></div>;
  return <><div className="help" style={{ marginTop: 0 }}>{t('flashcards.whatsInHelp')}</div><Player key={cat} cards={cards} onMark={onMark} /></>;
}
