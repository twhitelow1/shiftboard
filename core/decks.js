// Flashcard decks and the ingredient decks of Menu training → Study. core/service.js merges these RPCs in (new RPCs only:
// no existing answer changes). Every method checks its own permissions.
//
//   decks.ingredients  everyone: each menu item's ingredient list (its linked recipe's when there is one and the person may
//                      read recipes, else its key ingredients) for the "Ingredients" deck, and the "What's in it?" cards
//                      (an ingredient, or two or three, on the front; the items that have them on the back) with my marks
//   decks.list/get     the decks I may study (published, for my position or for everyone); authors see every deck
//   decks.save         authors: a deck of custom cards (front/back, EN/ES, an optional photo from a menu item), or a deck
//                      made from menu items (picked items and/or sections) with the field the back shows
//   decks.publish      authors: people in the deck's positions get it in Study (web and phone) and on their to-do list,
//                      with a notification; a due date is optional
//   decks.delete       authors
//   decks.mark/reset   my "I know it" / "Need practice" on a deck's cards (a deck of menu items uses the menu's own
//                      marks: training.flashcards.*); deckId 'ingredients' holds the "What's in it?" cards
//   decks.summary      the decks on my to-do list (assigned to my position, not all known yet)
//   decks.generate     authors, through server/learning-ai/ (the AI's answer comes in as learningInput.deck): a draft deck
//                      of 10–30 cards from menu items, sections or recipes and a focus, to edit before publishing
//
// Authors: the role feature quizAuthor (managers and up by default, never employees; Super Admins always), the same as
// AI quizzes, so "Create with AI → Quiz | Flashcards" is one place.
//
// Collections
//   flashDecks    { id, title, es: { title }, description, kind: custom|items, source: manual|ai, status: draft|published,
//                   cards: [{ id, front, back, es: { front, back }, itemId, photoId }], itemIds, categories, field,
//                   jobCodeIds, dueDate, focus, refs, ai: { costUsd }, createdAt, createdBy, updatedAt, updatedBy, publishedAt }
//   deckProgress  one per person (id = their user id): { userId, items: { '<deckId>:<cardId>': { status, at } }, updatedAt }
//
// The AI never sees people: what goes (deckPackage) is item names, descriptions, ingredients and allergens, or recipe
// names and ingredients, under short refs (m1, r1), with any staff name, email or phone number replaced, and no ids.
import { uid } from './store.js';
import { roleOf } from './roles.js';
import { roleAllows } from './role-features.js';
import { redactor, AI_MISSING } from './learning-util.js';
import { localizeItem, allergenLabel, dayLabel } from './training.js';
import { todayStr } from './time.js';

export const DECK_PURPOSE = 'flashcards_generate';
export const DECK_FIELDS = ['description', 'selling', 'cues', 'ingredients', 'price', 'allergens', 'dietary', 'photo'];
export const DECK_SOURCES = ['menu', 'recipes'];
export const INGREDIENT_DECK = 'ingredients';
export const DECK_LIMITS = Object.freeze({ cards: 80, front: 200, back: 800, title: 80, aiMin: 10, aiMax: 30, aiDefault: 15, aiItems: 60, aiRecipes: 40, whatsIn: 150 });
const STATUSES = ['mastered', 'practice'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** What decks write themselves (notifications), in each language. */
export const DECK_TEXT = {
  en: {
    nNewDeck: (title, due) => `New flashcards to study: ${title}${due ? `, due ${due}` : ''}.`,
    nDeckDue: (title, due) => `${title} is now due ${due}.`,
  },
  es: {
    nNewDeck: (title, due) => `Tienes tarjetas nuevas para estudiar: ${title}${due ? `, para el ${due}` : ''}.`,
    nDeckDue: (title, due) => `${title} ahora vence el ${due}.`,
  },
};

const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const para = (v, max) => String(v ?? '').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
const has = (s) => typeof s === 'string' && s.trim() !== '';
const key = (v) => String(v ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const same = (a, b) => !!key(a) && key(a) === key(b);
const list = (v) => (Array.isArray(v) ? v : []);

/**
 * "What's in it?" cards from items with their ingredient lists ([{ id, name, list }]): one card per ingredient (the
 * items that have it), plus, for items with three or more, their two rarest ingredients together. Ingredients nearly
 * everything has (ice, more than half of a menu of 6+) are left out. [{ key, ingredients: [name], items: [{ id, name }] }]
 */
export function whatsInCards(items, max = DECK_LIMITS.whatsIn) {
  const index = new Map();
  for (const it of items) {
    for (const ing of it.list) {
      const k = key(ing);
      if (!k) continue;
      if (!index.has(k)) index.set(k, { label: ing, ids: [] });
      const e = index.get(k);
      if (!e.ids.includes(it.id)) e.ids.push(it.id);
    }
  }
  const tooCommon = (e) => items.length >= 6 && e.ids.length > items.length / 2;
  const byId = new Map(items.map((it) => [it.id, it]));
  const out = [];
  for (const [k, e] of [...index.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label))) {
    if (tooCommon(e)) continue;
    out.push({ key: `i:${k}`, ingredients: [e.label], items: e.ids.map((id) => ({ id, name: byId.get(id).name })) });
  }
  const seen = new Set();
  for (const it of items) {
    const mine = it.list.map((x) => index.get(key(x))).filter((e) => e && !tooCommon(e));
    if (mine.length < 3) continue;
    const pair = [...mine].sort((a, b) => a.ids.length - b.ids.length || a.label.localeCompare(b.label)).slice(0, 2);
    const k = `c:${pair.map((e) => key(e.label)).sort().join('+')}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const ids = pair[0].ids.filter((id) => pair[1].ids.includes(id));
    out.push({ key: k, ingredients: pair.map((e) => e.label), items: ids.map((id) => ({ id, name: byId.get(id).name })) });
  }
  return out.slice(0, max);
}

export function decksApi({ store, settings, fail, now, notify, langOf, helpers, learningInput = null }) {
  const iso = () => now().toISOString();
  const today = () => todayStr(now());
  const needAuth = (a) => { if (!a) fail(401, 'Please sign in'); };
  const fresh = (a) => (a?.id ? store.get('users', a.id) || a : a);
  const isAuthor = (a) => !!a && (roleOf(a) === 'super_admin' || roleAllows(fresh(a), settings()).quizAuthor === true);
  const needAuthor = (a) => { needAuth(a); if (!isAuthor(a)) fail(403, 'Your role doesn’t include this'); };
  const lang = (a) => langOf(fresh(a));
  const jobIdsOf = (u) => (fresh(u)?.jobCodes || []).map((j) => j.jobCodeId);
  const activeUsers = () => store.list('users', (u) => u.active !== false);
  const deckById = (id) => (typeof id === 'string' ? store.get('flashDecks', id) : null);
  const forMe = (d, u) => !d.jobCodeIds?.length || jobIdsOf(u).some((id) => d.jobCodeIds.includes(id));
  const onToDo = (d, u) => d.status === 'published' && !!d.jobCodeIds?.length && forMe(d, u);
  const mayStudy = (d, u) => isAuthor(u) || (d.status === 'published' && forMe(d, u));
  const menuOrdered = () => store.list('menuItems').sort(helpers.byOrder);
  const loc = (d, l) => (l === 'es' && has(d.es?.title) ? d.es.title : d.title);
  const notifyEach = (users, make, link) => { if (users.length) notify(users.map((u) => u.id), (l) => make(DECK_TEXT[l] || DECK_TEXT.en, l), link); };

  // ---------- cards and progress ----------
  /** The menu items a deck of items covers (not 86'd), in menu order. */
  function itemsOf(d) {
    const ids = new Set(list(d.itemIds));
    const cats = list(d.categories);
    return menuOrdered().filter((i) => !i.eightySixed && ((!ids.size && !cats.length) || ids.has(i.id) || cats.some((c) => same(c, i.category))));
  }
  const cardIds = (d) => (d.kind === 'items' ? itemsOf(d).map((i) => i.id) : list(d.cards).map((c) => c.id));
  const deckMarks = (userId) => store.get('deckProgress', userId)?.items || {};
  /** My marks on a deck's cards: { [cardId]: status } (a deck of items: the menu's own flashcard marks). */
  function marksOn(d, userId) {
    const ids = cardIds(d);
    if (d.kind === 'items') {
      const m = store.get('flashcardProgress', userId)?.items || {};
      return Object.fromEntries(ids.filter((id) => m[id]).map((id) => [id, m[id].status]));
    }
    const m = deckMarks(userId);
    return Object.fromEntries(ids.filter((id) => m[`${d.id}:${id}`]).map((id) => [id, m[`${d.id}:${id}`].status]));
  }
  function setDeckMarks(userId, changes) {
    if (!changes.length) return;
    const cur = store.get('deckProgress', userId);
    const items = { ...(cur?.items || {}) };
    for (const [k, status] of changes) { if (status) items[k] = { status, at: iso() }; else delete items[k]; }
    const doc = { userId, items, updatedAt: iso() };
    if (cur) store.update('deckProgress', userId, doc); else store.insert('deckProgress', { id: userId, ...doc });
  }
  function myProgress(d, userId) {
    const marks = marksOn(d, userId);
    const total = cardIds(d).length;
    const known = Object.values(marks).filter((s) => s === 'mastered').length;
    return { total, known, practice: Object.values(marks).filter((s) => s === 'practice').length, done: total > 0 && known >= total, marks };
  }

  function view(d, actor, { full = false } = {}) {
    const author = isAuthor(actor);
    const my = myProgress(d, actor.id);
    const out = {
      id: d.id, title: d.title, es: { title: d.es?.title || '' }, description: d.description || '', kind: d.kind, source: d.source || 'manual', status: d.status,
      field: d.field || 'description', itemIds: list(d.itemIds), categories: list(d.categories), cardCount: my.total,
      jobCodeIds: list(d.jobCodeIds), dueDate: d.dueDate || null, overdue: !!d.dueDate && d.dueDate < today() && !my.done,
      assigned: onToDo(d, actor), publishedAt: d.publishedAt || null, updatedAt: d.updatedAt || d.createdAt || '', focus: d.focus || '',
      my: { known: my.known, practice: my.practice, total: my.total, done: my.done, ...(full ? { marks: my.marks } : {}) },
    };
    if (full) out.cards = d.kind === 'items' ? itemsOf(d).map((i) => ({ id: i.id, itemId: i.id })) : list(d.cards);
    if (author) {
      const people = d.jobCodeIds?.length ? activeUsers().filter((u) => forMe(d, u)) : [];
      out.stats = { assigned: people.length, done: people.filter((u) => myProgress(d, u.id).done).length };
      out.createdBy = store.get('users', d.createdBy)?.name || '';
    }
    return out;
  }

  // ---------- cleaning ----------
  function cleanCard(c, i) {
    const front = text(c?.front, DECK_LIMITS.front);
    const back = para(c?.back, DECK_LIMITS.back);
    if (!front || !back) fail(400, `Card ${i + 1} needs a front and a back`);
    const item = typeof c.itemId === 'string' ? store.get('menuItems', c.itemId) : null;
    const photoId = item && (item.photos || []).some((p) => p.id === c.photoId) ? c.photoId : null;
    return {
      id: typeof c.id === 'string' && /^[\w-]{1,24}$/.test(c.id) ? c.id : uid('crd'), front, back,
      es: { front: text(c.es?.front, DECK_LIMITS.front), back: para(c.es?.back, DECK_LIMITS.back) }, itemId: item ? item.id : null, photoId,
    };
  }
  function cleanDeck(a, cur) {
    const title = text(a.title ?? cur?.title, DECK_LIMITS.title);
    if (!title) fail(400, 'Give the deck a name');
    const kind = a.kind === 'items' || a.kind === 'custom' ? a.kind : cur?.kind || 'custom';
    const dueDate = a.dueDate === undefined ? cur?.dueDate || null : a.dueDate ? String(a.dueDate) : null;
    if (dueDate && !DATE.test(dueDate)) fail(400, 'Pick a due date');
    const jobs = new Set(store.list('jobCodes').map((j) => j.id));
    const items = new Set(store.list('menuItems').map((i) => i.id));
    const out = {
      title, es: { title: text(a.es?.title ?? cur?.es?.title, DECK_LIMITS.title) }, description: para(a.description ?? cur?.description, 300), kind, dueDate,
      jobCodeIds: [...new Set(list(a.jobCodeIds ?? cur?.jobCodeIds).filter((id) => jobs.has(id)))],
    };
    if (kind === 'items') {
      out.field = DECK_FIELDS.includes(a.field) ? a.field : cur?.field || 'description';
      out.itemIds = [...new Set(list(a.itemIds ?? cur?.itemIds).filter((id) => items.has(id)))].slice(0, 300);
      out.categories = [...new Set(list(a.categories ?? cur?.categories).map((c) => text(c, 40)).filter(Boolean))].slice(0, 40);
      out.cards = [];
    } else {
      const cards = list(a.cards ?? cur?.cards);
      if (cards.length > DECK_LIMITS.cards) fail(400, `A deck can have up to ${DECK_LIMITS.cards} cards`);
      out.cards = cards.map(cleanCard);
      const ids = new Set();
      out.cards = out.cards.map((c) => { let id = c.id; while (ids.has(id)) id = uid('crd'); ids.add(id); return { ...c, id }; });
    }
    return out;
  }
  /** The people a published deck goes to (not the author), told in their own language. */
  function tellAssigned(d, actor, before = new Set()) {
    if (d.status !== 'published' || !d.jobCodeIds?.length) return;
    const due = (l) => (d.dueDate ? dayLabel(d.dueDate, l) : '');
    const people = activeUsers().filter((u) => u.id !== actor.id && forMe(d, u));
    notifyEach(people.filter((u) => !before.has(u.id)), (T, l) => T.nNewDeck(loc(d, l), due(l)), `#/training/study/deck/${d.id}`);
  }

  // ---------- the ingredient decks ----------
  function ingredientView(actor) {
    const l = lang(actor);
    const cfg = helpers.config();
    const items = menuOrdered().filter((i) => !i.eightySixed).map((it) => {
      const ing = helpers.itemIngredients(actor, it, cfg, l);
      return { id: it.id, itemId: it.id, name: localizeItem(it, l).name, category: it.category, photoId: it.photos?.[0]?.id || null, list: ing.list, lines: ing.lines, source: ing.source };
    });
    const withIngredients = items.filter((i) => i.list.length);
    const cards = whatsInCards(withIngredients);
    const m = deckMarks(actor.id);
    const marks = Object.fromEntries(cards.filter((c) => m[`${INGREDIENT_DECK}:${c.key}`]).map((c) => [c.key, m[`${INGREDIENT_DECK}:${c.key}`].status]));
    return { items: withIngredients.map(({ id, ...rest }) => rest), whatsIn: cards, marks };
  }

  // ---------- what the AI gets ----------
  function deckPackage(actor, args = {}) {
    needAuthor(actor);
    const source = DECK_SOURCES.includes(args.source) ? args.source : null;
    if (!source) fail(400, 'Pick what the deck is about');
    const st = settings();
    const keep = [...store.list('jobCodes').flatMap((j) => [j.name, j.department]), ...(st.departments || []), ...(st.rooms || [])];
    const scrub = redactor(store.list('users'), keep);
    const r = (s, max) => scrub(text(s, max));
    const content = [];
    const maps = {};
    let suggested = '';
    if (source === 'menu') {
      const ids = new Set(list(args.itemIds));
      const cats = list(args.categories).map((x) => text(x, 40)).filter(Boolean);
      const items = menuOrdered().filter((i) => !i.eightySixed && ((!ids.size && !cats.length) || ids.has(i.id) || cats.some((c) => same(c, i.category)))).slice(0, DECK_LIMITS.aiItems);
      items.forEach((it, n) => {
        const ref = `m${n + 1}`;
        maps[ref] = { kind: 'menu', itemId: it.id };
        content.push({ ref, name: r(it.name, 80), description: scrub(para(it.description, 600)),
          ingredients: helpers.itemIngredients(actor, it).list.map((x) => r(x, 60)), allergens: list(it.allergens).map((a) => allergenLabel(a, 'en')) });
      });
      suggested = cats.length === 1 ? cats[0] : '';
    } else {
      const ids = new Set(list(args.recipeIds));
      const recipes = store.list('recipes').filter((x) => !ids.size || ids.has(x.id)).sort((a, b) => String(a.name).localeCompare(String(b.name))).slice(0, DECK_LIMITS.aiRecipes);
      recipes.forEach((x, n) => {
        const ref = `r${n + 1}`;
        const item = x.menuItemId ? store.get('menuItems', x.menuItemId) : null;
        maps[ref] = { kind: 'recipe', itemId: item?.id || null };
        content.push({ ref, name: r(x.name, 80), ingredients: list(x.ingredients).map((g) => r([g.amount, g.unit, g.name].filter(Boolean).join(' '), 120)),
          allergens: item ? list(item.allergens).map((a) => allergenLabel(a, 'en')) : [] });
      });
      suggested = recipes.length === 1 ? recipes[0].name : '';
    }
    if (!content.length) fail(400, 'There’s nothing to make flashcards from yet');
    const count = Math.min(DECK_LIMITS.aiMax, Math.max(DECK_LIMITS.aiMin, Math.round(Number(args.count) || DECK_LIMITS.aiDefault)));
    const pkg = { source, count, focus: scrub(para(args.focus, 300)), content };
    return { pkg, maps, suggestedTitle: text(suggested, 70), lang: lang(actor) };
  }
  /** The AI's answer → cards (anything unreadable dropped), refs mapped back to menu items. */
  function fromAi(input, maps, count) {
    const out = [];
    for (const raw of list(input?.cards).slice(0, DECK_LIMITS.aiMax + 10)) {
      const front = text(raw?.front_en, DECK_LIMITS.front);
      const back = para(raw?.back_en, DECK_LIMITS.back);
      if (!front || !back || out.some((c) => same(c.front, front))) continue;
      const itemId = maps?.[raw?.ref]?.itemId || null;
      out.push({ id: `c${out.length + 1}`, front, back, es: { front: text(raw?.front_es, DECK_LIMITS.front), back: para(raw?.back_es, DECK_LIMITS.back) },
        itemId: itemId && store.get('menuItems', itemId) ? itemId : null, photoId: null });
    }
    return out.slice(0, count || DECK_LIMITS.aiMax);
  }

  const methods = {
    'decks.ingredients': (actor) => {
      needAuth(actor);
      return ingredientView(actor);
    },
    'decks.list': (actor) => {
      needAuth(actor);
      const author = isAuthor(actor);
      const decks = store.list('flashDecks', (d) => mayStudy(d, actor)).map((d) => view(d, actor))
        .sort((a, b) => (b.assigned && !b.my.done) - (a.assigned && !a.my.done) || (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || String(b.updatedAt).localeCompare(String(a.updatedAt)));
      return { decks, canAuthor: author, fields: DECK_FIELDS };
    },
    'decks.get': (actor, { id } = {}) => {
      needAuth(actor);
      const d = deckById(id);
      if (!d || !mayStudy(d, actor)) fail(404, 'Deck not found');
      return view(d, actor, { full: true });
    },
    'decks.save': (actor, a = {}) => {
      needAuthor(actor);
      const cur = a.id ? deckById(a.id) : null;
      if (a.id && !cur) fail(404, 'Deck not found');
      const before = new Set(cur?.status === 'published' ? activeUsers().filter((u) => cur.jobCodeIds?.length && forMe(cur, u)).map((u) => u.id) : []);
      const doc = { ...cleanDeck(a, cur), updatedAt: iso(), updatedBy: actor.id };
      if (cur?.status === 'published' && doc.kind === 'custom' && !doc.cards.length) fail(400, 'Add at least one card');
      const out = cur ? store.update('flashDecks', cur.id, doc)
        : store.insert('flashDecks', { id: uid('dck'), ...doc, source: 'manual', status: 'draft', createdAt: iso(), createdBy: actor.id });
      if (cur?.status === 'published') {
        tellAssigned(out, actor, before);
        if (cur.dueDate !== out.dueDate && out.dueDate) {
          const due = (l) => dayLabel(out.dueDate, l);
          notifyEach(activeUsers().filter((u) => u.id !== actor.id && before.has(u.id) && !myProgress(out, u.id).done), (T, l) => T.nDeckDue(loc(out, l), due(l)), `#/training/study/deck/${out.id}`);
        }
      }
      return view(out, actor, { full: true });
    },
    'decks.publish': (actor, { id } = {}) => {
      needAuthor(actor);
      const d = deckById(id);
      if (!d) fail(404, 'Deck not found');
      if (!cardIds(d).length) fail(400, 'Add at least one card');
      if (d.status === 'published') return view(d, actor, { full: true });
      const out = store.update('flashDecks', d.id, { status: 'published', publishedAt: iso(), updatedAt: iso(), updatedBy: actor.id });
      tellAssigned(out, actor);
      return view(out, actor, { full: true });
    },
    'decks.unpublish': (actor, { id } = {}) => {
      needAuthor(actor);
      const d = deckById(id);
      if (!d) fail(404, 'Deck not found');
      return view(store.update('flashDecks', d.id, { status: 'draft', updatedAt: iso(), updatedBy: actor.id }), actor, { full: true });
    },
    'decks.delete': (actor, { id } = {}) => {
      needAuthor(actor);
      const d = deckById(id);
      if (!d) fail(404, 'Deck not found');
      store.remove('flashDecks', d.id);
      for (const p of store.list('deckProgress')) {
        const keys = Object.keys(p.items || {}).filter((k) => k.startsWith(`${d.id}:`));
        if (keys.length) setDeckMarks(p.id, keys.map((k) => [k, null]));
      }
      return { ok: true };
    },
    // My mark on one card: status 'mastered' ("I know it"), 'practice' ("Need practice") or 'clear'.
    'decks.mark': (actor, { deckId, cardId, status } = {}) => {
      needAuth(actor);
      if (!STATUSES.includes(status) && status !== 'clear') fail(400, 'Pick “I know it” or “Need practice”');
      const k = text(cardId, 160);
      if (deckId === INGREDIENT_DECK) {
        if (!/^[ic]:[a-z0-9+]{1,150}$/.test(k)) fail(404, 'Card not found');
        setDeckMarks(actor.id, [[`${INGREDIENT_DECK}:${k}`, status === 'clear' ? null : status]]);
        const m = deckMarks(actor.id);
        return { deckId, marks: Object.fromEntries(Object.entries(m).filter(([x]) => x.startsWith(`${INGREDIENT_DECK}:`)).map(([x, v]) => [x.slice(INGREDIENT_DECK.length + 1), v.status])) };
      }
      const d = deckById(deckId);
      if (!d || !mayStudy(d, actor)) fail(404, 'Deck not found');
      if (d.kind === 'items') fail(400, 'Mark menu items with the menu’s flashcards');
      if (!list(d.cards).some((c) => c.id === k)) fail(404, 'Card not found');
      setDeckMarks(actor.id, [[`${d.id}:${k}`, status === 'clear' ? null : status]]);
      const p = myProgress(d, actor.id);
      return { deckId: d.id, marks: p.marks, known: p.known, practice: p.practice, total: p.total, done: p.done };
    },
    'decks.reset': (actor, { deckId } = {}) => {
      needAuth(actor);
      const prefix = `${deckId === INGREDIENT_DECK ? INGREDIENT_DECK : deckById(deckId)?.id || fail(404, 'Deck not found')}:`;
      setDeckMarks(actor.id, Object.keys(deckMarks(actor.id)).filter((k) => k.startsWith(prefix)).map((k) => [k, null]));
      return { ok: true };
    },
    // On my to-do list: decks for my position that I don't know all of yet.
    'decks.summary': (actor) => {
      needAuth(actor);
      const l = lang(actor);
      const decks = store.list('flashDecks', (d) => onToDo(d, actor)).map((d) => ({ d, p: myProgress(d, actor.id) })).filter(({ p }) => !p.done && p.total > 0)
        .map(({ d, p }) => ({ id: d.id, title: loc(d, l), dueDate: d.dueDate || null, overdue: !!d.dueDate && d.dueDate < today(), known: p.known, total: p.total }))
        .sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999'));
      return { decks };
    },
    // The AI's draft (server/learning-ai/ asks it, then calls this with learningInput.deck): saved as a draft to edit.
    'decks.generate': (actor, args = {}) => {
      needAuthor(actor);
      const input = learningInput?.deck;
      if (!input) fail(503, AI_MISSING);
      const prep = deckPackage(actor, args);
      const cards = fromAi(input, input.maps || prep.maps, prep.pkg.count);
      if (cards.length < 3) fail(502, 'The AI’s flashcards couldn’t be read. Try again.');
      const typed = text(args.title, DECK_LIMITS.title);
      const doc = {
        id: uid('dck'), title: typed || text(input.title_en, DECK_LIMITS.title) || prep.suggestedTitle || 'Flashcards', es: { title: typed ? '' : text(input.title_es, DECK_LIMITS.title) },
        description: '', kind: 'custom', source: 'ai', status: 'draft', focus: prep.pkg.focus, cards, jobCodeIds: [], dueDate: null,
        refs: { source: prep.pkg.source, itemIds: list(args.itemIds).slice(0, 60), categories: list(args.categories).map((x) => text(x, 40)).slice(0, 30), recipeIds: list(args.recipeIds).slice(0, 60) },
        ai: { costUsd: Number(input.costUsd) || 0 }, createdAt: iso(), createdBy: actor.id, updatedAt: iso(), updatedBy: actor.id,
      };
      return view(store.insert('flashDecks', doc), actor, { full: true });
    },
  };
  return { methods, planner: { deckPackage } };
}
