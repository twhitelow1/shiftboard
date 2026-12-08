// Bar training on the web (core/bar-training.js):
//   useBars          the rooms, the bars in use and every recipe's and menu item's "Served at" (bars.get)
//   ServedAtChips    the multi-select of rooms on the recipe editor, the menu item editor and the import
//   BarChips         All bars | each bar, at the top of Study; the choice is remembered on this device
//   AutoDeckShelf    the auto decks (study.auto): Food, Cocktails, Mocktails, per bar; managers can hide one
//   AutoDeckStudy    one auto deck (#/training/study/auto/<id>): spec cards for drinks (study.mark), the menu's own cards
//                    for food (training.flashcards.mark), "Spec cards | Menu cards" for drinks
//   SpecCard         a drink's spec in bar order: "1.5 oz Gin", the method, Glass, Garnish
//   AutoQuizzes      Menu training → Quizzes: the auto quizzes, with the options for recipe fill-in-the-blank
//                    (Quantities | Ingredients | Mixed, how to answer, glass / garnish / method) remembered on this device
// Words: web/src/i18n/en-bartraining.js and es-bartraining.js.
import React, { useEffect, useMemo, useState } from 'react';
import { useApp, Icon, Empty, Modal, Field } from '../ui.jsx';
import { useT, translateError } from '../i18n/index.js';
import { servedAtBar } from '../../../core/bar-training.js';
import { specLineText } from '../../../core/spec-quiz.js';
import { Photo, TIcon, Chips } from './TrainingShared.jsx';
import { useMenu } from './TrainingMenu.jsx';
import { Deck } from './TrainingStudy.jsx';
import '../bartraining.css';

const remember = (k, v) => { try { localStorage.setItem(`sb_bar_${k}`, typeof v === 'string' ? v : JSON.stringify(v)); } catch { /* private window */ } };
const recall = (k, dflt, parse = false) => { try { const v = localStorage.getItem(`sb_bar_${k}`); if (v == null) return dflt; return parse ? JSON.parse(v) : v; } catch { return dflt; } };
export { servedAtBar };

/** bars.get, reloaded when anything changes. */
export function useBars() {
  const { call, version } = useApp();
  const [data, setData] = useState(null);
  const load = () => call('bars.get').then(setData).catch(() => setData({ rooms: [], bars: [], recipes: {}, items: {}, canEditRecipes: false, canEditItems: false }));
  useEffect(() => { load(); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  return [data, load];
}

/** A titled group of buttons or chips. Not a <label> like ui.jsx Field: a label would name its first button. */
export function Group({ label, help, children }) {
  return <div className="field" role="group" aria-label={label}><span>{label}</span>{children}{help && <div className="help">{help}</div>}</div>;
}

/** Rooms to tick; none ticked means everywhere. */
export function ServedAtChips({ rooms, value, onChange }) {
  const t = useT();
  if (!rooms?.length) return <div className="help">{t('bars.noRooms')}</div>;
  return (
    <div>
      <Chips options={rooms} value={value} onChange={onChange} />
      <div className="help">{value.length ? '' : `${t('bars.everywhere')} · `}{t('bars.servedAtHelp')}</div>
    </div>
  );
}

/** "Lobby Bar · Garden Bar" badges, or nothing when it's everywhere. */
export function BarBadges({ list }) {
  if (!list?.length) return null;
  return <span className="row wrap" style={{ gap: 4 }}>{list.map((b) => <span key={b} className="badge brand">{b}</span>)}</span>;
}

/** The remembered bar for Study ('' = all bars), kept to the bars in use. */
export function useBarChoice(bars) {
  const [bar, setBar] = useState(() => recall('study', ''));
  const pick = (b) => { setBar(b); remember('study', b); };
  const ok = !bar || (bars || []).includes(bar);
  return [bars && !ok ? '' : bar, pick];
}

export function BarChips({ bars, bar, onPick }) {
  const t = useT();
  if (!bars?.length) return null;
  return (
    <div className="tr-cats bt-bars" role="tablist" aria-label={t('bars.barFilter')}>
      <button role="tab" aria-selected={!bar} className={`chip ${!bar ? 'on' : ''}`} onClick={() => onPick('')}><Icon name="glass" size={14} />{t('bars.allBars')}</button>
      {bars.map((b) => <button key={b} role="tab" aria-selected={bar === b} className={`chip ${bar === b ? 'on' : ''}`} onClick={() => onPick(bar === b ? '' : b)}>{b}</button>)}
    </div>
  );
}

/** The auto decks, as tiles above Study's modes. */
export function AutoDeckShelf({ bar }) {
  const t = useT();
  const { call, version, toast } = useApp();
  const [d, setD] = useState(null);
  useEffect(() => { call('study.auto', { bar }).then(setD).catch(() => setD({ decks: [] })); }, [bar, version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!d || !d.decks.length) return null;
  const hide = async (deck) => {
    try { await call('study.autoHide', { id: deck.id, hidden: !deck.hidden }); setD(await call('study.auto', { bar })); toast(deck.hidden ? t('bars.shownDone') : t('bars.hiddenDone')); } catch (e) { toast(translateError(e.message), 'bad'); }
  };
  return (
    <div className="dk-shelf bt-shelf">
      <div className="row wrap" style={{ gap: 8, alignItems: 'baseline' }}>
        <span className="tr-kicker">{t('bars.autoDecks')}</span>
        <span className="tiny faint" style={{ flex: 1 }}>{t('bars.autoHelp')}</span>
      </div>
      <div className="dk-shelf-row">
        {d.decks.map((x) => (
          <div key={x.id} className={`card dk-tile bt-tile ${x.hidden ? 'bt-hidden' : ''} ${x.known && x.known >= x.cards ? 'done' : ''}`}>
            <a className="bt-tile-link" href={`#/training/study/auto/${encodeURIComponent(x.id)}`}>
              <b className="dk-tile-title">{x.title}</b>
              <span className="tiny faint">{t('bars.cardsCount', { count: x.cards })} · {t('decks.known', { known: x.known, total: x.cards })}</span>
              <span className="row wrap" style={{ gap: 4 }}>
                {x.specs > 0 && <span className="badge">{t('bars.specCards')}</span>}
                {x.hidden && <span className="badge warn">{t('bars.hiddenBadge')}</span>}
              </span>
            </a>
            {d.canHide && <button type="button" className="btn ghost sm bt-hide" title={x.hidden ? t('bars.show') : t('bars.hide')} aria-label={x.hidden ? t('bars.show') : t('bars.hide')} onClick={() => hide(x)}><Icon name={x.hidden ? 'eye' : 'eyeOff'} size={14} /></button>}
          </div>
        ))}
      </div>
    </div>
  );
}

/** A drink's spec in bar order. */
export function SpecCard({ spec }) {
  const t = useT();
  return (
    <div className="bt-spec">
      <ul className="bt-spec-lines">{spec.lines.map((l) => <li key={l.id}>{specLineText(l)}</li>)}</ul>
      {spec.method.length > 0 && <div className="bt-spec-row"><span className="tr-kicker">{t('bars.method')}</span><span>{spec.method.join(' ')}</span></div>}
      {spec.glass && <div className="bt-spec-row"><span className="tr-kicker">{t('bars.glass')}</span><span>{spec.glass}</span></div>}
      {spec.garnish && <div className="bt-spec-row"><span className="tr-kicker">{t('bars.garnish')}</span><span>{spec.garnish}</span></div>}
      {spec.source === 'item' && <div className="tiny faint">{t('bars.specFrom')}</div>}
    </div>
  );
}

/** One auto deck. */
export function AutoDeckStudy({ id }) {
  const t = useT();
  const { call, toast, version } = useApp();
  const [d, setD] = useState(null);
  const [menu] = useMenu();
  const [progress, setProgress] = useState(null);
  const [view, setViewState] = useState(() => recall('back', 'spec'));
  const setView = (v) => { setViewState(v); remember('back', v); };
  useEffect(() => { call('study.autoDeck', { id }).then(setD).catch(() => setD(false)); }, [id, version]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { call('training.flashcards.get').then(setProgress).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const back = <div className="row" style={{ marginBottom: 10 }}><a className="btn sm ghost" href="#/training/study"><Icon name="left" />{t('decks.backToStudy')}</a></div>;
  if (d === false) return <div className="tr-study st">{back}<div className="card"><Empty icon="alert" title={t('bars.notFound')} /></div></div>;
  if (!d || !menu) return <div className="empty">…</div>;
  const hasSpecs = d.cards.some((c) => c.spec);
  const specMode = hasSpecs && (view === 'spec' || !d.cards.some((c) => c.itemId));
  async function markItem(itemId, status) {
    try { setProgress(await call('training.flashcards.mark', { itemId, status })); } catch (e) { toast(translateError(e.message), 'bad'); }
  }
  async function markSpec(key, status) {
    setD((x) => ({ ...x, cards: x.cards.map((c) => (c.key === key ? { ...c, status } : c)) }));
    try { await call('study.mark', { key, status }); } catch (e) { toast(translateError(e.message), 'bad'); }
  }
  return (
    <div className="tr-study st">
      {back}
      <div className="card card-pad dk-head">
        <h2 className="st-title" style={{ margin: 0 }}>{d.title}</h2>
        <div className="row wrap" style={{ gap: 6 }}>
          <span className="badge">{t('bars.cardsCount', { count: d.cards.length })}</span>
          {d.bar && <span className="badge brand">{d.bar}</span>}
        </div>
        {hasSpecs && d.cards.some((c) => c.itemId) && (
          <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
            <span className="tr-kicker">{t('bars.backShows')}</span>
            <div className="seg" role="radiogroup">
              {['spec', 'menu'].map((v) => <button key={v} type="button" role="radio" aria-checked={(v === 'spec') === specMode} className={(v === 'spec') === specMode ? 'on' : ''} onClick={() => setView(v)}>{t(v === 'spec' ? 'bars.specCards' : 'bars.menuCards')}</button>)}
            </div>
          </div>
        )}
      </div>
      {!d.cards.length ? <div className="card"><Empty icon="star" title={t('bars.noCards')} /></div>
        : specMode ? <SpecPlayer cards={d.cards.filter((c) => c.spec)} onMark={markSpec} />
          : <Deck mode="cards" menu={menu} cat="" field="description" setField={() => {}} progress={progress} onMark={markItem} ing={null} only={d.cards.map((c) => c.itemId).filter(Boolean)} lockField="description" />}
      <p className="st-disclaimer">{t('flashcards.disclaimer')}</p>
    </div>
  );
}

/** Spec cards: the drink's name (its bars, its photo) on the front, the spec on the back. */
function SpecPlayer({ cards, onMark }) {
  const t = useT();
  const [only, setOnly] = useState(false);
  const [seed, setSeed] = useState(0);
  const [i, setI] = useState(0);
  const [open, setOpen] = useState(false);
  const order = useMemo(() => new Map(cards.map((c, k) => [c.key, seed ? Math.random() : k])), [cards.length, seed]); // eslint-disable-line react-hooks/exhaustive-deps
  const deck = useMemo(() => cards.filter((c) => !only || c.status === 'practice').sort((a, b) => order.get(a.key) - order.get(b.key)), [cards, only, order]);
  useEffect(() => { setI(0); setOpen(false); }, [seed, only]);
  const card = deck[i];
  const step = (dx) => { setOpen(false); setI((x) => Math.max(0, Math.min(deck.length, x + dx))); };
  const answer = (status) => { if (!card) return; if (status) onMark(card.key, status); if (only && status === 'mastered') setOpen(false); else step(1); };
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
      <button className="btn sm" onClick={() => setSeed((s) => s + 1)}><TIcon name="shuffle" />{t('flashcards.shuffle')}</button>
    </div>
  );
  if (!deck.length && i === 0) return <>{toolbar}<div className="card"><Empty icon="check" title={only ? t('decks.noPractice') : t('bars.noCards')} /></div></>;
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
      <div className={`st-card bt-card ${open ? 'open' : ''}`}>
        <div className="st-card-top">
          <span className="st-section">{t(`recipes.sections.${card.section}`) === `recipes.sections.${card.section}` ? card.section : t(`recipes.sections.${card.section}`)}</span>
          {card.status && <span className={`badge ${card.status === 'mastered' ? 'ok' : 'warn'}`}>{card.status === 'mastered' ? t('flashcards.mastered') : t('flashcards.needsPractice')}</span>}
          <span className="spacer" />
          <span className="small muted num">{t('flashcards.position', { n: i + 1, total: deck.length })}</span>
        </div>
        <div className="st-front">
          {card.photoId && !open && <Photo id={card.photoId} alt="" className="st-photo bt-photo" />}
          <div className="st-name">{card.name}</div>
          <BarBadges list={card.servedAt} />
        </div>
        {open && <div className="st-back" aria-live="polite"><SpecCard spec={card.spec} /></div>}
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

// ---------------------------------------------------------------- auto quizzes

const DEFAULT_OPTS = { mode: 'typed', blank: 'amounts', extras: { glass: true, garnish: true, method: true }, section: '' };
/** The recipe quiz options, remembered on this device. */
export function useSpecOptions() {
  const [o, setO] = useState(() => ({ ...DEFAULT_OPTS, ...recall('quizOpts', {}, true) }));
  const set = (patch) => setO((x) => { const n = { ...x, ...patch }; remember('quizOpts', n); return n; });
  return [o, set];
}

/** Quantities | Ingredients | Mixed, how to answer, and the other blanks. */
export function SpecOptions({ o, set, sections = [] }) {
  const t = useT();
  return (
    <div className="bt-opts">
      <Group label={t('bars.blanks')}>
        <div className="seg tr-seg-wrap bt-blank" role="radiogroup" aria-label={t('bars.blanks')}>
          {['amounts', 'ingredients', 'mixed'].map((b) => <button key={b} type="button" role="radio" aria-checked={o.blank === b} className={o.blank === b ? 'on' : ''} onClick={() => set({ blank: b })}>{t(`bars.blank_${b}`)}</button>)}
        </div>
        <div className="help">{t(`bars.blankHelp_${o.blank}`)}</div>
      </Group>
      <Group label={t('bars.answerAs')}>
        <div className="seg tr-seg-wrap" role="radiogroup" aria-label={t('bars.answerAs')}>
          {['typed', 'choice', 'mixed', 'full'].map((m) => <button key={m} type="button" role="radio" aria-checked={o.mode === m} className={o.mode === m ? 'on' : ''} onClick={() => set({ mode: m })}>{t(`bars.mode_${m}`)}</button>)}
        </div>
        {o.mode === 'full' && <div className="help">{t('bars.modeHelp_full')}</div>}
      </Group>
      {o.mode !== 'full' && (
        <Group label={t('bars.alsoAsk')}>
          <div className="row wrap" style={{ gap: 12 }}>
            {['glass', 'garnish', 'method'].map((k) => <label key={k} className="check small"><input type="checkbox" checked={o.extras[k] !== false} onChange={(e) => set({ extras: { ...o.extras, [k]: e.target.checked } })} />{t(`bars.extra_${k}`)}</label>)}
          </div>
        </Group>
      )}
      {sections.length > 1 && (
        <Field label={t('bars.section')}>
          <select className="input" value={o.section} onChange={(e) => set({ section: e.target.value })}>
            <option value="">{t('bars.anySection')}</option>
            {sections.map((s) => <option key={s} value={s}>{t(`barSections.${s}`) === `barSections.${s}` ? s : t(`barSections.${s}`)}</option>)}
          </select>
        </Field>
      )}
    </div>
  );
}

/** Menu training → Quizzes: the auto quizzes. onPublish(prefill) opens the quiz editor (managers). */
export function AutoQuizzes({ onPublish }) {
  const t = useT();
  const { call, version, toast } = useApp();
  const [list, setList] = useState(null);
  const [opening, setOpening] = useState(null); // a recipe quiz whose options are showing
  const [o, set] = useSpecOptions();
  const [busy, setBusy] = useState(false);
  useEffect(() => { call('quiz.auto.list').then(setList).catch(() => setList({ quizzes: [] })); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!list?.quizzes.length) return null;
  const start = async (q, opts = {}, fresh = false) => {
    setBusy(true);
    try {
      const att = await call('quiz.auto.start', { id: q.id, ...(q.kind === 'spec' ? { mode: opts.mode, blank: opts.blank, extras: opts.extras, section: opts.section } : {}), fresh });
      location.hash = `#/training/quiz/${att.id}`;
    } catch (e) { toast(translateError(e.message), 'bad'); } finally { setBusy(false); }
  };
  const publish = (q) => {
    setOpening(null);
    onPublish({
      title: q.title, types: ['specAmount', 'specIngredient', ...['glass', 'garnish', 'method'].filter((k) => o.extras[k] !== false).map((k) => `spec${k[0].toUpperCase()}${k.slice(1)}`)],
      specScope: { bar: q.bar, section: o.section, mode: o.mode, blank: o.blank }, count: o.mode === 'full' ? 5 : 10, passingScore: 80,
    });
  };
  return (
    <div className="section bt-autoquiz">
      <div className="section-title"><h2>{t('bars.autoQuizzes')}</h2></div>
      <div className="help" style={{ marginTop: -6, marginBottom: 8 }}>{t('bars.autoQuizzesHelp')}</div>
      <div className="tr-quizzes">
        {list.quizzes.map((q) => (
          <div key={q.id} className="card tr-quiz bt-q">
            <div className="tr-quiz-title">{q.title}</div>
            <div className="tr-quiz-meta small muted">
              <span>{q.kind === 'spec' ? t('bars.drinks', { count: q.count }) : t('bars.items', { count: q.count })}</span>
              {q.my.best != null && <span>{t('bars.bestScore', { pct: q.my.best })}</span>}
            </div>
            <div className="row wrap" style={{ gap: 8 }}>
              {q.my.openAttemptId && q.kind === 'menu'
                ? <a className="btn primary" href={`#/training/quiz/${q.my.openAttemptId}`}>{t('bars.continue')}</a>
                : <button className="btn primary" disabled={busy} onClick={() => (q.kind === 'spec' ? setOpening(q) : start(q))}>{t('bars.start')}</button>}
              {q.my.openAttemptId && q.kind === 'spec' && <a className="btn ghost sm" href={`#/training/quiz/${q.my.openAttemptId}`}>{t('bars.continue')}</a>}
            </div>
          </div>
        ))}
      </div>
      {opening && (
        <Modal title={opening.title} sub={t('bars.options')} onClose={() => setOpening(null)}
          footer={<>
            {list.canPublish && onPublish && <button className="btn ghost" onClick={() => publish(opening)}><Icon name="plus" />{t('bars.publish')}</button>}
            <span className="spacer" />
            <button className="btn primary" disabled={busy} onClick={() => start(opening, o, true)}>{t('bars.start')}</button>
          </>}>
          <SpecOptions o={o} set={set} sections={['Cocktails', 'Mocktails']} />
        </Modal>
      )}
    </div>
  );
}

/** A typed answer while taking a quiz: an amount (with its unit), a name, or every line of a drink. */
export function TypedAnswer({ q, value, onChange, disabled }) {
  const t = useT();
  if (q.input === 'lines') {
    const v = value && typeof value === 'object' ? value : {};
    return (
      <div className="bt-lines">
        {q.lines.map((l) => {
          const res = q.lineResults?.find((x) => x.id === l.id);
          const amountBlank = l.blank && l.field !== 'name';
          const nameBlank = l.blank && l.field === 'name';
          const input = (
            <input className={`input sm ${amountBlank ? 'bt-amt' : 'bt-name'} ${res ? (res.correct ? 'ok' : 'bad') : ''}`} value={res ? res.given : v[l.id] || ''} disabled={disabled || !!res}
              inputMode={amountBlank ? 'decimal' : 'text'} aria-label={amountBlank ? `${t('bars.typeAmount')}: ${l.name}` : t('bars.typeAnswer')}
              onChange={(e) => onChange({ ...v, [l.id]: e.target.value })} />
          );
          return (
            <div key={l.id} className="bt-line">
              {amountBlank ? input : <span className="bt-amt-text">{l.amount}</span>}
              <span className="bt-unit">{l.unit}</span>
              {nameBlank ? input : <span className="bt-line-name">{l.name}{l.note ? `, ${l.note}` : ''}</span>}
              {res && !res.correct && <span className="small tr-wrong-text">{t('bars.lineWrong', { answer: res.right })}</span>}
              {res?.correct && <Icon name="check" size={14} style={{ color: 'var(--ok)' }} />}
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div className="row bt-typed">
      <input className="input" autoFocus value={value || ''} disabled={disabled} inputMode={q.input === 'amount' ? 'decimal' : 'text'} autoComplete="off" autoCapitalize="off"
        aria-label={q.input === 'amount' ? t('bars.typeAmount') : t('bars.typeAnswer')} placeholder={q.input === 'amount' ? '1 1/2' : t('bars.typeAnswer')}
        onChange={(e) => onChange(e.target.value)} />
      {q.input === 'amount' && q.unit && <span className="bt-unit">{q.unit}</span>}
    </div>
  );
}
