// Recipe study (core/recipe-study.js): fill in the measurements on the bar's drinks. Every blank right is a pass; three
// passes masters the drink. Route: #/recipes/study. Answers are checked by the server.
import React, { useEffect, useMemo, useState } from 'react';
import { useApp, Icon, Empty } from '../ui.jsx';
import { useT, translateError } from '../i18n/index.js';
import { AmountChips } from './QuizPhone.jsx';
import { normalizeAmount } from '../../../core/study-phone.js';
import '../cardmode.css';

const unitLabel = (t, u) => (u ? (t(`recipes.units.${u}`) === `recipes.units.${u}` ? u : t(`recipes.units.${u}`)) : '');

export default function RecipeStudy() {
  const t = useT();
  const { call, toast } = useApp();
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('todo'); // todo | mastered | all
  const [openId, setOpenId] = useState(null);
  const load = () => call('recipes.study.get').then(setData).catch((e) => toast(translateError(e.message), 'bad'));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => (data?.drinks || []).filter((d) => filter === 'all' || (filter === 'mastered' ? d.mastered : !d.mastered)), [data, filter]);
  const resetAll = async () => {
    if (!window.confirm(t('recipes.study.resetAllConfirm'))) return;
    try { setData(await call('recipes.study.reset', {})); setOpenId(null); } catch (e) { toast(translateError(e.message), 'bad'); }
  };
  const drink = data?.drinks.find((d) => d.id === openId);
  if (drink) return <Drill key={drink.id} d={drink} need={data.passesToMaster} onBack={() => { setOpenId(null); load(); }} onNext={() => { const list = shown.filter((x) => x.id !== drink.id); load(); setOpenId(list[0]?.id || null); }} />;
  return (
    <div className="rcp">
      <div className="rcp-head">
        <div className="rcp-head-text">
          <h2>{t('recipes.study.title')}</h2>
          <div className="help">{t('recipes.study.intro', { count: data?.passesToMaster ?? 3 })}</div>
        </div>
        <div className="rcp-head-btns">
          <a className="btn sm" href="#/recipes"><Icon name="book" />{t('recipes.title')}</a>
          {data && <button className="btn sm" onClick={resetAll}>{t('recipes.study.resetAll')}</button>}
        </div>
      </div>
      {data && <div className="help"><b>{t('recipes.study.progress', { mastered: data.mastered, total: data.total })}</b></div>}
      <div className="rcp-bar">
        <div className="seg" role="tablist">
          {['todo', 'mastered', 'all'].map((k) => <button key={k} type="button" role="tab" aria-selected={filter === k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{t(`recipes.study.f_${k}`)}</button>)}
        </div>
        {shown.length > 0 && <button className="btn primary sm" onClick={() => setOpenId(shown[0].id)}>{t('recipes.study.start')}</button>}
      </div>
      {!data ? <div className="help">…</div> : !shown.length ? <Empty icon="book" title={data.total ? t('recipes.study.noneHere') : t('recipes.study.none')} /> : (
        <div className="rcp-grid">
          {shown.map((d) => (
            <button key={d.id} type="button" className="card rcp-card" onClick={() => setOpenId(d.id)}>
              <strong>{d.name}</strong>
              <span className="muted">{d.section}</span>
              <span>{d.mastered ? <span className="badge ok">{t('recipes.study.mastered')}</span> : t('recipes.study.passes', { passes: d.passes, need: data.passesToMaster })}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Drill({ d, need, onBack, onNext }) {
  const t = useT();
  const { call, toast } = useApp();
  const [answers, setAnswers] = useState({});
  const [result, setResult] = useState(null);
  const [state, setState] = useState(d);
  // The quick-pour chips fill the blank last tapped into (or the first empty one).
  const blanks = d.ingredients.filter((i) => i.blank);
  const [focus, setFocus] = useState(null);
  const target = blanks.find((i) => i.id === focus) || blanks.find((i) => !answers[i.id]) || blanks[0];
  const byId = Object.fromEntries((result?.results || []).map((r) => [r.id, r]));
  const check = async (e) => {
    e.preventDefault();
    try { const r = await call('recipes.study.check', { id: d.id, answers }); setResult(r); setState((s) => ({ ...s, ...r })); if (r.justMastered) toast(t('recipes.study.justMastered', { name: d.name }), 'ok'); }
    catch (err) { toast(translateError(err.message), 'bad'); }
  };
  const again = () => { setAnswers({}); setResult(null); };
  const reset = async () => { try { await call('recipes.study.reset', { id: d.id }); setState((s) => ({ ...s, passes: 0, mastered: false })); again(); } catch (err) { toast(translateError(err.message), 'bad'); } };
  return (
    <div className="rcp">
      <div className="rcp-head">
        <div className="rcp-head-text">
          <h2>{d.name}</h2>
          <div className="help">{state.mastered ? t('recipes.study.mastered') : t('recipes.study.passes', { passes: state.passes, need })}</div>
        </div>
        <div className="rcp-head-btns">
          <button className="btn sm" onClick={onBack}>{t('recipes.study.back')}</button>
          {(state.passes > 0 || state.mastered) && <button className="btn sm" onClick={reset}>{t('recipes.study.resetOne')}</button>}
        </div>
      </div>
      <form className="card card-pad rcp-card-body" onSubmit={check}>
        <h3>{t('recipes.ingredients')}</h3>
        <ul className="rcp-ings">
          {d.ingredients.map((i) => {
            const r = byId[i.id];
            return (
              <li key={i.id}>
                <span className="rcp-amt">
                  {i.blank ? (
                    <input className={`input rcp-blank ${target?.id === i.id && !result ? 'rcp-target' : ''}`} style={{ width: '5.5em' }} inputMode="decimal" autoComplete="off" aria-label={i.name} disabled={!!result}
                      value={answers[i.id] || ''} onFocus={() => setFocus(i.id)} onBlur={(e) => { const v = normalizeAmount(e.target.value); if (v !== e.target.value) setAnswers((a) => ({ ...a, [i.id]: v })); }}
                      onChange={(e) => setAnswers((a) => ({ ...a, [i.id]: e.target.value }))} />
                  ) : i.amount}
                  {' '}{unitLabel(t, i.unit)}
                </span>
                <span className="rcp-ing-name">
                  {i.name}{i.note && <span className="muted"> ({i.note})</span>}
                  {r && (r.correct ? <span className="badge ok rcp-flag">✓</span> : <span className="badge bad rcp-flag">{t('recipes.study.answer', { amount: `${r.amount} ${unitLabel(t, r.unit)}`.trim() })}</span>)}
                </span>
              </li>
            );
          })}
        </ul>
        {!result && target && (
          <div className="rcp-chips">
            <div className="small muted">{target.name}</div>
            <AmountChips value={answers[target.id] || ''} onPick={(c) => {
              setAnswers((a) => ({ ...a, [target.id]: c }));
              const next = blanks.find((x) => x.id !== target.id && !answers[x.id]); // then on to the next empty blank
              if (next) setFocus(next.id);
            }} />
          </div>
        )}
        {d.method.length > 0 && (<><h3>{t('recipes.method')}</h3><ol className="rcp-steps">{d.method.map((s, n) => <li key={n}>{s}</li>)}</ol></>)}
        <dl className="rcp-facts">
          {d.glass && <><dt>{t('recipes.glass')}</dt><dd>{d.glass}</dd></>}
          {d.garnish && <><dt>{t('recipes.garnish')}</dt><dd>{d.garnish}</dd></>}
        </dl>
        {result && <div className={`help ${result.passed ? 'ok' : 'bad'}`}><b>{result.passed ? t('recipes.study.passed') : t('recipes.study.missed', { right: result.right, total: result.total })}</b></div>}
        <div className="rcp-head-btns">
          {!result ? <button className="btn primary" type="submit">{t('recipes.study.check')}</button> : (<>
            <button className="btn" type="button" onClick={again}>{t('recipes.study.tryAgain')}</button>
            <button className="btn primary" type="button" onClick={onNext}>{t('recipes.study.next')}</button>
          </>)}
        </div>
      </form>
    </div>
  );
}
