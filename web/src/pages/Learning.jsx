// Learning (core/learning.js): #/learning
//   My learning (everyone): policies to sign, my onboarding checklist, points & badges, the leaderboard
//   AI quizzes (quizAuthor): drafts, "New AI quiz", the editor, publish          #/learning/quiz/<draftId>
//   Policy builder (policyBuilder): topics, the chat and the EN/ES draft, versions #/learning/policy/<id>
//   Team (onboardingManage): who signed what, onboarding checklists, points & badges settings
//   Read and sign one policy (everyone)                                            #/learning/sign/<pageId>
// PersonLearning is the box in Team → person (quizzes, signatures, checklist, points). The server decides who sees what.
import React, { useEffect, useMemo, useState } from 'react';
import { useApp, Icon, Empty, Modal, Field, useAction } from '../ui.jsx';
import { useT, prettyDate, stampDay } from '../i18n/index.js';
import { Markdown } from './TrainingShared.jsx';
import '../learning.css';

const pick = (v, lang) => (v && typeof v === 'object' ? (lang === 'es' && v.es ? v.es : v.en || '') : v || '');
const SOURCES = ['menu', 'recipes', 'policy'];

export default function Learning({ parts = [] }) {
  const t = useT();
  const { has } = useApp();
  const tab = parts[1] || 'mine';
  if (tab === 'sign' && parts[2]) return <SignPage pageId={decodeURIComponent(parts[2])} />;
  if (tab === 'quiz' && parts[2] && has('quizAuthor')) return <QuizEditor id={decodeURIComponent(parts[2])} />;
  if (tab === 'policy' && parts[2] && has('policyBuilder')) return <PolicyBuilder id={decodeURIComponent(parts[2])} />;
  const tabs = [
    { key: 'mine', icon: 'user', show: true },
    { key: 'quizzes', icon: 'sparkle', show: has('quizAuthor') },
    { key: 'policies', icon: 'message', show: has('policyBuilder') },
    { key: 'team', icon: 'users', show: has('onboardingManage') },
  ].filter((x) => x.show);
  const current = tabs.some((x) => x.key === tab) ? tab : 'mine';
  return (
    <div className="col lr-page" style={{ gap: 12 }}>
      {tabs.length > 1 && (
        <div className="tabs" role="tablist" style={{ marginBottom: 0 }}>
          {tabs.map((x) => (
            <button key={x.key} role="tab" aria-selected={current === x.key} className={current === x.key ? 'on' : ''} onClick={() => { location.hash = `#/learning/${x.key}`; }}>
              <Icon name={x.icon} size={15} />{t(`learning.tab_${x.key}`)}
            </button>
          ))}
        </div>
      )}
      {current === 'mine' && <MyLearning />}
      {current === 'quizzes' && <QuizStudio />}
      {current === 'policies' && <PolicyStudio />}
      {current === 'team' && <TeamProgress />}
    </div>
  );
}

// ---------------------------------------------------------------- my learning

function MyLearning() {
  const t = useT();
  const { call, version } = useApp();
  const [sign, setSign] = useState(null);
  const [onb, setOnb] = useState(null);
  const [run, busy] = useAction();
  useEffect(() => {
    call('signoffs.list').then(setSign).catch(() => setSign({ pages: [] }));
    call('onboarding.my.get').then(setOnb).catch(() => setOnb({ checklists: [] }));
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!sign || !onb) return <div className="empty">{t('common.loading')}</div>;
  const toSign = sign.pages.filter((p) => p.status !== 'signed');
  const signed = sign.pages.filter((p) => p.status === 'signed');
  const startQuiz = async (quizId) => {
    const att = await run(() => call('quiz.start', { quizId }));
    if (att) location.hash = `#/training/quiz/${att.id}`;
  };
  return (
    <>
      <div className="help" style={{ margin: 0 }}>{t('learning.mineHelp')}</div>
      <div className="card card-pad col" style={{ gap: 8 }}>
        <div className="row"><b style={{ flex: 1 }}><Icon name="edit" size={15} /> {t('learning.toSignTitle')}</b>
          {toSign.length > 0 && <span className={`badge ${sign.overdue ? 'bad' : 'warn'}`}>{t('learning.toSignCount', { count: toSign.length })}</span>}</div>
        {!sign.pages.length && <div className="small muted">{t('learning.nothingToSign')}</div>}
        {toSign.map((p) => (
          <a key={p.pageId} className="list-item lr-row" href={`#/learning/sign/${p.pageId}`}>
            <span style={{ flex: 1, minWidth: 0 }}><b>{p.title}</b><div className="small muted">{p.previousAt ? t('learning.signAgain') : t('learning.newPolicy')}</div></span>
            <span className={`badge ${p.status === 'overdue' ? 'bad' : 'warn'}`}>{p.status === 'overdue' ? t('learning.overdueSince', { date: prettyDate(p.due) }) : t('learning.dueOn', { date: prettyDate(p.due) })}</span>
            <Icon name="right" size={16} />
          </a>
        ))}
        {signed.length > 0 && (
          <details>
            <summary className="small muted">{t('learning.signedCount', { count: signed.length })}</summary>
            {signed.map((p) => (
              <a key={p.pageId} className="list-item lr-row" href={`#/learning/sign/${p.pageId}`}>
                <Icon name="check" size={15} /><span style={{ flex: 1 }}>{p.title}</span><span className="small muted">{stampDay(p.at)}</span>
              </a>
            ))}
          </details>
        )}
      </div>
      {onb.checklists.map((cl) => (
        <div key={cl.id} className="card card-pad col" style={{ gap: 8 }}>
          <div className="row wrap" style={{ gap: 8 }}>
            <b style={{ flex: 1 }}><Icon name="check" size={15} /> {cl.planName}</b>
            {cl.complete ? <span className="badge ok">{t('learning.complete')}</span>
              : <span className={`badge ${cl.overdue ? 'bad' : ''}`}>{cl.dueDate ? t('learning.dueOn', { date: prettyDate(cl.dueDate) }) : ''}</span>}
          </div>
          <div className="row" style={{ gap: 8 }}>
            <div className={`progress ${cl.done < cl.total ? 'low' : ''}`}><div style={{ width: `${cl.total ? (cl.done / cl.total) * 100 : 0}%` }} /></div>
            <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{t('learning.stepsDone', { done: cl.done, total: cl.total })}</span>
          </div>
          {cl.items.map((it) => (
            <div key={`${it.kind}:${it.id}`} className="list-item lr-row">
              <Icon name={it.done ? 'check' : it.kind === 'quiz' ? 'sparkle' : 'edit'} size={15} />
              <span style={{ flex: 1, minWidth: 0 }}>{it.title}<div className="small muted">{t(it.kind === 'quiz' ? 'learning.stepQuiz' : it.sign ? 'learning.stepSign' : 'learning.stepRead')}</div></span>
              {it.done ? <span className="small muted">{stampDay(it.at)}</span>
                : it.kind === 'quiz' ? <button className="btn sm primary" disabled={busy} onClick={() => startQuiz(it.id)}>{t('learning.takeQuiz')}</button>
                  : <a className="btn sm primary" href={it.sign ? `#/learning/sign/${it.id}` : `#/training/manual/${it.id}`}>{t(it.sign ? 'learning.readSign' : 'learning.read')}</a>}
            </div>
          ))}
        </div>
      ))}
      <MyPoints />
      <Leaderboard />
    </>
  );
}

const BADGE_ICON = { firstQuiz: 'sparkle', quizPro: 'book', perfect: 'star', onTime: 'clock', onboarded: 'check', caughtUp: 'shield' };

/** Points and badges: mine, or someone's on their profile (managers). Nothing while the restaurant has them off. */
function MyPoints({ userId = null, compact = false }) {
  const t = useT();
  const { call, version } = useApp();
  const [p, setP] = useState(null);
  useEffect(() => { call('points.person.get', userId ? { userId } : {}).then(setP).catch(() => setP(null)); }, [userId, version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!p?.enabled) return null;
  return (
    <div className={compact ? 'col' : 'card card-pad col'} style={{ gap: 10 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <b style={{ flex: 1 }}><Icon name="award" size={15} /> {t('learning.pointsTitle')}</b>
        <span className="lr-points"><b>{p.total}</b> {t('learning.pointsTotal')}</span>
        <span className="small muted">{t('learning.pointsRecent', { count: p.recent })}</span>
      </div>
      <div className="lr-badges">
        {p.badges.map((b) => (
          <div key={b.key} className={`lr-badge ${b.earned ? 'on' : ''}`} title={t(`learning.badgeHelp_${b.key}`)}>
            <Icon name={BADGE_ICON[b.key] || 'award'} size={18} />
            <div><b>{t(`learning.badge_${b.key}`)}</b><div className="small muted">{b.earned ? t('learning.earned') : `${b.have}/${b.need}`}</div></div>
          </div>
        ))}
      </div>
      {!compact && p.events.length > 0 && (
        <details>
          <summary className="small muted">{t('learning.howEarned')}</summary>
          {p.events.map((e, i) => <div key={i} className="row small" style={{ gap: 8, padding: '3px 0' }}><span style={{ flex: 1 }}>{t(`learning.ev_${e.kind}`)}</span><span className="muted">{stampDay(e.at)}</span><b>+{e.points}</b></div>)}
        </details>
      )}
    </div>
  );
}

function Leaderboard() {
  const t = useT();
  const { call, version, me } = useApp();
  const [b, setB] = useState(null);
  useEffect(() => { call('points.leaderboard.get').then(setB).catch(() => setB(null)); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!b?.enabled || (!b.visible && !b.preview)) return null;
  return (
    <div className="card card-pad col" style={{ gap: 6 }}>
      <div className="row"><b style={{ flex: 1 }}><Icon name="chart" size={15} /> {t('learning.boardTitle', { days: b.days })}</b></div>
      {b.preview && <div className="alert warn small"><Icon name="eye" size={14} />{t('learning.boardPreview')}</div>}
      {!b.rows.length && <div className="small muted">{t('learning.boardEmpty')}</div>}
      {b.rows.map((r) => (
        <div key={r.userId} className={`row lr-board-row ${r.userId === me.id ? 'me' : ''}`} style={{ gap: 10 }}>
          <span className="lr-rank">{r.rank}</span><span style={{ flex: 1 }}>{r.name}</span>
          {r.badges > 0 && <span className="small muted"><Icon name="award" size={12} /> {r.badges}</span>}
          <b>{t('learning.pts', { count: r.points })}</b>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- read and sign

function SignPage({ pageId }) {
  const t = useT();
  const { call, version, me } = useApp();
  const [p, setP] = useState(null);
  const [typed, setTyped] = useState('');
  const [agree, setAgree] = useState(false);
  const [run, busy] = useAction();
  useEffect(() => { call('signoffs.get', { pageId }).then(setP).catch(() => setP(false)); }, [pageId, version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (p === false) return <Empty icon="alert" title={t('learning.notFound')} />;
  if (!p) return <div className="empty">{t('common.loading')}</div>;
  const sign = () => run(() => call('signoffs.sign', { pageId, typedName: typed }), t('learning.signedThanks'));
  return (
    <div className="col lr-page" style={{ gap: 12, maxWidth: 820 }}>
      <a className="btn sm ghost" style={{ alignSelf: 'flex-start' }} href="#/learning"><Icon name="left" />{t('learning.backToMine')}</a>
      <div className="card card-pad col" style={{ gap: 10 }}>
        <h2 style={{ margin: 0 }}>{p.title}</h2>
        {p.onlyEnglish && <div className="alert small"><Icon name="globe" size={14} />{t('learning.onlyEnglish')}</div>}
        <Markdown text={p.body} />
      </div>
      {p.required && (
        <div className="card card-pad col lr-sign" style={{ gap: 10 }}>
          {p.status === 'signed' ? (
            <div className="row" style={{ gap: 8 }}><Icon name="check" size={18} /><span>{t('learning.signedOn', { name: <b>{p.typedName}</b>, date: stampDay(p.at) })}</span></div>
          ) : (
            <>
              <b>{t('learning.signTitle')}</b>
              <div className="small muted">{p.previousAt ? t('learning.signChanged', { date: stampDay(p.previousAt) }) : t('learning.signHelp')}{' '}
                <span className={p.status === 'overdue' ? 'bad-text' : ''}>{t(p.status === 'overdue' ? 'learning.overdueSince' : 'learning.dueOn', { date: prettyDate(p.due) })}</span></div>
              <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />{t('learning.iAgree')}</label>
              <Field label={t('learning.typeName')} help={t('learning.typeNameHelp', { name: me.name })}>
                <input className="input lr-signature" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="name" placeholder={me.name} style={{ maxWidth: 360 }} />
              </Field>
              <button className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={busy || !agree || typed.trim().length < 2} onClick={sign}><Icon name="edit" />{t('learning.signButton')}</button>
            </>
          )}
        </div>
      )}
      {p.people && <PageSigners status={p.people} pageId={pageId} />}
    </div>
  );
}

function PageSigners({ status, pageId }) {
  const t = useT();
  const { call } = useApp();
  const [run, busy] = useAction();
  return (
    <div className="card card-pad col" style={{ gap: 6 }}>
      <div className="row"><b style={{ flex: 1 }}><Icon name="users" size={15} /> {t('learning.whoSigned', { signed: status.signed, total: status.total })}</b>
        {status.signed < status.total && <button className="btn sm" disabled={busy} onClick={() => run(() => call('signoffs.remind', { pageId }), (r) => t('learning.reminded', { count: r.reminded }))}><Icon name="bell" />{t('learning.remind')}</button>}</div>
      {status.rows.map((r) => <SignerRow key={r.userId} r={r} />)}
    </div>
  );
}
function SignerRow({ r }) {
  const t = useT();
  return (
    <div className="row small lr-signer" style={{ gap: 8 }}>
      <span style={{ flex: 1 }}>{r.name}</span>
      {r.status === 'signed' ? <span className="muted">{t('learning.signedAs', { name: r.typedName, date: stampDay(r.at) })}{r.onTime ? '' : ` · ${t('learning.late')}`}</span>
        : <span className={`badge ${r.status === 'overdue' ? 'bad' : 'warn'}`}>{t(`learning.st_${r.status}`)}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- AI quizzes

function QuizStudio() {
  const t = useT();
  const { call, version } = useApp();
  const [list, setList] = useState(null);
  const [making, setMaking] = useState(false);
  useEffect(() => { call('quizDrafts.list').then(setList).catch(() => setList([])); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!list) return <div className="empty">{t('common.loading')}</div>;
  return (
    <>
      <div className="row wrap" style={{ gap: 8 }}>
        <div className="help" style={{ margin: 0, flex: '1 1 300px' }}>{t('learning.quizHelp')}</div>
        <button className="btn primary" onClick={() => setMaking(true)}><Icon name="sparkle" />{t('learning.newQuiz')}</button>
      </div>
      {!list.length && <Empty icon="sparkle" title={t('learning.noQuizzes')}>{t('learning.noQuizzesHelp')}</Empty>}
      <div className="col" style={{ gap: 8 }}>
        {list.map((d) => (
          <a key={d.id} className="card card-pad row wrap lr-row" href={`#/learning/quiz/${d.id}`} style={{ gap: 10 }}>
            <span style={{ flex: '1 1 220px', minWidth: 0 }}><b>{d.title}</b>
              <div className="small muted">{t(`learning.src_${d.source}`)} · {t('learning.questionCount', { count: d.questions.length })} · {stampDay(d.updatedAt)}</div></span>
            {d.status === 'published' ? <span className="badge ok">{t('learning.published')}</span> : <span className="badge warn">{t('learning.draft')}</span>}
            {d.status === 'published' && <span className="small muted">{t('learning.passedOf', { passed: d.passed, takers: d.takers })}</span>}
            <Icon name="right" size={16} />
          </a>
        ))}
      </div>
      {making && <NewQuiz onClose={() => setMaking(false)} />}
    </>
  );
}

/** "New AI quiz": what it's about, then the AI drafts ten questions. */
function NewQuiz({ onClose }) {
  const t = useT();
  const { call } = useApp();
  const [source, setSource] = useState('menu');
  const [menu, setMenu] = useState(null);
  const [recipes, setRecipes] = useState([]);
  const [manual, setManual] = useState([]);
  const [cats, setCats] = useState([]);
  const [itemIds, setItemIds] = useState([]);
  const [recipeIds, setRecipeIds] = useState([]);
  const [pageId, setPageId] = useState('');
  const [focus, setFocus] = useState('');
  const [title, setTitle] = useState('');
  const [run, busy] = useAction();
  useEffect(() => {
    call('menu.list').then(setMenu).catch(() => setMenu({ items: [], categories: [] }));
    call('recipes.list').then((r) => setRecipes(Array.isArray(r) ? r : r?.recipes || [])).catch(() => {});
    call('manual.list').then((m) => setManual(m.sections.flatMap((s) => s.pages.map((p) => ({ ...p, section: s.title }))))).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (arr, set, v) => set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const go = async () => {
    const d = await run(() => call('quizDrafts.generate', { source, categories: cats, itemIds, recipeIds, pageId, focus, title }));
    if (d) { onClose(); location.hash = `#/learning/quiz/${d.id}`; }
  };
  const ready = source !== 'policy' || pageId;
  return (
    <Modal title={t('learning.newQuiz')} sub={t('learning.newQuizSub')} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>{t('common.cancel')}</button><button className="btn primary" disabled={busy || !ready} onClick={go}><Icon name="sparkle" />{busy ? t('learning.generating') : t('learning.generate')}</button></>}>
      <div className="col" style={{ gap: 12 }}>
        <div className="seg" role="radiogroup">
          {SOURCES.map((s) => <button key={s} role="radio" aria-checked={source === s} className={source === s ? 'on' : ''} onClick={() => setSource(s)}>{t(`learning.src_${s}`)}</button>)}
        </div>
        {source === 'menu' && menu && (
          <>
            <Field label={t('learning.pickSections')} help={t('learning.pickSectionsHelp')}>
              <div className="row wrap" style={{ gap: 6 }}>{menu.categories.map((c) => <button key={c} type="button" className={`chip ${cats.includes(c) ? 'on' : ''}`} onClick={() => toggle(cats, setCats, c)}>{c}</button>)}</div>
            </Field>
            <details><summary className="small">{t('learning.orPickItems', { count: itemIds.length })}</summary>
              <div className="lr-picks">{menu.items.map((i) => <label key={i.id} className="row small" style={{ gap: 6 }}><input type="checkbox" checked={itemIds.includes(i.id)} onChange={() => toggle(itemIds, setItemIds, i.id)} />{i.name}</label>)}</div>
            </details>
          </>
        )}
        {source === 'recipes' && (
          <Field label={t('learning.pickRecipes')} help={t('learning.pickRecipesHelp')}>
            {!recipes.length ? <div className="small muted">{t('learning.noRecipes')}</div>
              : <div className="lr-picks">{recipes.map((r) => <label key={r.id} className="row small" style={{ gap: 6 }}><input type="checkbox" checked={recipeIds.includes(r.id)} onChange={() => toggle(recipeIds, setRecipeIds, r.id)} />{r.name}</label>)}</div>}
          </Field>
        )}
        {source === 'policy' && (
          <Field label={t('learning.pickPage')}>
            <select className="input" value={pageId} onChange={(e) => setPageId(e.target.value)}>
              <option value="">{t('learning.choose')}</option>
              {manual.map((p) => <option key={p.id} value={p.id}>{p.section} · {p.title}</option>)}
            </select>
          </Field>
        )}
        <Field label={t('learning.focus')} help={t('learning.focusHelp')}><input className="input" value={focus} onChange={(e) => setFocus(e.target.value)} maxLength={300} /></Field>
        <Field label={t('learning.quizTitle')} help={t('learning.quizTitleHelp')}><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} /></Field>
        <div className="small muted"><Icon name="lock" size={12} /> {t('learning.privacyQuiz')}</div>
      </div>
    </Modal>
  );
}

const blankQuestion = () => ({ text: '', choices: ['', '', '', ''], correct: 0, explain: '', es: { text: '', choices: ['', '', '', ''], explain: '' } });

function QuizEditor({ id }) {
  const t = useT();
  const { call, version, jobs } = useApp();
  const [d, setD] = useState(null);
  const [f, setF] = useState(null);
  const [es, setEs] = useState(false);
  const [run, busy] = useAction();
  useEffect(() => { call('quizDrafts.get', { id }).then((x) => { setD(x); setF(JSON.parse(JSON.stringify(x))); }).catch(() => setD(false)); }, [id, version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (d === false) return <Empty icon="alert" title={t('learning.notFound')} />;
  if (!d || !f) return <div className="empty">{t('common.loading')}</div>;
  const setQ = (i, patch) => setF({ ...f, questions: f.questions.map((q, k) => (k === i ? { ...q, ...patch } : q)) });
  const setChoice = (i, k, v, lang) => {
    const q = f.questions[i];
    if (lang === 'es') setQ(i, { es: { ...q.es, choices: q.choices.map((_, n) => (n === k ? v : q.es?.choices?.[n] || '')) } });
    else setQ(i, { choices: q.choices.map((c, n) => (n === k ? v : c)) });
  };
  const payload = () => ({ id, title: f.title, es: f.es, passingScore: f.passingScore, dueDate: f.dueDate || null, jobCodeIds: f.jobCodeIds, questions: f.questions });
  const save = () => run(() => call('quizDrafts.save', payload()), t('common.saved'));
  const publish = async () => { const s = await run(() => call('quizDrafts.save', payload())); if (s) await run(() => call('quizDrafts.publish', { id }), t('learning.publishedToast')); };
  const remove = async () => { if (!window.confirm(t('learning.deleteDraftConfirm'))) return; const r = await run(() => call('quizDrafts.delete', { id })); if (r) location.hash = '#/learning/quizzes'; };
  const activeJobs = Object.values(jobs).filter((j) => !j.archived);
  return (
    <div className="col lr-page" style={{ gap: 12, maxWidth: 900 }}>
      <a className="btn sm ghost" style={{ alignSelf: 'flex-start' }} href="#/learning/quizzes"><Icon name="left" />{t('learning.allQuizzes')}</a>
      <div className="card card-pad col" style={{ gap: 10 }}>
        <div className="row wrap" style={{ gap: 8 }}>
          {d.status === 'published' ? <span className="badge ok">{t('learning.published')}</span> : <span className="badge warn">{t('learning.draft')}</span>}
          <span className="small muted">{t(`learning.src_${d.source}`)} · {t('learning.reviewBefore')}</span>
        </div>
        <div className="row wrap" style={{ gap: 10 }}>
          <Field label={t('learning.quizTitle')}><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={80} /></Field>
          <Field label={t('learning.quizTitleEs')}><input className="input" value={f.es?.title || ''} onChange={(e) => setF({ ...f, es: { ...f.es, title: e.target.value } })} maxLength={80} /></Field>
        </div>
        <div className="row wrap" style={{ gap: 10 }}>
          <Field label={t('learning.passingScore')}><input className="input" type="number" min={1} max={100} value={f.passingScore} onChange={(e) => setF({ ...f, passingScore: e.target.value })} style={{ width: 100 }} /></Field>
          <Field label={t('learning.dueDate')}><input className="input" type="date" value={f.dueDate || ''} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
        </div>
        <Field label={t('learning.assignTo')} help={t('learning.assignToHelp')}>
          <div className="row wrap" style={{ gap: 6 }}>{activeJobs.map((j) => <button key={j.id} type="button" className={`chip ${f.jobCodeIds.includes(j.id) ? 'on' : ''}`} onClick={() => setF({ ...f, jobCodeIds: f.jobCodeIds.includes(j.id) ? f.jobCodeIds.filter((x) => x !== j.id) : [...f.jobCodeIds, j.id] })}>{j.name}</button>)}</div>
        </Field>
      </div>
      <div className="row wrap" style={{ gap: 8 }}>
        <b style={{ flex: 1 }}>{t('learning.questionCount', { count: f.questions.length })}</b>
        <div className="seg"><button className={!es ? 'on' : ''} onClick={() => setEs(false)}>English</button><button className={es ? 'on' : ''} onClick={() => setEs(true)}>Español</button></div>
      </div>
      {f.questions.map((q, i) => {
        const side = es ? q.es || {} : q;
        return (
          <div key={i} className="card card-pad col lr-question" style={{ gap: 8 }}>
            <div className="row" style={{ gap: 8 }}>
              <span className="lr-qnum">{i + 1}</span>
              <textarea className="input" rows={2} value={side.text || ''} placeholder={es ? q.text : ''} aria-label={t('learning.question')}
                onChange={(e) => (es ? setQ(i, { es: { ...q.es, text: e.target.value } }) : setQ(i, { text: e.target.value }))} />
              <button className="btn ghost icon sm" aria-label={t('learning.removeQuestion')} onClick={() => setF({ ...f, questions: f.questions.filter((_, k) => k !== i) })}><Icon name="trash" /></button>
            </div>
            {q.choices.map((c, k) => (
              <label key={k} className={`row lr-choice ${q.correct === k ? 'right' : ''}`} style={{ gap: 8 }}>
                <input type="radio" name={`q${i}`} checked={q.correct === k} onChange={() => setQ(i, { correct: k })} aria-label={t('learning.markRight')} />
                <input className="input" value={es ? q.es?.choices?.[k] || '' : c} placeholder={es ? c : t('learning.answer', { n: k + 1 })} onChange={(e) => setChoice(i, k, e.target.value, es ? 'es' : 'en')} />
                {q.correct === k && <span className="badge ok">{t('learning.right')}</span>}
              </label>
            ))}
            <input className="input small" value={side.explain || ''} placeholder={t('learning.explain')} onChange={(e) => (es ? setQ(i, { es: { ...q.es, explain: e.target.value } }) : setQ(i, { explain: e.target.value }))} />
          </div>
        );
      })}
      <button className="btn" style={{ alignSelf: 'flex-start' }} disabled={f.questions.length >= 15} onClick={() => setF({ ...f, questions: [...f.questions, blankQuestion()] })}><Icon name="plus" />{t('learning.addQuestion')}</button>
      <div className="row wrap lr-sticky" style={{ gap: 8 }}>
        <button className="btn ghost" disabled={busy} onClick={remove}><Icon name="trash" />{t('learning.deleteDraft')}</button>
        <span style={{ flex: 1 }} />
        <button className="btn" disabled={busy} onClick={save}>{t('common.save')}</button>
        <button className="btn primary" disabled={busy || !f.questions.length} onClick={publish}><Icon name="send" />{d.status === 'published' ? t('learning.updateQuiz') : t('learning.publish')}</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- policy builder

function PolicyStudio() {
  const t = useT();
  const { call, version, lang } = useApp();
  const [data, setData] = useState(null);
  const [run, busy] = useAction();
  useEffect(() => { call('policies.list').then(setData).catch(() => setData(false)); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (data === false) return <Empty icon="alert" title={t('learning.loadFailed')} />;
  if (!data) return <div className="empty">{t('common.loading')}</div>;
  const start = async (topic) => { const p = await run(() => call('policies.start', { topic })); if (p) location.hash = `#/learning/policy/${p.id}`; };
  return (
    <>
      <div className="help" style={{ margin: 0 }}>{t('learning.policyHelp')}</div>
      <div className="lr-topics">
        {data.topics.map((tp) => (
          <button key={tp.key} className="card card-pad lr-topic" disabled={busy} onClick={() => start(tp.key)}>
            <Icon name={tp.key === 'custom' ? 'plus' : 'message'} size={18} /><b>{pick(tp.title, lang)}</b><span className="small muted">{t('learning.startChat')}</span>
          </button>
        ))}
      </div>
      {data.policies.length > 0 && <b>{t('learning.yourPolicies')}</b>}
      <div className="col" style={{ gap: 8 }}>
        {data.policies.map((p) => (
          <a key={p.id} className="card card-pad row wrap lr-row" href={`#/learning/policy/${p.id}`} style={{ gap: 10 }}>
            <span style={{ flex: '1 1 220px', minWidth: 0 }}><b>{pick(p.title, lang) || pick(p.topicTitle, lang)}</b>
              <div className="small muted">{t('learning.versionN', { v: p.version })} · {stampDay(p.updatedAt)}</div></span>
            {p.status === 'published' ? <span className="badge ok">{t('learning.published')}</span> : <span className="badge warn">{t('learning.draft')}</span>}
            {p.changedSincePublish && <span className="badge">{t('learning.unpublishedChanges')}</span>}
            {p.sign && <span className="small muted">{t('learning.signedOf', { signed: p.sign.signed, total: p.sign.total })}</span>}
            <Icon name="right" size={16} />
          </a>
        ))}
      </div>
    </>
  );
}

function PolicyBuilder({ id }) {
  const t = useT();
  const { call, version, lang } = useApp();
  const [p, setP] = useState(null);
  const [f, setF] = useState(null);
  const [msg, setMsg] = useState('');
  const [side, setSide] = useState(lang === 'es' ? 'es' : 'en');
  const [preview, setPreview] = useState(false);
  const [run, busy] = useAction();
  const load = (x) => { setP(x); setF({ title: { ...x.title }, body: { ...x.body }, dueDays: x.dueDays }); };
  useEffect(() => { call('policies.get', { id }).then(load).catch(() => setP(false)); }, [id, version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (p === false) return <Empty icon="alert" title={t('learning.notFound')} />;
  if (!p || !f) return <div className="empty">{t('common.loading')}</div>;
  const dirty = JSON.stringify({ title: f.title, body: f.body, dueDays: Number(f.dueDays) }) !== JSON.stringify({ title: p.title, body: p.body, dueDays: p.dueDays });
  const send = async (text) => {
    const m = (text ?? msg).trim();
    if (!m) return;
    const out = await run(() => call('policies.chat', { id, message: m }));
    if (out) { setMsg(''); load(out); }
  };
  const save = async () => { const out = await run(() => call('policies.save', { id, ...f, dueDays: Number(f.dueDays) }), t('common.saved')); if (out) load(out); return out; };
  const publish = async () => {
    if (dirty && !(await save())) return;
    const out = await run(() => call('policies.publish', { id }), (r) => t('learning.policyPublished', { count: r.told }));
    if (out) load(out);
  };
  const restore = async (v) => { const out = await run(() => call('policies.restore', { id, v })); if (out) load(out); };
  const remove = async () => { if (!window.confirm(t('learning.deletePolicyConfirm'))) return; if (await run(() => call('policies.delete', { id }))) location.hash = '#/learning/policies'; };
  return (
    <div className="col lr-page" style={{ gap: 12 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <a className="btn sm ghost" href="#/learning/policies"><Icon name="left" />{t('learning.allPolicies')}</a>
        <b style={{ flex: 1 }}>{pick(p.title, lang) || pick(p.topicTitle, lang)}</b>
        {p.status === 'published' ? <span className="badge ok">{t('learning.published')}</span> : <span className="badge warn">{t('learning.draft')}</span>}
        {p.sign && <span className="small muted">{t('learning.signedOf', { signed: p.sign.signed, total: p.sign.total })}</span>}
      </div>
      <div className="lr-builder">
        <div className="card col lr-chat">
          <div className="lr-messages">
            {p.messages.map((m, i) => (
              <div key={i} className={`lr-msg ${m.role}`}>
                <div className="lr-bubble">{m.text}
                  {m.questions?.length > 0 && <ul className="lr-asks">{m.questions.map((q, k) => <li key={k}>{q}</li>)}</ul>}
                </div>
              </div>
            ))}
            {busy && <div className="lr-msg ai"><div className="lr-bubble muted">{t('learning.thinking')}</div></div>}
          </div>
          <div className="lr-compose">
            <textarea className="input" rows={2} value={msg} placeholder={t('learning.chatPlaceholder')} onChange={(e) => setMsg(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} aria-label={t('learning.chatPlaceholder')} />
            <button className="btn primary" disabled={busy || !msg.trim()} onClick={() => send()}><Icon name="send" />{t('learning.send')}</button>
          </div>
          <div className="small muted" style={{ padding: '0 12px 10px' }}><Icon name="lock" size={12} /> {t('learning.privacyPolicy')}</div>
        </div>
        <div className="card card-pad col lr-draft" style={{ gap: 10 }}>
          <div className="row wrap" style={{ gap: 8 }}>
            <b style={{ flex: 1 }}>{t('learning.draftTitle')}</b>
            <div className="seg"><button className={side === 'en' ? 'on' : ''} onClick={() => setSide('en')}>English</button><button className={side === 'es' ? 'on' : ''} onClick={() => setSide('es')}>Español</button></div>
            <button className="btn sm ghost" onClick={() => setPreview(!preview)}><Icon name={preview ? 'edit' : 'eye'} size={14} />{t(preview ? 'learning.edit' : 'learning.preview')}</button>
          </div>
          <input className="input" value={f.title[side] || ''} placeholder={t('learning.policyTitle')} onChange={(e) => setF({ ...f, title: { ...f.title, [side]: e.target.value } })} />
          {preview ? <div className="lr-preview"><Markdown text={f.body[side] || ''} /></div>
            : <textarea className="input lr-body" rows={16} value={f.body[side] || ''} placeholder={t('learning.bodyPlaceholder')} onChange={(e) => setF({ ...f, body: { ...f.body, [side]: e.target.value } })} />}
          <div className="row wrap" style={{ gap: 8 }}>
            <Field label={t('learning.daysToSign')}><input className="input" type="number" min={0} max={90} value={f.dueDays} onChange={(e) => setF({ ...f, dueDays: e.target.value })} style={{ width: 90 }} /></Field>
            <span style={{ flex: 1 }} />
            <button className="btn" disabled={busy || !dirty} onClick={save}>{t('learning.saveVersion')}</button>
            <button className="btn primary" disabled={busy || !f.body.en || (p.status === 'published' && !p.changedSincePublish && !dirty)} onClick={publish}><Icon name="send" />{p.status === 'published' ? t('learning.publishNew') : t('learning.publishPolicy')}</button>
          </div>
          <div className="small muted">{t('learning.publishHelp')}</div>
          {p.versions.length > 0 && (
            <details>
              <summary className="small">{t('learning.versions', { count: p.versions.length })}</summary>
              {[...p.versions].reverse().map((v) => (
                <div key={v.v} className="row small" style={{ gap: 8, padding: '4px 0' }}>
                  <b>v{v.v}</b><span className="muted" style={{ flex: 1 }}>{t(`learning.via_${v.via}`)} · {v.by} · {stampDay(v.at)}{p.publishedVersion === v.v ? ` · ${t('learning.published')}` : ''}</span>
                  {v.v !== p.version && <button className="btn sm ghost" disabled={busy} onClick={() => restore(v.v)}>{t('learning.restore')}</button>}
                </div>
              ))}
            </details>
          )}
          <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={remove}><Icon name="trash" />{t('learning.deletePolicy')}</button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- team progress (managers)

function TeamProgress() {
  return (
    <>
      <SignoffBoard />
      <OnboardingBoard />
      <PointsSettings />
    </>
  );
}

function SignoffBoard() {
  const t = useT();
  const { call, version } = useApp();
  const [s, setS] = useState(null);
  const [addPage, setAddPage] = useState('');
  const [run, busy] = useAction();
  useEffect(() => { call('signoffs.status.get').then(setS).catch(() => setS(false)); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s) return null;
  return (
    <div className="card card-pad col" style={{ gap: 10 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <b style={{ flex: 1 }}><Icon name="edit" size={15} /> {t('learning.signoffsTitle')}</b>
        {s.pages.some((p) => p.signed < p.total) && <button className="btn sm" disabled={busy} onClick={() => run(() => call('signoffs.remind'), (r) => t('learning.reminded', { count: r.reminded }))}><Icon name="bell" />{t('learning.remindAll')}</button>}
      </div>
      {!s.pages.length && <div className="small muted">{t('learning.noRequired')}</div>}
      {s.pages.length > 0 && (
        <div className="lr-table-wrap">
          <table className="lr-table">
            <thead><tr><th>{t('common.name')}</th>{s.pages.map((p) => <th key={p.pageId}><a href={`#/learning/sign/${p.pageId}`}>{p.title}</a><div className="small muted">{t('learning.signedOf', { signed: p.signed, total: p.total })}</div></th>)}</tr></thead>
            <tbody>
              {s.rows.map((r) => (
                <tr key={r.userId}><td>{r.name}</td>
                  {s.pages.map((p) => { const c = r.pages[p.pageId]; return <td key={p.pageId} className={`lr-cell ${c.status}`} title={c.status === 'signed' ? `${c.typedName} · ${stampDay(c.at)}` : ''}>{c.status === 'signed' ? <Icon name="check" size={14} /> : t(`learning.st_${c.status}`)}</td>; })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {s.candidates.length > 0 && (
        <div className="row wrap" style={{ gap: 8 }}>
          <select className="input sm" style={{ flex: '1 1 220px' }} value={addPage} onChange={(e) => setAddPage(e.target.value)} aria-label={t('learning.requireOn')}>
            <option value="">{t('learning.requireOn')}</option>
            {s.candidates.map((p) => <option key={p.pageId} value={p.pageId}>{p.title}</option>)}
          </select>
          <button className="btn sm" disabled={busy || !addPage} onClick={async () => { if (await run(() => call('signoffs.require', { pageId: addPage }), t('learning.requireDone'))) setAddPage(''); }}><Icon name="plus" />{t('learning.require')}</button>
        </div>
      )}
    </div>
  );
}

function OnboardingBoard() {
  const t = useT();
  const { call, version, lang } = useApp();
  const [plans, setPlans] = useState(null);
  const [status, setStatus] = useState(null);
  const [edit, setEdit] = useState(null);
  const [assign, setAssign] = useState(null);
  const [run, busy] = useAction();
  useEffect(() => {
    call('onboarding.plans.list').then(setPlans).catch(() => setPlans([]));
    call('onboarding.status.get').then(setStatus).catch(() => setStatus(null));
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!plans || !status) return null;
  return (
    <div className="card card-pad col" style={{ gap: 10 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <b style={{ flex: 1 }}><Icon name="check" size={15} /> {t('learning.onboardingTitle')}</b>
        {status.rows.some((r) => !r.complete) && <button className="btn sm" disabled={busy} onClick={() => run(() => call('onboarding.remind'), (r) => t('learning.reminded', { count: r.reminded }))}><Icon name="bell" />{t('learning.remindAll')}</button>}
        <button className="btn sm primary" onClick={() => setEdit({})}><Icon name="plus" />{t('learning.newChecklist')}</button>
      </div>
      <div className="help" style={{ margin: 0 }}>{t('learning.onboardingHelp')}</div>
      {status.newHires.length > 0 && plans.length > 0 && (
        <div className="alert warn small"><Icon name="users" size={14} /><span>{t('learning.newHiresWaiting', { count: status.newHires.length })}</span>
          <button className="btn sm" onClick={() => setAssign({ planId: plans[0].id, userIds: status.newHires.map((x) => x.userId) })}>{t('learning.assign')}</button></div>
      )}
      {plans.map((p) => (
        <div key={p.id} className="list-item lr-row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <span style={{ flex: '1 1 220px', minWidth: 0 }}><b>{lang === 'es' && p.es?.name ? p.es.name : p.name}</b>
            <div className="small muted">{t('learning.stepCount', { count: p.items.length })}{p.autoAssign ? ` · ${t('learning.autoAssigns')}` : ''} · {t('learning.doneOf', { done: p.complete, total: p.assigned })}{p.overdue ? ` · ${t('learning.overdueN', { count: p.overdue })}` : ''}</div></span>
          <button className="btn sm" onClick={() => setAssign({ planId: p.id, userIds: [] })}><Icon name="users" />{t('learning.assign')}</button>
          <button className="btn sm ghost" onClick={() => setEdit(p)}><Icon name="edit" />{t('learning.edit')}</button>
        </div>
      ))}
      {status.rows.length > 0 && (
        <div className="col" style={{ gap: 4 }}>
          <b className="small">{t('learning.people')}</b>
          {status.rows.map((r) => (
            <div key={r.id} className="row wrap lr-onb-row" style={{ gap: 8 }}>
              <span style={{ flex: '1 1 160px' }}>{r.name}<div className="small muted">{r.planName}</div></span>
              <div className={`progress ${r.done < r.total ? 'low' : ''}`} style={{ flex: '1 1 120px', width: 'auto' }}><div style={{ width: `${r.total ? (r.done / r.total) * 100 : 0}%` }} /></div>
              <span className="small" style={{ minWidth: 40 }}>{r.done}/{r.total}</span>
              {r.complete ? <span className="badge ok">{t('learning.complete')}</span> : r.overdue ? <span className="badge bad">{t('learning.st_overdue')}</span> : <span className="small muted">{r.dueDate ? t('learning.dueOn', { date: prettyDate(r.dueDate) }) : ''}</span>}
              <button className="btn ghost icon sm" aria-label={t('learning.unassign')} disabled={busy} onClick={() => window.confirm(t('learning.unassignConfirm')) && run(() => call('onboarding.unassign', { id: r.id }))}><Icon name="x" /></button>
            </div>
          ))}
        </div>
      )}
      {edit && <ChecklistEditor plan={edit} onClose={() => setEdit(null)} />}
      {assign && <AssignDialog init={assign} plans={plans} people={status.people} newHires={status.newHires} onClose={() => setAssign(null)} />}
    </div>
  );
}

function ChecklistEditor({ plan, onClose }) {
  const t = useT();
  const { call, jobs } = useApp();
  const [f, setF] = useState({ name: plan.name || '', es: { name: plan.es?.name || '' }, items: (plan.items || []).map((it) => (it.kind === 'quiz' ? { kind: 'quiz', quizId: it.id } : { kind: 'policy', pageId: it.id })),
    jobCodeIds: plan.jobCodeIds || [], autoAssign: !!plan.autoAssign, dueDays: plan.dueDays || 14 });
  const [pages, setPages] = useState([]);
  const [quizzes, setQuizzes] = useState([]);
  const [run, busy] = useAction();
  useEffect(() => {
    call('manual.list').then((m) => setPages(m.sections.flatMap((s) => s.pages))).catch(() => {});
    call('quiz.list').then((q) => setQuizzes(q.filter((x) => x.active))).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const hasItem = (kind, id) => f.items.some((x) => x.kind === kind && (x.pageId === id || x.quizId === id));
  const toggleItem = (kind, id) => setF({ ...f, items: hasItem(kind, id) ? f.items.filter((x) => !(x.kind === kind && (x.pageId === id || x.quizId === id))) : [...f.items, kind === 'quiz' ? { kind, quizId: id } : { kind, pageId: id }] });
  const save = async () => { if (await run(() => call('onboarding.plans.save', { ...(plan.id ? { id: plan.id } : {}), ...f, dueDays: Number(f.dueDays) }), t('common.saved'))) onClose(); };
  const del = async () => { if (window.confirm(t('learning.deleteChecklistConfirm')) && await run(() => call('onboarding.plans.delete', { id: plan.id }))) onClose(); };
  return (
    <Modal title={plan.id ? t('learning.editChecklist') : t('learning.newChecklist')} onClose={onClose} wide
      footer={<>{plan.id && <button className="btn ghost" disabled={busy} onClick={del}><Icon name="trash" />{t('learning.delete')}</button>}<span style={{ flex: 1 }} /><button className="btn" onClick={onClose}>{t('common.cancel')}</button><button className="btn primary" disabled={busy} onClick={save}>{t('common.save')}</button></>}>
      <div className="col" style={{ gap: 12 }}>
        <div className="row wrap" style={{ gap: 10 }}>
          <Field label={t('learning.checklistName')}><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={80} /></Field>
          <Field label={t('learning.checklistNameEs')}><input className="input" value={f.es.name} onChange={(e) => setF({ ...f, es: { name: e.target.value } })} maxLength={80} /></Field>
        </div>
        <Field label={t('learning.policiesToSign')}>
          <div className="lr-picks">{pages.map((p) => <label key={p.id} className="row small" style={{ gap: 6 }}><input type="checkbox" checked={hasItem('policy', p.id)} onChange={() => toggleItem('policy', p.id)} />{p.title}</label>)}</div>
        </Field>
        <Field label={t('learning.quizzesToPass')}>
          <div className="lr-picks">{quizzes.map((q) => <label key={q.id} className="row small" style={{ gap: 6 }}><input type="checkbox" checked={hasItem('quiz', q.id)} onChange={() => toggleItem('quiz', q.id)} />{q.title}</label>)}</div>
        </Field>
        <Field label={t('learning.daysToFinish')}><input className="input" type="number" min={1} max={120} value={f.dueDays} onChange={(e) => setF({ ...f, dueDays: e.target.value })} style={{ width: 90 }} /></Field>
        <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={f.autoAssign} onChange={(e) => setF({ ...f, autoAssign: e.target.checked })} />{t('learning.autoAssign')}</label>
        {f.autoAssign && (
          <Field label={t('learning.autoPositions')} help={t('learning.autoPositionsHelp')}>
            <div className="row wrap" style={{ gap: 6 }}>{Object.values(jobs).filter((j) => !j.archived).map((j) => <button key={j.id} type="button" className={`chip ${f.jobCodeIds.includes(j.id) ? 'on' : ''}`} onClick={() => setF({ ...f, jobCodeIds: f.jobCodeIds.includes(j.id) ? f.jobCodeIds.filter((x) => x !== j.id) : [...f.jobCodeIds, j.id] })}>{j.name}</button>)}</div>
          </Field>
        )}
      </div>
    </Modal>
  );
}

function AssignDialog({ init, plans, people, newHires, onClose }) {
  const t = useT();
  const { call, lang } = useApp();
  const [planId, setPlanId] = useState(init.planId);
  const [ids, setIds] = useState(init.userIds);
  const [due, setDue] = useState('');
  const [q, setQ] = useState('');
  const [run, busy] = useAction();
  const fresh = new Set(newHires.map((x) => x.userId));
  const shown = useMemo(() => people.filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase())).sort((a, b) => fresh.has(b.userId) - fresh.has(a.userId)), [people, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = async () => { if (await run(() => call('onboarding.assign', { planId, userIds: ids, dueDate: due || null }), (r) => t('learning.assignedN', { count: r.assigned }))) onClose(); };
  return (
    <Modal title={t('learning.assignTitle')} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>{t('common.cancel')}</button><button className="btn primary" disabled={busy || !ids.length} onClick={go}>{t('learning.assignN', { count: ids.length })}</button></>}>
      <div className="col" style={{ gap: 10 }}>
        <Field label={t('learning.checklist')}><select className="input" value={planId} onChange={(e) => setPlanId(e.target.value)}>{plans.map((p) => <option key={p.id} value={p.id}>{lang === 'es' && p.es?.name ? p.es.name : p.name}</option>)}</select></Field>
        <Field label={t('learning.dueDateOptional')}><input className="input" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        <input className="input" placeholder={t('learning.searchPeople')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('learning.searchPeople')} />
        <div className="lr-picks tall">
          {shown.map((p) => (
            <label key={p.userId} className="row small" style={{ gap: 6 }}>
              <input type="checkbox" checked={ids.includes(p.userId)} onChange={() => setIds(ids.includes(p.userId) ? ids.filter((x) => x !== p.userId) : [...ids, p.userId])} />
              <span style={{ flex: 1 }}>{p.name}</span>{fresh.has(p.userId) && <span className="badge brand">{t('learning.newHire')}</span>}
            </label>
          ))}
        </div>
      </div>
    </Modal>
  );
}

function PointsSettings() {
  const t = useT();
  const { call, version } = useApp();
  const [s, setS] = useState(null);
  const [run, busy] = useAction();
  useEffect(() => { call('points.settings.get').then(setS).catch(() => setS(null)); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s) return null;
  const save = async (patch) => { const out = await run(() => call('points.settings.save', patch), t('common.saved')); if (out) setS(out); };
  return (
    <div className="card card-pad col" style={{ gap: 10 }}>
      <b><Icon name="award" size={15} /> {t('learning.pointsSettings')}</b>
      <div className="help" style={{ margin: 0 }}>{t('learning.pointsSettingsHelp')}</div>
      <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={s.enabled} disabled={busy || !s.canEnable} onChange={(e) => save({ enabled: e.target.checked })} />{t('learning.pointsOn')}</label>
      {!s.canEnable && <div className="small muted">{t('learning.pointsAdminsOnly')}</div>}
      <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={s.leaderboard} disabled={busy || !s.enabled || !s.canLeaderboard} onChange={(e) => save({ leaderboard: e.target.checked })} />{t('learning.leaderboardOn')}</label>
      <div className="lr-rules small">
        {Object.entries(s.rules).map(([k, v]) => <div key={k} className="row" style={{ gap: 8 }}><span style={{ flex: 1 }}>{t(`learning.ev_${k}`)}</span><b>+{v}</b></div>)}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Team → person

/** Quizzes, signatures, checklist and points for one person (managers, on their profile). */
export function PersonLearning({ person }) {
  const t = useT();
  const { call, version, has, isMgr, me } = useApp();
  const [quizzes, setQuizzes] = useState(null);
  const [sign, setSign] = useState(null);
  const [onb, setOnb] = useState(null);
  const ok = isMgr && person?.id && has('training');
  useEffect(() => {
    if (!ok) return;
    call('quiz.attempts.list', { userId: person.id }).then(setQuizzes).catch(() => setQuizzes([]));
    if (has('onboardingManage')) {
      call('signoffs.status.get').then((s) => setSign({ pages: s.pages, row: s.rows.find((r) => r.userId === person.id) || null })).catch(() => setSign(null));
      call('onboarding.status.get').then((s) => setOnb(s.rows.filter((r) => r.userId === person.id))).catch(() => setOnb(null));
    }
  }, [person?.id, version, ok]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ok || !quizzes) return null;
  return (
    <div className="card card-pad col" style={{ gap: 8 }}>
      <div className="row"><b style={{ flex: 1 }}><Icon name="book" size={14} /> {t('learning.profileTitle')}</b>{person.id !== me.id && <a className="small" href="#/learning/team">{t('learning.openTeam')}</a>}</div>
      <div className="small muted">{t('learning.quizScores')}</div>
      {!quizzes.length && <div className="small muted">{t('learning.noAttempts')}</div>}
      {quizzes.slice(0, 6).map((q) => (
        <div key={q.id} className="row small" style={{ gap: 8 }}><span style={{ flex: 1 }}>{q.title}</span><span className="muted">{stampDay(q.submittedAt)}</span>
          <span className={`badge ${q.passed ? 'ok' : 'bad'}`}>{q.pct}%</span></div>
      ))}
      {sign?.row && sign.pages.length > 0 && (
        <>
          <div className="small muted">{t('learning.signatures')}</div>
          {sign.pages.map((p) => <SignerRow key={p.pageId} r={{ ...sign.row.pages[p.pageId], name: p.title }} />)}
        </>
      )}
      {onb?.map((r) => <div key={r.id} className="row small" style={{ gap: 8 }}><span style={{ flex: 1 }}>{r.planName}</span><span>{r.done}/{r.total}</span>{r.complete && <span className="badge ok">{t('learning.complete')}</span>}</div>)}
      <MyPoints userId={person.id} compact />
    </div>
  );
}
