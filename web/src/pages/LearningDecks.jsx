// Learning → Flashcard decks (core/decks.js), for quiz authors (managers and up by default):
//   DeckStudio     every deck (drafts and published) with who's done; New deck, From menu items, Create with AI
//   DeckEditor     #/learning/deck/<id> (new | new-items): a deck of my own cards (front/back, EN/ES, a menu item's photo)
//                  or of menu items (sections and/or items, the field the back shows); positions, due date, publish
//   CreateWithAi   the one place for "Create with AI → Quiz | Flashcards | Both": a quiz goes through the AI quiz
//                  generator (quizDrafts.generate), flashcards through decks.generate; both open as drafts to edit
// Words: web/src/i18n/en-decks.js (and learning.* for the pickers the quiz generator already had). A published deck has
// "Study it as cards" (#/training/study/deck/<id>, with Card mode: pages/CardMode.jsx).
import React, { useEffect, useState } from 'react';
import { useApp, Icon, Empty, Modal, Field, useAction } from '../ui.jsx';
import { useT, stampDay, prettyDate } from '../i18n/index.js';
import { IS_DEMO } from '../api.js';
import { Photo } from './TrainingShared.jsx';
import { FIELDS } from './TrainingStudy.jsx';

const SOURCES = ['menu', 'recipes', 'policy'];
const OUTPUTS = ['quiz', 'flashcards', 'both'];
const FOCI = ['ingredients', 'allergens', 'spirits', 'garnishes'];
const toggle = (arr, v) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

export function DeckStudio() {
  const t = useT();
  const { call, version } = useApp();
  const [list, setList] = useState(null);
  const [ai, setAi] = useState(false);
  useEffect(() => { call('decks.list').then(setList).catch(() => setList({ decks: [] })); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!list) return <div className="empty">{t('common.loading')}</div>;
  return (
    <>
      <div className="row wrap" style={{ gap: 8 }}>
        <div className="help" style={{ margin: 0, flex: '1 1 300px' }}>{t('decks.help')}</div>
        <div className="row wrap" style={{ gap: 6 }}>
          <a className="btn" href="#/learning/deck/new"><Icon name="plus" />{t('decks.newDeck')}</a>
          <a className="btn" href="#/learning/deck/new-items"><Icon name="book" />{t('decks.fromMenu')}</a>
          <button className="btn primary" onClick={() => setAi(true)}><Icon name="sparkle" />{t('decks.createWithAi')}</button>
        </div>
      </div>
      {!list.decks.length && <Empty icon="cards" title={t('decks.none')}>{t('decks.noneHelp')}</Empty>}
      <div className="col" style={{ gap: 8 }}>
        {list.decks.map((d) => (
          // A published deck opens to study (Card mode); Edit opens the editor. A draft opens the editor.
          <div key={d.id} className="card card-pad row wrap lr-row" style={{ gap: 10 }}>
            <a href={d.status === 'published' ? `#/training/study/deck/${d.id}` : `#/learning/deck/${d.id}`} style={{ flex: '1 1 220px', minWidth: 0, color: 'inherit', textDecoration: 'none' }}><b>{d.title}</b>
              <div className="small muted">{t(d.kind === 'items' ? 'decks.kindItems' : 'decks.kindCustom')} · {t('decks.cards', { count: d.cardCount })} · {stampDay(d.updatedAt)}{d.dueDate ? ` · ${t('decks.dueOn', { date: prettyDate(d.dueDate) })}` : ''}</div></a>
            {d.source === 'ai' && <span className="badge"><Icon name="sparkle" size={12} />{t('decks.madeWithAi')}</span>}
            {d.status === 'published' ? <span className="badge ok">{t('decks.published')}</span> : <span className="badge warn">{t('decks.draft')}</span>}
            {d.status === 'published' && d.stats?.assigned > 0 && <span className="small muted">{t('decks.stats', d.stats)}</span>}
            <span className="row" style={{ gap: 6, marginLeft: 'auto' }}>
              {d.status === 'published' && <a className="btn sm primary" href={`#/training/study/deck/${d.id}`}><Icon name="cards" size={14} />{t('cardMode.studyDeck')}</a>}
              <a className="btn sm" href={`#/learning/deck/${d.id}`}><Icon name="edit" size={14} />{t('common.edit')}</a>
            </span>
          </div>
        ))}
      </div>
      {ai && <CreateWithAi initial="flashcards" onClose={() => setAi(false)} />}
    </>
  );
}

/** "Create with AI": what it's about, Quiz | Flashcards | Both, then the drafts open to edit. */
export function CreateWithAi({ initial = 'quiz', onClose }) {
  const t = useT();
  const { call, toast } = useApp();
  const [out, setOut] = useState(initial);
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
  const [count, setCount] = useState(15);
  const [run, busy] = useAction();
  useEffect(() => {
    call('menu.list').then(setMenu).catch(() => setMenu({ items: [], categories: [] }));
    call('recipes.list').then((r) => setRecipes(Array.isArray(r) ? r : r?.recipes || [])).catch(() => {});
    call('manual.list').then((m) => setManual(m.sections.flatMap((s) => s.pages.map((p) => ({ ...p, section: s.title }))))).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const wantsCards = out !== 'quiz';
  const sources = wantsCards ? SOURCES.filter((s) => s !== 'policy') : SOURCES;
  useEffect(() => { if (!sources.includes(source)) setSource('menu'); }, [out]); // eslint-disable-line react-hooks/exhaustive-deps
  const args = { source, categories: cats, itemIds, recipeIds, focus, title };
  const go = async () => {
    let quiz = null;
    let deck = null;
    if (out !== 'flashcards') quiz = await run(() => call('quizDrafts.generate', { ...args, pageId }));
    if (wantsCards) deck = await run(() => call('decks.generate', { ...args, count: Number(count) || 15 }));
    if (deck) { if (quiz) toast(t('decks.bothDone')); onClose(); location.hash = `#/learning/deck/${deck.id}`; } else if (quiz) { onClose(); location.hash = `#/learning/quiz/${quiz.id}`; }
  };
  const ready = source !== 'policy' || pageId;
  const focusWord = (k) => t(`decks.focus_${k}`);
  return (
    <Modal title={t('decks.aiTitle')} sub={t('decks.aiSub')} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>{t('common.cancel')}</button><button className="btn primary" disabled={busy || !ready} onClick={go}><Icon name="sparkle" />{busy ? t('decks.generating') : t('decks.generate')}</button></>}>
      <div className="col" style={{ gap: 12 }}>
        <Field label={t('decks.make')}>
          <div className="seg" role="radiogroup">
            {OUTPUTS.map((o) => <button key={o} type="button" role="radio" aria-checked={out === o} className={out === o ? 'on' : ''} onClick={() => setOut(o)}>{t(`decks.out_${o}`)}</button>)}
          </div>
        </Field>
        <div className="seg" role="radiogroup">
          {sources.map((s) => <button key={s} type="button" role="radio" aria-checked={source === s} className={source === s ? 'on' : ''} onClick={() => setSource(s)}>{t(`learning.src_${s}`)}</button>)}
        </div>
        {wantsCards && <div className="tiny muted">{t('decks.policyQuizOnly')}</div>}
        {source === 'menu' && menu && (
          <>
            <Field label={t('learning.pickSections')} help={t('learning.pickSectionsHelp')}>
              <div className="row wrap" style={{ gap: 6 }}>{menu.categories.map((c) => <button key={c} type="button" className={`chip ${cats.includes(c) ? 'on' : ''}`} onClick={() => setCats(toggle(cats, c))}>{c}</button>)}</div>
            </Field>
            <details><summary className="small">{t('learning.orPickItems', { count: itemIds.length })}</summary>
              <div className="lr-picks">{menu.items.map((i) => <label key={i.id} className="row small" style={{ gap: 6 }}><input type="checkbox" checked={itemIds.includes(i.id)} onChange={() => setItemIds(toggle(itemIds, i.id))} />{i.name}</label>)}</div>
            </details>
          </>
        )}
        {source === 'recipes' && (
          <Field label={t('learning.pickRecipes')} help={t('learning.pickRecipesHelp')}>
            {!recipes.length ? <div className="small muted">{t('learning.noRecipes')}</div>
              : <div className="lr-picks">{recipes.map((r) => <label key={r.id} className="row small" style={{ gap: 6 }}><input type="checkbox" checked={recipeIds.includes(r.id)} onChange={() => setRecipeIds(toggle(recipeIds, r.id))} />{r.name}</label>)}</div>}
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
        <Field label={t('decks.focus')} help={wantsCards ? t('decks.focusHelp') : t('learning.focusHelp')}>
          <div className="row wrap" style={{ gap: 6, marginBottom: 6 }}>
            {FOCI.map((k) => <button key={k} type="button" className={`chip ${focus === focusWord(k) ? 'on' : ''}`} onClick={() => setFocus(focus === focusWord(k) ? '' : focusWord(k))}>{focusWord(k)}</button>)}
          </div>
          <input className="input" value={focus} onChange={(e) => setFocus(e.target.value)} maxLength={300} aria-label={t('decks.focus')} />
        </Field>
        {wantsCards && (
          <Field label={t('decks.cardCount')}>
            <input className="input" type="number" min={10} max={30} value={count} onChange={(e) => setCount(e.target.value)} style={{ width: 100 }} />
          </Field>
        )}
        <Field label={t('learning.quizTitle')} help={t('learning.quizTitleHelp')}><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} /></Field>
        <div className="small muted"><Icon name="lock" size={12} /> {t('decks.privacy')}</div>
        {IS_DEMO && wantsCards && <div className="tiny faint">{t('decks.demoNote')}</div>}
      </div>
    </Modal>
  );
}

const blankCard = () => ({ id: '', front: '', back: '', es: { front: '', back: '' }, itemId: null, photoId: null });

export function DeckEditor({ id }) {
  const t = useT();
  const { call, version, jobs } = useApp();
  const isNew = id === 'new' || id === 'new-items';
  const [d, setD] = useState(isNew ? { status: 'draft', source: 'manual' } : null);
  const [f, setF] = useState(isNew ? { title: '', es: { title: '' }, description: '', kind: id === 'new-items' ? 'items' : 'custom', cards: [blankCard()], itemIds: [], categories: [], field: 'ingredients', jobCodeIds: [], dueDate: '' } : null);
  const [menu, setMenu] = useState(null);
  const [es, setEs] = useState(false);
  const [run, busy] = useAction();
  useEffect(() => { call('menu.list').then(setMenu).catch(() => setMenu({ items: [], categories: [] })); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (isNew) return;
    call('decks.get', { id }).then((x) => { setD(x); setF({ ...JSON.parse(JSON.stringify(x)), dueDate: x.dueDate || '', cards: x.kind === 'custom' ? x.cards : [blankCard()] }); }).catch(() => setD(false));
  }, [id, version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (d === false) return <Empty icon="alert" title={t('decks.notFound')} />;
  if (!d || !f) return <div className="empty">{t('common.loading')}</div>;
  const items = menu?.items || [];
  const itemById = (iid) => items.find((i) => i.id === iid);
  const setCard = (i, patch) => setF({ ...f, cards: f.cards.map((c, k) => (k === i ? { ...c, ...patch } : c)) });
  const payload = () => ({
    ...(isNew ? {} : { id }), title: f.title, es: f.es, description: f.description, kind: f.kind, jobCodeIds: f.jobCodeIds, dueDate: f.dueDate || null,
    ...(f.kind === 'items' ? { itemIds: f.itemIds, categories: f.categories, field: f.field } : { cards: f.cards.filter((c) => c.front.trim() || c.back.trim()) }),
  });
  const save = async (then) => {
    const s = await run(() => call('decks.save', payload()), then ? undefined : t('decks.saved'));
    if (s && isNew) location.hash = `#/learning/deck/${s.id}`;
    return s;
  };
  const publish = async () => { const s = await save(true); if (s) await run(() => call('decks.publish', { id: s.id }), t('decks.publishedToast')); };
  const unpublish = () => run(() => call('decks.unpublish', { id }), t('decks.unpublished'));
  const remove = async () => { if (!window.confirm(t('decks.deleteConfirm'))) return; const r = await run(() => call('decks.delete', { id })); if (r) location.hash = '#/learning/decks'; };
  const activeJobs = Object.values(jobs).filter((j) => !j.archived);
  return (
    <div className="col lr-page dk-editor" style={{ gap: 12, maxWidth: 900 }}>
      <a className="btn sm ghost" style={{ alignSelf: 'flex-start' }} href="#/learning/decks"><Icon name="left" />{t('decks.allDecks')}</a>
      <div className="card card-pad col" style={{ gap: 10 }}>
        <div className="row wrap" style={{ gap: 8 }}>
          {d.status === 'published' ? <span className="badge ok">{t('decks.published')}</span> : <span className="badge warn">{t('decks.draft')}</span>}
          {d.source === 'ai' && <span className="small muted"><Icon name="sparkle" size={12} /> {t('decks.madeWithAi')} · {t('decks.reviewBefore')}</span>}
          {d.stats?.assigned > 0 && <span className="small muted">{t('decks.stats', d.stats)}</span>}
          {d.status === 'published' && !isNew && <a className="btn sm ghost" style={{ marginLeft: 'auto' }} href={`#/training/study/deck/${id}`}><Icon name="eye" size={14} />{t('cardMode.studyDeck')}</a>}
        </div>
        <div className="row wrap" style={{ gap: 10 }}>
          <Field label={t('decks.name')}><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={80} /></Field>
          <Field label={t('decks.nameEs')}><input className="input" value={f.es?.title || ''} onChange={(e) => setF({ ...f, es: { ...f.es, title: e.target.value } })} maxLength={80} /></Field>
        </div>
        <Field label={t('decks.description')}><input className="input" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={300} /></Field>
        {isNew && (
          <Field label={t('decks.kind')}>
            <div className="seg" role="radiogroup">
              {['custom', 'items'].map((k) => <button key={k} type="button" role="radio" aria-checked={f.kind === k} className={f.kind === k ? 'on' : ''} onClick={() => setF({ ...f, kind: k })}>{t(k === 'items' ? 'decks.kindItems' : 'decks.kindCustom')}</button>)}
            </div>
          </Field>
        )}
        <Field label={t('decks.assignTo')} help={t('decks.assignHelp')}>
          <div className="row wrap" style={{ gap: 6 }}>{activeJobs.map((j) => <button key={j.id} type="button" className={`chip ${f.jobCodeIds.includes(j.id) ? 'on' : ''}`} onClick={() => setF({ ...f, jobCodeIds: toggle(f.jobCodeIds, j.id) })}>{j.name}</button>)}</div>
        </Field>
        <Field label={t('decks.dueDate')}><input className="input" type="date" value={f.dueDate || ''} onChange={(e) => setF({ ...f, dueDate: e.target.value })} style={{ maxWidth: 200 }} /></Field>
      </div>

      {f.kind === 'items' ? (
        <div className="card card-pad col" style={{ gap: 10 }}>
          <Field label={t('decks.backShows')}>
            <select className="input" value={f.field} onChange={(e) => setF({ ...f, field: e.target.value })} style={{ maxWidth: 320 }}>
              {FIELDS.map((x) => <option key={x} value={x}>{t(`flashcards.field_${x}`)}</option>)}
            </select>
          </Field>
          <Field label={t('decks.sections')} help={t('decks.sectionsHelp')}>
            <div className="row wrap" style={{ gap: 6 }}>{(menu?.categories || []).map((c) => <button key={c} type="button" className={`chip ${f.categories.includes(c) ? 'on' : ''}`} onClick={() => setF({ ...f, categories: toggle(f.categories, c) })}>{c}</button>)}</div>
          </Field>
          <details open={f.itemIds.length > 0}><summary className="small">{t('decks.pickItems', { count: f.itemIds.length })}</summary>
            <div className="lr-picks">{items.map((i) => <label key={i.id} className="row small" style={{ gap: 6 }}><input type="checkbox" checked={f.itemIds.includes(i.id)} onChange={() => setF({ ...f, itemIds: toggle(f.itemIds, i.id) })} />{i.name}</label>)}</div>
          </details>
          {!isNew && <div className="small muted">{t('decks.cards', { count: d.cardCount })}</div>}
        </div>
      ) : (
        <>
          <div className="row wrap" style={{ gap: 8 }}>
            <b style={{ flex: 1 }}>{t('decks.cards', { count: f.cards.length })}</b>
            <div className="seg"><button className={!es ? 'on' : ''} onClick={() => setEs(false)}>{t('decks.english')}</button><button className={es ? 'on' : ''} onClick={() => setEs(true)}>{t('decks.spanish')}</button></div>
          </div>
          {f.cards.map((c, i) => {
            const it = c.itemId ? itemById(c.itemId) : null;
            return (
              <div key={i} className="card card-pad col dk-card-edit" style={{ gap: 8 }}>
                <div className="row" style={{ gap: 8 }}>
                  <span className="lr-qnum">{i + 1}</span>
                  <span style={{ flex: 1 }} className="small muted">{t('decks.cardN', { n: i + 1 })}</span>
                  <button className="btn ghost icon sm" aria-label={t('decks.removeCard')} onClick={() => setF({ ...f, cards: f.cards.filter((_, k) => k !== i) })}><Icon name="trash" /></button>
                </div>
                {es ? (
                  <>
                    <input className="input" value={c.es?.front || ''} placeholder={c.front} aria-label={t('decks.frontEs')} onChange={(e) => setCard(i, { es: { ...c.es, front: e.target.value } })} maxLength={200} />
                    <textarea className="input" rows={2} value={c.es?.back || ''} placeholder={c.back} aria-label={t('decks.backEs')} onChange={(e) => setCard(i, { es: { ...c.es, back: e.target.value } })} />
                  </>
                ) : (
                  <>
                    <input className="input" value={c.front} placeholder={t('decks.front')} aria-label={t('decks.front')} onChange={(e) => setCard(i, { front: e.target.value })} maxLength={200} />
                    <textarea className="input" rows={2} value={c.back} placeholder={t('decks.back')} aria-label={t('decks.back')} onChange={(e) => setCard(i, { back: e.target.value })} />
                  </>
                )}
                <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
                  <label className="small" style={{ flex: '1 1 200px' }}>{t('decks.item')}
                    <select className="input sm" value={c.itemId || ''} onChange={(e) => setCard(i, { itemId: e.target.value || null, photoId: null })}>
                      <option value="">{t('decks.noItem')}</option>
                      {items.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                    </select>
                  </label>
                  {it && (it.photos?.length ? (
                    <label className="check small"><input type="checkbox" checked={!!c.photoId} onChange={(e) => setCard(i, { photoId: e.target.checked ? it.photos[0].id : null })} />{t('decks.usePhoto')}</label>
                  ) : <span className="tiny faint">{t('decks.noPhoto')}</span>)}
                  {c.photoId && <Photo id={c.photoId} alt="" className="dk-thumb" />}
                </div>
              </div>
            );
          })}
          <button className="btn" style={{ alignSelf: 'flex-start' }} disabled={f.cards.length >= 80} onClick={() => setF({ ...f, cards: [...f.cards, blankCard()] })}><Icon name="plus" />{t('decks.addCard')}</button>
        </>
      )}
      <div className="row wrap lr-sticky" style={{ gap: 8 }}>
        {!isNew && <button className="btn ghost" disabled={busy} onClick={remove}><Icon name="trash" />{t('decks.deleteDeck')}</button>}
        <span style={{ flex: 1 }} />
        {d.status === 'published' && <button className="btn" disabled={busy} onClick={unpublish}>{t('decks.unpublish')}</button>}
        <button className="btn" disabled={busy || !f.title.trim()} onClick={() => save(false)}>{t('decks.save')}</button>
        {d.status !== 'published' && <button className="btn primary" disabled={busy || !f.title.trim()} onClick={publish}><Icon name="send" />{t('decks.publish')}</button>}
      </div>
    </div>
  );
}
