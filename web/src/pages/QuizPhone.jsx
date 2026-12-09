// Quizzes made easy on a phone (pages/TrainingQuiz.jsx uses these):
//   TypedField     a typed answer with big targets: an amount opens the number keypad and has quick-pour chips
//                  (.25 .5 .75 1 1.5 2); a name (ingredient, glass, garnish, method) gets suggestions from the whole list
//                  of known names (study.autoDeck's spec cards, all of them, so they never point at the answer)
//   LinesStepper   a full spec one line at a time (phones), with dots to jump between the blanks
//   LinesReview    a full spec after it's checked: each line right or wrong, with the right answer
//   RetryMissed    "Retry missed" on the results: the questions missed, again, checked on the device (core/study-phone.js
//                  gradeRetry: the answers are already shown once a quiz is handed in)
//   MissedDeck     "Study these cards": the missed questions as flashcards in Card mode (pages/CardMode.jsx)
// Words: web/src/i18n/en-cardmode.js (quizPhone.*) and training-strings.js.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useApp, Icon } from '../ui.jsx';
import { useT as useI18nT } from '../i18n/index.js';
import { Photo, TIcon, useT } from './TrainingShared.jsx';
import { CardStage, useMedia, PHONE_LANDSCAPE } from './CardMode.jsx';
import { AMOUNT_CHIPS, chipMatches, normalizeAmount, suggestionPool, poolFor, suggestNames, gradeRetry, retryableQuestions, missedQuestions } from '../../../core/study-phone.js';

/** Is this a phone (narrow, or a phone held sideways)? */
export const usePhone = () => useMedia(`(max-width: 640px), ${PHONE_LANDSCAPE}`);

/** While a quiz is being taken: the app's bottom bar steps aside so "Next" sits at the bottom of the screen. */
export function useQuizFocus(on = true) {
  useEffect(() => {
    if (!on) return undefined;
    document.documentElement.classList.add('sb-quizfocus');
    return () => document.documentElement.classList.remove('sb-quizfocus');
  }, [on]);
}

/**
 * The names to suggest while typing: every ingredient, glass and garnish on the spec cards (Cocktails and Mocktails, every
 * bar), loaded once when a quiz has a typed name. null until loaded (or when there's nothing to load).
 */
export function useSuggestionPool(questions, lang) {
  const { call } = useApp();
  const [pool, setPool] = useState(null);
  const wants = (questions || []).some((q) => q.input === 'text' || (q.input === 'lines' && q.lines?.some((l) => l.blank && l.field === 'name')));
  useEffect(() => {
    if (!wants) return undefined;
    let live = true;
    Promise.all(['cocktails', 'mocktails'].map((id) => call('study.autoDeck', { id }).catch(() => ({ cards: [] }))))
      .then((decks) => { if (live) setPool(suggestionPool(decks.flatMap((d) => d.cards.map((c) => c.spec).filter(Boolean)), lang)); });
    return () => { live = false; };
  }, [wants, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  return pool;
}

/** Tap a pour instead of typing it. */
export function AmountChips({ value, onPick, disabled }) {
  const t = useI18nT();
  return (
    <div className="qz-chips" role="group" aria-label={t('quizPhone.quickAmounts')}>
      {AMOUNT_CHIPS.map((c) => {
        const on = chipMatches(value, c);
        return <button key={c} type="button" className={`qz-chip ${on ? 'on' : ''}`} aria-pressed={on} disabled={disabled} onClick={() => onPick(c)}>{c}</button>;
      })}
    </div>
  );
}

/** Names that match what's typed, to tap. */
export function NameSuggestions({ list, value, onPick, disabled }) {
  const t = useI18nT();
  const shown = disabled ? [] : suggestNames(list, value, 6);
  if (!shown.length) return null;
  return (
    <ul className="qz-suggest" aria-label={t('quizPhone.suggestions')}>
      {shown.map((n) => <li key={n}><button type="button" onClick={() => onPick(n)}>{n}</button></li>)}
    </ul>
  );
}

/** One typed answer: an amount (keypad, chips, its unit) or a name (suggestions). kind: 'amount' | 'name'. */
export function TypedField({ kind, type, unit, value, onChange, disabled, pool, label, autoFocus = true, onEnter }) {
  const t = useI18nT();
  const amount = kind === 'amount';
  const ref = useRef(null);
  return (
    <div className="qz-field">
      <div className="row bt-typed">
        <input ref={ref} className="input" autoFocus={autoFocus} value={value || ''} disabled={disabled} autoComplete="off" autoCapitalize={amount ? 'off' : 'words'} autoCorrect="off" spellCheck={false}
          inputMode={amount ? 'decimal' : 'text'} enterKeyHint={onEnter ? 'next' : 'done'}
          aria-label={label || (amount ? t('bars.typeAmount') : t('bars.typeAnswer'))} placeholder={amount ? '1 1/2' : t('bars.typeAnswer')}
          onKeyDown={(e) => { if (e.key === 'Enter' && onEnter) { e.preventDefault(); onEnter(); } }}
          onChange={(e) => onChange(e.target.value)} onBlur={(e) => { if (amount && e.target.value) onChange(normalizeAmount(e.target.value)); }} />
        {amount && unit && <span className="bt-unit">{unit}</span>}
      </div>
      {amount ? <AmountChips value={value} disabled={disabled} onPick={(c) => { onChange(c); ref.current?.blur(); }} />
        : <NameSuggestions list={poolFor(pool, type)} value={value} disabled={disabled} onPick={(n) => onChange(n)} />}
    </div>
  );
}

/** A line of a spec as it reads, the blank showing as ___ (or what's typed). */
function LineText({ l, typed }) {
  const amt = l.blank && l.field !== 'name' ? <span className="qz-blank">{typed || '___'}</span> : <b>{l.amount}</b>;
  const name = l.blank && l.field === 'name' ? <span className="qz-blank">{typed || '___'}</span> : <span>{l.name}{l.note ? `, ${l.note}` : ''}</span>;
  return <span className="qz-line-text">{amt}{l.unit && <span className="bt-unit">{l.unit}</span>}{name}</span>;
}

/** A full spec, one blank line at a time. value: { lineId: text }. onDone: Enter on the last blank. */
export function LinesStepper({ q, value, onChange, disabled, pool, onDone }) {
  const t = useI18nT();
  const v = value && typeof value === 'object' ? value : {};
  const blanks = q.lines.filter((l) => l.blank);
  const [k, setK] = useState(() => Math.max(0, blanks.findIndex((l) => !String(v[l.id] || '').trim())));
  const at = Math.min(k, blanks.length - 1);
  const l = blanks[at];
  if (!l) return null;
  const go = (n) => setK(Math.max(0, Math.min(blanks.length - 1, n)));
  return (
    <div className="qz-step">
      <div className="qz-step-head">
        <span>{t('quizPhone.lineOf', { n: at + 1, total: blanks.length })}</span>
        <span className="spacer" />
        <div className="qz-dots">
          {blanks.map((b, j) => (
            <button key={b.id} type="button" className={`qz-dot ${j === at ? 'on' : String(v[b.id] || '').trim() ? 'filled' : ''}`} onClick={() => go(j)}
              aria-label={t('quizPhone.goToLine', { n: j + 1 })} aria-current={j === at ? 'step' : undefined}>{j + 1}</button>
          ))}
        </div>
      </div>
      <ul className="qz-context" aria-hidden="true">
        {q.lines.map((x) => <li key={x.id} className={x.id === l.id ? 'cur' : ''}><LineText l={x} typed={x.blank ? v[x.id] : ''} /></li>)}
      </ul>
      <div className="qz-line-big">
        <LineText l={l} typed={v[l.id]} />
        <TypedField key={l.id} kind={l.field === 'name' ? 'name' : 'amount'} type="specIngredient" unit={l.field === 'name' ? '' : l.unit} value={v[l.id] || ''} disabled={disabled} pool={pool}
          label={l.field === 'name' ? t('bars.typeAnswer') : `${t('bars.typeAmount')}: ${l.name}`}
          onChange={(x) => onChange({ ...v, [l.id]: x })} onEnter={() => (at < blanks.length - 1 ? go(at + 1) : onDone?.())} />
      </div>
      <div className="qz-step-nav">
        <button type="button" className="btn" disabled={at === 0} onClick={() => go(at - 1)}><Icon name="left" />{t('quizPhone.prevLine')}</button>
        <button type="button" className="btn" disabled={at === blanks.length - 1} onClick={() => go(at + 1)}>{t('quizPhone.nextLine')}<Icon name="right" /></button>
      </div>
    </div>
  );
}

/** A checked full spec: every line, the blanks marked right or wrong with the right answer. results: [{ id, correct, right, given? }]. */
export function LinesReview({ q, results, given }) {
  const t = useI18nT();
  const g = given && typeof given === 'object' ? given : {};
  return (
    <div>
      <div className="tr-kicker" style={{ marginBottom: 6 }}>{t('quizPhone.yourLines')}</div>
      <ul className="qz-review">
        {q.lines.map((l) => {
          const r = (results || []).find((x) => x.id === l.id);
          const typed = r?.given ?? g[l.id] ?? '';
          const cls = !l.blank || !r ? 'plain' : r.correct ? 'ok' : 'bad';
          return (
            <li key={l.id} className={cls}>
              <span className="qz-mark" aria-label={cls === 'ok' ? t('quizPhone.right') : cls === 'bad' ? t('quizPhone.wrong') : undefined}>{cls === 'ok' ? <Icon name="check" size={13} /> : cls === 'bad' ? <Icon name="x" size={13} /> : null}</span>
              <span>
                <LineText l={l} typed={l.blank ? (typed || '—') : ''} />
                {cls === 'bad' && <div className="small tr-wrong-text">{t('quizPhone.rightIs', { answer: r.right })}</div>}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Multiple choice: big buttons. state per choice from the answer once it's in. */
export function Choices({ q, picked, correctId, reveal, disabled, onPick }) {
  return (
    <div className="tr-choices">
      {q.choices.map((c) => {
        const mine = picked === c.id;
        const state = reveal ? (c.id === correctId ? 'right' : mine ? 'wrong' : 'dim') : mine ? 'picked' : '';
        return (
          <button key={c.id} type="button" className={`tr-choice ${state}`} disabled={disabled || reveal} onClick={() => onPick(c.id)} aria-pressed={mine}>
            <span className="tr-choice-mark">{state === 'right' ? <Icon name="check" size={16} /> : state === 'wrong' ? <Icon name="x" size={16} /> : c.id.toUpperCase()}</span>
            <span>{c.text}</span>
          </button>
        );
      })}
    </div>
  );
}

const filled = (v) => (v && typeof v === 'object' ? Object.values(v).some((x) => String(x || '').trim()) : !!String(v || '').trim());

/** "Retry missed": the missed questions again, one per screen, checked here. onBack: to the results. */
export function RetryMissed({ att, pool, onBack, onStudy }) {
  const t = useT();
  const ti = useI18nT();
  const phone = usePhone();
  const [list, setList] = useState(() => retryableQuestions(att));
  const [k, setK] = useState(0);
  const [given, setGiven] = useState({});
  const [graded, setGraded] = useState({});
  useQuizFocus(true);
  const q = list[k];
  const top = useRef(null);
  const go = (n) => { setK(n); top.current?.scrollIntoView?.({ block: 'start' }); };
  if (!q) {
    const right = list.filter((x) => graded[x.key]?.correct).length;
    const still = list.filter((x) => !graded[x.key]?.correct);
    return (
      <div className="tr-take">
        <div className={`card tr-score ${right === list.length ? 'pass' : 'fail'}`}>
          <div className="tr-kicker">{att.title}</div>
          <div className="tr-score-big num">{right}/{list.length}</div>
          <div aria-live="polite">{right === list.length ? ti('quizPhone.allRightNow') : ti('quizPhone.retryDone', { right, total: list.length })}</div>
          <div className="qz-results-actions">
            {still.length > 0 && <button className="btn primary" onClick={() => { setList(still); setGiven({}); setGraded({}); go(0); }}>{ti('quizPhone.retryAgain')}</button>}
            <button className="btn" onClick={onStudy}><TIcon name="cards" />{ti('quizPhone.studyThese')}</button>
            <button className="btn" onClick={onBack}><Icon name="left" />{ti('quizPhone.backToResults')}</button>
          </div>
        </div>
      </div>
    );
  }
  const g = graded[q.key];
  const check = (v = given[q.key]) => { if (!g && (q.input ? filled(v) : v)) setGraded({ ...graded, [q.key]: gradeRetry(q, v) }); };
  const last = k === list.length - 1;
  return (
    <div className="tr-take" ref={top}>
      <div className="tr-take-head">
        <button type="button" className="btn sm ghost icon" onClick={onBack} aria-label={ti('quizPhone.backToResults')}><Icon name="x" /></button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="tr-take-title">{ti('quizPhone.retryTitle', { count: list.length })}</div>
          <div className="small muted num">{t.questionOf(k + 1, list.length)}</div>
        </div>
      </div>
      <div className="progress tr-progress"><div style={{ width: `${(Object.keys(graded).length / list.length) * 100}%` }} /></div>
      <div className="card tr-q qz-two">
        <div className="qz-ask">
          {q.photo && <Photo attemptId={att.id} qKey={q.key} alt="" className="tr-q-photo" />}
          <div className="tr-q-prompt">{q.prompt}</div>
        </div>
        <div className="qz-answers">
          {q.input === 'lines' ? (
            g ? <LinesReview q={q} results={g.lines.map((x) => ({ ...x, given: (given[q.key] || {})[x.id] }))} />
              : phone ? <LinesStepper key={q.key} q={q} value={given[q.key]} onChange={(v) => setGiven({ ...given, [q.key]: v })} pool={pool} onDone={() => check()} />
                : <DeskLines q={q} value={given[q.key]} onChange={(v) => setGiven({ ...given, [q.key]: v })} />
          ) : q.input ? (
            <form onSubmit={(e) => { e.preventDefault(); check(); }}>
              <TypedField key={q.key} kind={q.input === 'amount' ? 'amount' : 'name'} type={q.type} unit={q.unit} value={given[q.key] || ''} disabled={!!g} pool={pool}
                onChange={(v) => setGiven({ ...given, [q.key]: v })} />
            </form>
          ) : <Choices q={q} picked={given[q.key]} correctId={q.correctId} reveal={!!g} onPick={(id) => { setGiven({ ...given, [q.key]: id }); check(id); }} />}
          {q.input && !g && <button type="button" className="btn primary" disabled={!filled(given[q.key])} onClick={() => check()}><Icon name="check" />{ti('bars.check')}</button>}
          <div aria-live="polite">
            {g && (
              <div className={`alert ${g.correct ? 'ok' : 'bad'}`}>
                <Icon name={g.correct ? 'check' : 'x'} size={16} />
                <span><b>{g.correct ? t.right : t.notQuite}</b>{!g.correct && q.input !== 'lines' && g.right ? <> {t.answerWas(g.right)}</> : null}{q.explain ? <> {q.explain}</> : null}</span>
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="tr-take-nav">
        <button className="btn" disabled={k === 0} onClick={() => go(k - 1)}><Icon name="left" />{t.back}</button>
        <span className="spacer" />
        <button className="btn primary" disabled={!g} onClick={() => go(k + 1)}>{last ? t.seeScore : t.next}<Icon name="right" /></button>
      </div>
    </div>
  );
}

/** The whole spec's blanks as a grid (computers). */
export function DeskLines({ q, value, onChange, disabled }) {
  const t = useI18nT();
  const v = value && typeof value === 'object' ? value : {};
  return (
    <div className="bt-lines">
      {q.lines.map((l) => {
        const amountBlank = l.blank && l.field !== 'name';
        const nameBlank = l.blank && l.field === 'name';
        const input = (
          <input className={`input sm ${amountBlank ? 'bt-amt' : 'bt-name'}`} value={v[l.id] || ''} disabled={disabled} autoComplete="off"
            inputMode={amountBlank ? 'decimal' : 'text'} aria-label={amountBlank ? `${t('bars.typeAmount')}: ${l.name}` : t('bars.typeAnswer')}
            onChange={(e) => onChange({ ...v, [l.id]: e.target.value })} />
        );
        return (
          <div key={l.id} className="bt-line">
            {amountBlank ? input : <span className="bt-amt-text">{l.amount}</span>}
            <span className="bt-unit">{l.unit}</span>
            {nameBlank ? input : <span className="bt-line-name">{l.name}{l.note ? `, ${l.note}` : ''}</span>}
          </div>
        );
      })}
    </div>
  );
}

/** "Study these cards": the missed questions as flashcards, opened in Card mode. */
export function MissedDeck({ att, onClose }) {
  const t = useT();
  const ti = useI18nT();
  const list = useMemo(() => missedQuestions(att), [att]);
  const [i, setI] = useState(0);
  const [open, setOpen] = useState(false);
  const step = (d) => { setOpen(false); setI((x) => Math.max(0, Math.min(list.length, x + d))); };
  const q = list[i];
  const answerOf = (x) => (x.input ? x.rightText || '' : x.choices.find((c) => c.id === x.correctId)?.text || '');
  const card = q && {
    key: q.key,
    front: <>
      {q.photo && <Photo attemptId={att.id} qKey={q.key} alt="" className="st-photo" />}
      <div className="st-name">{q.prompt}</div>
    </>,
    back: <div className="st-answer">
      <div className="tr-pre" style={{ fontWeight: 800 }}>{answerOf(q)}</div>
      {q.explain && <div className="small" style={{ marginTop: 6 }}>{q.explain}</div>}
    </div>,
  };
  const done = (
    <div className="st-done">
      <Icon name="check" size={28} />
      <div className="st-done-text">{list.length ? ti('flashcards.deckDone', { count: list.length }) : ti('quizPhone.nothingMissed')}</div>
      <div className="row wrap" style={{ gap: 8, justifyContent: 'center' }}>
        {list.length > 0 && <button className="btn primary" onClick={() => { setI(0); setOpen(false); }}>{ti('flashcards.startAgain')}</button>}
        <button className="btn" onClick={onClose}>{t.close}</button>
      </div>
    </div>
  );
  return (
    <CardStage startFull onClose={onClose} card={card} done={done} n={i + 1} total={list.length} open={open} onFlip={setOpen}
      onNext={() => step(1)} onPrev={() => step(-1)} onSkip={() => step(1)}
      onKnow={() => step(1)} onPractice={() => step(1)} />
  );
}
