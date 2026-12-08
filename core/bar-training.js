// Bar training: which bars serve each drink and dish ("Served at"), the auto decks of Menu training → Study, spec cards
// for bartenders, and the fill-in-the-blank recipe quizzes. core/service.js merges these RPCs in (new RPCs only: no
// existing answer changes shape). Every method checks its own permissions.
//
// "Served at" (servedAt: [room], on recipes and menu items): the rooms of Settings → Rooms & positions (settings.areas)
// where it's poured or plated. Empty means everywhere. A recipe and its menu item (recipeId / menuItemId, core/recipe-menu.js)
// keep the same list: setting one sets the other. The bars people can filter by are the rooms some recipe or item names.
//
//   bars.get          everyone: the rooms, the bars in use, and every recipe's and item's servedAt
//   bars.assign       { recipeIds?, itemIds?, rooms, mode: set | add | remove }: recipes need recipesEdit, items managers
//   study.auto        { bar? } everyone: the auto decks (computed from the live menu and recipes, never stored copies):
//                     Food, Cocktails, Mocktails, and per bar "<Bar> cocktails" / "<Bar> mocktails"; empty ones left out
//   study.autoDeck    { id } one auto deck's cards: menu items (their own flashcard marks, training.flashcards.*) and, for
//                     drinks, the spec when the person may read it (recipes: role feature `recipes`; a menu item's own
//                     "How it's made": its recipe group's visibility, kitchen and bar by default)
//   study.mark/reset  my "I know it" / "Need practice" on spec cards (deckProgress, keys 'specs:<card key>')
//   study.autoHide    managers: hide (or show again) an auto deck for the whole restaurant (trainingConfig 'autoDecks')
//   quiz.auto.list    the auto quizzes: Food, Cocktails, Mocktails, each bar's drinks (menu questions), and the recipe
//                     fill-in-the-blank quiz for every bar and each bar (when the person may read specs)
//   quiz.auto.start   { id, mode?, section?, blank?: amounts|ingredients|mixed, extras?: { glass, garnish, method }, fresh? } a try at one (a quizAttempts doc like any quiz, graded on the server)
//
// Recipe questions (SPEC_TYPES) also work in a regular quiz: quiz.save keeps specScope { bar, section, mode } and
// core/training.js asks specsFor() for the drinks (setSpecSource). Answers stay on the server until answered.
import { canManageSchedule, roleOf } from './roles.js';
import { roleAllows } from './role-features.js';
import { SUB_SECTION, recipeKey } from './recipe-import.js';
import { localizeItem } from './training.js';
import {
  SPEC_TYPES, SPEC_MODES, SPEC_BLANKS, SPEC_EXTRAS, AUTO_KINDS, SPEC_TEXT, SPIRIT_FREE, NOT_COCKTAIL, fmtAmount, specOf, specFromItem, specPool,
} from './spec-quiz.js';

export { SPEC_TYPES, SPEC_MODES };
const MAX_ROOMS = 30;
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// ---------------------------------------------------------------- bars

const cleanRoom = (s) => text(s, 60);
const sameRoom = (a, b) => !!recipeKey(a) && recipeKey(a) === recipeKey(b);
/** Is something served at this bar? Nothing listed means everywhere. */
export const servedAtBar = (servedAt, bar) => !bar || !Array.isArray(servedAt) || !servedAt.length || servedAt.some((x) => sameRoom(x, bar));
/** What kind of auto deck an entry goes in: food, cocktails, mocktails, or null (beer, wine, coffee…). */
export function deckKindOf({ food, drink, sections }) {
  if (food) return 'food';
  if (!drink) return 'food';
  const s = sections.filter(Boolean).join(' | ');
  if (SPIRIT_FREE.test(s)) return 'mocktails';
  if (NOT_COCKTAIL.test(sections[0] || '')) return null;
  return 'cocktails';
}
const isSub = (r) => [SUB_SECTION.beverage, SUB_SECTION.food].some((x) => recipeKey(x) === recipeKey(r.section));

export function barTrainingApi({ store, settings, fail, now, langOf, helpers, api }) {
  const iso = () => now().toISOString();
  const needAuth = (a) => { if (!a) fail(401, 'Please sign in'); };
  const fresh = (a) => (a?.id ? store.get('users', a.id) || a : a);
  const isMgr = (a) => canManageSchedule(a);
  const needMgr = (a) => { needAuth(a); if (!isMgr(a)) fail(403, 'Managers only'); };
  const canEditRecipes = (a) => !!a && (roleOf(a) === 'super_admin' || roleAllows(fresh(a), settings()).recipesEdit === true);
  const lang = (a) => langOf(fresh(a));
  const T = (a) => SPEC_TEXT[lang(a)] || SPEC_TEXT.en;
  const served = (d) => (Array.isArray(d?.servedAt) ? d.servedAt : []);

  // ---------- rooms and bars ----------
  const rooms = () => [...new Set((settings().areas || []).map(cleanRoom).filter(Boolean))];
  /** The rooms something is served at, in the rooms' order (names no longer in the layout last). */
  const ordered = (list) => {
    const rs = rooms();
    const uniq = list.map(cleanRoom).filter((x, i, a) => x && a.findIndex((y) => sameRoom(x, y)) === i);
    return uniq.sort((a, b) => (rs.findIndex((r) => sameRoom(r, a)) + 1 || 999) - (rs.findIndex((r) => sameRoom(r, b)) + 1 || 999));
  };
  /** The bars to filter by: every room some recipe or menu item names. */
  const bars = () => ordered([...store.list('recipes'), ...store.list('menuItems')].flatMap(served));
  const itemServed = (it, r = helpers.linkedRecipe(it)) => (served(it).length ? served(it) : served(r));

  // ---------- what's on the menu ----------
  /** Every menu item (not 86'd) and every recipe that isn't on the menu, as auto-deck entries. */
  function entries(actor) {
    const l = lang(actor);
    const out = [];
    const onMenu = new Set();
    for (const it of store.list('menuItems').sort(helpers.byOrder)) {
      const r = helpers.linkedRecipe(it);
      if (r) onMenu.add(r.id);
      if (it.eightySixed) continue;
      const kind = deckKindOf({ food: r?.kind === 'food', drink: r?.kind === 'beverage' || helpers.isDrink(it), sections: [it.category, r?.section] });
      out.push({ key: `i:${it.id}`, itemId: it.id, recipeId: r?.id || null, name: localizeItem(it, l).name, section: it.category || '', kind, servedAt: ordered(itemServed(it, r)), photoId: it.photos?.[0]?.id || null });
    }
    for (const r of store.list('recipes').sort((a, b) => String(a.section).localeCompare(String(b.section)) || String(a.name).localeCompare(String(b.name)))) {
      if (onMenu.has(r.id) || isSub(r) || (r.menuItemId && store.get('menuItems', r.menuItemId))) continue;
      const kind = r.kind === 'food' ? 'food' : deckKindOf({ drink: true, sections: [r.section] });
      out.push({ key: `r:${r.id}`, itemId: null, recipeId: r.id, name: r.name, section: r.section || '', kind, servedAt: ordered(served(r)), photoId: null });
    }
    return out;
  }
  /** The spec this person may read for an entry, or null: the recipe's, else the menu item's own "How it's made". */
  function specFor(actor, e, cfg = helpers.config()) {
    const r = e.recipeId ? store.get('recipes', e.recipeId) : null;
    if (r && (r.ingredients || []).length) return helpers.mayReadRecipes(actor) ? { source: 'recipe', ...specOf(r) } : null;
    const it = e.itemId ? store.get('menuItems', e.itemId) : null;
    if (!it || !(it.recipe?.ingredients || []).length || !helpers.canSee(actor, it, 'recipe', cfg)) return null;
    return { source: 'item', ...specFromItem(localizeItem(it, lang(actor)).recipe) };
  }

  // ---------- auto decks ----------
  const hiddenDecks = () => (store.get('trainingConfig', 'autoDecks')?.hidden || []).filter((x) => typeof x === 'string');
  const deckId = (kind, bar) => (bar ? `bar:${bar}:${kind}` : kind);
  function parseDeck(id) {
    const s = String(id ?? '');
    if (AUTO_KINDS.includes(s)) return { kind: s, bar: '' };
    const m = s.match(/^bar:(.{1,60}):(food|cocktails|mocktails)$/);
    if (!m) return null;
    const bar = bars().find((b) => sameRoom(b, m[1]));
    return bar ? { kind: m[2], bar } : null;
  }
  const deckTitle = (actor, kind, bar) => (bar ? T(actor).barDeck[kind](bar) : T(actor).deck[kind]);
  const specMarks = (userId) => {
    const m = store.get('deckProgress', userId)?.items || {};
    return Object.fromEntries(Object.entries(m).filter(([k]) => k.startsWith('specs:')).map(([k, v]) => [k.slice(6), v.status]));
  };
  /** One auto deck's cards, as this person sees them. A card with neither a menu item nor a readable spec is left out. */
  function deckCards(actor, kind, bar, all = entries(actor)) {
    const cfg = helpers.config();
    return all.filter((e) => e.kind === kind && servedAtBar(e.servedAt, bar)).map((e) => {
      const spec = kind === 'food' && e.itemId ? null : specFor(actor, e, cfg); // food: the menu's flashcards (a recipe-only dish: its recipe)
      return { ...e, spec };
    }).filter((c) => c.itemId || c.spec);
  }
  function deckSummary(actor, kind, bar, all, marks, menuMarks) {
    const cards = deckCards(actor, kind, bar, all);
    const status = (c) => (c.spec ? marks[c.key] : menuMarks[c.itemId]?.status);
    const id = deckId(kind, bar);
    return {
      id, kind, bar, title: deckTitle(actor, kind, bar), cards: cards.length, specs: cards.filter((c) => c.spec).length,
      known: cards.filter((c) => status(c) === 'mastered').length, practice: cards.filter((c) => status(c) === 'practice').length,
      hidden: hiddenDecks().includes(id),
    };
  }
  function autoView(actor, a = {}) {
    const inUse = bars();
    const bar = a.bar ? inUse.find((b) => sameRoom(b, a.bar)) || '' : '';
    const all = entries(actor);
    const marks = specMarks(actor.id);
    const menuMarks = store.get('flashcardProgress', actor.id)?.items || {};
    const list = bar
      ? [deckSummary(actor, 'food', bar, all, marks, menuMarks), deckSummary(actor, 'cocktails', bar, all, marks, menuMarks), deckSummary(actor, 'mocktails', bar, all, marks, menuMarks)]
      : [...AUTO_KINDS.map((k) => deckSummary(actor, k, '', all, marks, menuMarks)),
        ...inUse.flatMap((b) => ['cocktails', 'mocktails'].map((k) => deckSummary(actor, k, b, all, marks, menuMarks)))];
    const mgr = isMgr(actor);
    return { bars: inUse, bar, decks: list.filter((d) => d.cards > 0 && (mgr || !d.hidden)), canHide: mgr };
  }

  // ---------- specs for quizzes (core/training.js asks for them) ----------
  /** The specs a quiz covers for this person: its specScope (bar, section) or the drinks among its menu items. */
  function specsFor(actor, quiz = {}, scopeItems = null) {
    const all = entries(actor).filter((e) => e.kind === 'cocktails' || e.kind === 'mocktails');
    const cfg = helpers.config();
    const sc = quiz.specScope || null;
    const picked = all.filter((e) => {
      if (sc) return servedAtBar(e.servedAt, sc.bar) && (!sc.section || sc.section === e.kind || recipeKey(sc.section) === recipeKey(e.section));
      if (!scopeItems || (!(quiz.categories || []).length && !(quiz.itemIds || []).length)) return true;
      return !!e.itemId && scopeItems.some((i) => i.id === e.itemId);
    });
    const withSpec = (list) => list.map((e) => ({ e, s: specFor(actor, e, cfg) })).filter((x) => x.s && x.s.lines.length)
      .map(({ e, s }) => ({ key: e.key, name: e.name, itemId: e.itemId, recipeId: e.recipeId, lines: s.lines, method: s.method, glass: s.glass, garnish: s.garnish }));
    return { specs: withSpec(picked), pool: specPool(withSpec(all)) };
  }

  // ---------- auto quizzes ----------
  /** The auto quizzes this person can take: { id, kind: 'menu' | 'spec', bar, title, items | drinks }. */
  function autoQuizzes(actor) {
    const all = entries(actor);
    const t = T(actor);
    const out = [];
    const items = (pred) => all.filter((e) => e.itemId && pred(e)).map((e) => e.itemId);
    for (const k of AUTO_KINDS) out.push({ id: `menu:${k}`, kind: 'menu', bar: '', title: t.quiz[k], itemIds: items((e) => e.kind === k) });
    for (const b of bars()) out.push({ id: `menu:bar:${b}`, kind: 'menu', bar: b, title: t.quiz.bar(b), itemIds: items((e) => (e.kind === 'cocktails' || e.kind === 'mocktails') && servedAtBar(e.servedAt, b)) });
    const specCount = (bar) => specsFor(actor, { specScope: { bar, section: '' } }).specs.length;
    out.push({ id: 'spec', kind: 'spec', bar: '', title: t.quiz.spec, drinks: specCount('') });
    for (const b of bars()) out.push({ id: `spec:bar:${b}`, kind: 'spec', bar: b, title: t.quiz.specBar(b), drinks: specCount(b) });
    return out.filter((q) => (q.kind === 'menu' ? q.itemIds.length > 0 : q.drinks > 0));
  }
  function findAuto(actor, id) {
    const s = String(id ?? '');
    const q = autoQuizzes(actor).find((x) => x.id === s || (x.bar && s.toLowerCase() === x.id.toLowerCase()));
    if (!q) fail(404, 'Quiz not found');
    return q;
  }
  const autoKey = (id, mode, section) => `auto:${id}${mode ? `|${mode}` : ''}${section ? `|${section}` : ''}`;

  // ---------- assigning bars ----------
  function cleanRooms(list) {
    const known = rooms();
    const out = [];
    for (const raw of (Array.isArray(list) ? list : []).slice(0, MAX_ROOMS)) {
      const r = cleanRoom(raw);
      if (!r) continue;
      const hit = known.find((k) => sameRoom(k, r));
      if (!hit) fail(400, `There’s no room called ${r}`);
      if (!out.some((x) => sameRoom(x, hit))) out.push(hit);
    }
    return out;
  }
  const merge = (cur, rs, mode) => (mode === 'add' ? ordered([...cur, ...rs]) : mode === 'remove' ? cur.filter((x) => !rs.some((y) => sameRoom(x, y))) : ordered(rs));
  /** Set a recipe's bars and its menu item's (and the other way round), so the two always agree. */
  function setServed(kind, id, list) {
    const at = iso();
    if (kind === 'recipe') {
      const r = store.get('recipes', id);
      store.update('recipes', id, { servedAt: list, servedAtUpdatedAt: at });
      const it = (r.menuItemId && store.get('menuItems', r.menuItemId)) || store.list('menuItems', (i) => i.recipeId === id)[0];
      if (it) store.update('menuItems', it.id, { servedAt: list });
    } else {
      const it = store.get('menuItems', id);
      store.update('menuItems', id, { servedAt: list });
      const r = helpers.linkedRecipe(it);
      if (r) store.update('recipes', r.id, { servedAt: list, servedAtUpdatedAt: at });
    }
  }
  function barsView(actor) {
    return {
      rooms: rooms(), bars: bars(),
      recipes: Object.fromEntries(store.list('recipes').filter((r) => served(r).length).map((r) => [r.id, ordered(served(r))])),
      items: Object.fromEntries(store.list('menuItems').filter((i) => itemServed(i).length).map((i) => [i.id, ordered(itemServed(i))])),
      canEditRecipes: canEditRecipes(actor), canEditItems: isMgr(actor),
    };
  }

  const methods = {
    'bars.get': (actor) => { needAuth(actor); return barsView(actor); },
    'bars.assign': (actor, a = {}) => {
      needAuth(actor);
      const recipeIds = [...new Set((Array.isArray(a.recipeIds) ? a.recipeIds : []).filter((x) => typeof x === 'string'))].slice(0, 500);
      const itemIds = [...new Set((Array.isArray(a.itemIds) ? a.itemIds : []).filter((x) => typeof x === 'string'))].slice(0, 500);
      if (!recipeIds.length && !itemIds.length) fail(400, 'Pick at least one recipe');
      if (recipeIds.length && !canEditRecipes(actor)) fail(403, 'Only managers can edit recipes');
      if (itemIds.length && !isMgr(actor)) fail(403, 'Managers only');
      const mode = ['set', 'add', 'remove'].includes(a.mode) ? a.mode : 'set';
      const rs = cleanRooms(a.rooms);
      for (const id of recipeIds) if (!store.get('recipes', id)) fail(404, 'Recipe not found');
      for (const id of itemIds) if (!store.get('menuItems', id)) fail(404, 'Menu item not found');
      for (const id of recipeIds) setServed('recipe', id, merge(served(store.get('recipes', id)), rs, mode));
      for (const id of itemIds) setServed('item', id, merge(itemServed(store.get('menuItems', id)), rs, mode));
      return barsView(actor);
    },
    'study.auto': (actor, a = {}) => { needAuth(actor); return autoView(actor, a); },
    'study.autoDeck': (actor, { id } = {}) => {
      needAuth(actor);
      const d = parseDeck(id);
      if (!d || (hiddenDecks().includes(deckId(d.kind, d.bar)) && !isMgr(actor))) fail(404, 'Deck not found');
      const marks = specMarks(actor.id);
      const cards = deckCards(actor, d.kind, d.bar).map((c) => ({
        key: c.key, itemId: c.itemId, recipeId: c.recipeId, name: c.name, section: c.section, servedAt: c.servedAt, photoId: c.photoId,
        spec: c.spec ? { ...c.spec, lines: c.spec.lines.map((l) => ({ ...l, amount: fmtAmount(l.amount) })) } : null,
        status: c.spec ? marks[c.key] || null : null,
      }));
      return { id: deckId(d.kind, d.bar), kind: d.kind, bar: d.bar, title: deckTitle(actor, d.kind, d.bar), cards };
    },
    'study.mark': (actor, { key, status } = {}) => {
      needAuth(actor);
      if (!['mastered', 'practice', 'clear'].includes(status)) fail(400, 'Pick “I know it” or “Need practice”');
      const k = String(key ?? '');
      const m = k.match(/^([ir]):([\w-]{1,60})$/);
      if (!m || !store.get(m[1] === 'i' ? 'menuItems' : 'recipes', m[2])) fail(404, 'Card not found');
      const cur = store.get('deckProgress', actor.id);
      const items = { ...(cur?.items || {}) };
      if (status === 'clear') delete items[`specs:${k}`]; else items[`specs:${k}`] = { status, at: iso() };
      const doc = { userId: actor.id, items, updatedAt: iso() };
      if (cur) store.update('deckProgress', actor.id, doc); else store.insert('deckProgress', { id: actor.id, ...doc });
      return { marks: specMarks(actor.id) };
    },
    'study.reset': (actor) => {
      needAuth(actor);
      const cur = store.get('deckProgress', actor.id);
      if (cur) store.update('deckProgress', actor.id, { items: Object.fromEntries(Object.entries(cur.items || {}).filter(([k]) => !k.startsWith('specs:'))), updatedAt: iso() });
      return { marks: {} };
    },
    'study.autoHide': (actor, { id, hidden } = {}) => {
      needMgr(actor);
      const d = parseDeck(id);
      if (!d) fail(404, 'Deck not found');
      const key = deckId(d.kind, d.bar);
      const list = hiddenDecks().filter((x) => x !== key);
      if (hidden) list.push(key);
      const doc = { hidden: list.slice(-100), updatedAt: iso(), updatedBy: actor.id };
      if (store.get('trainingConfig', 'autoDecks')) store.update('trainingConfig', 'autoDecks', doc); else store.insert('trainingConfig', { id: 'autoDecks', ...doc });
      return autoView(actor, {});
    },
    'quiz.auto.list': (actor) => {
      needAuth(actor);
      const mine = store.list('quizAttempts', (x) => x.userId === actor.id && String(x.quizId || '').startsWith('auto:'));
      const quizzes = autoQuizzes(actor).map((q) => {
        const tries = mine.filter((x) => x.auto?.id === q.id);
        const done = tries.filter((x) => x.submittedAt);
        return {
          id: q.id, kind: q.kind, bar: q.bar, title: q.title, count: q.kind === 'menu' ? q.itemIds.length : q.drinks,
          my: { attempts: done.length, best: done.length ? Math.max(...done.map((x) => x.pct || 0)) : null, openAttemptId: tries.find((x) => !x.submittedAt)?.id || null },
        };
      });
      return { quizzes, bars: bars(), modes: SPEC_MODES, blanks: SPEC_BLANKS, extras: Object.keys(SPEC_EXTRAS), canPublish: isMgr(actor) };
    },
    'quiz.auto.start': (actor, { id, mode, section, blank, extras, fresh = false } = {}) => {
      needAuth(actor);
      const q = findAuto(actor, id);
      const spec = q.kind === 'spec';
      const m = spec ? (SPEC_MODES.includes(mode) ? mode : 'mixed') : '';
      const sec = spec ? text(section, 40) : '';
      const b = spec ? (SPEC_BLANKS.includes(blank) ? blank : 'amounts') : '';
      // Glass, garnish and method blanks: each on unless switched off (not in "full spec", which is the lines only).
      const ex = Object.keys(SPEC_EXTRAS).filter((k) => !extras || extras[k] !== false);
      const types = ['specAmount', 'specIngredient', ...ex.map((k) => SPEC_EXTRAS[k])];
      const quizId = spec ? `${autoKey(q.id, m, sec)}|${b}|${ex.join('+') || '-'}` : autoKey(q.id, m, sec);
      const open = store.list('quizAttempts', (x) => x.userId === actor.id && x.quizId === quizId && !x.submittedAt);
      if (open.length && !fresh) return api['quiz.attempt.get'](actor, { id: open[0].id });
      for (const x of open) store.remove('quizAttempts', x.id);
      const virtual = q.kind === 'menu'
        ? { id: quizId, title: q.title, itemIds: q.itemIds, categories: [], types: ['photo', 'allergen', 'ingredient', 'category', 'price', 'description', 'whichHas'], count: 10, feedback: 'each', passingScore: 80 }
        : { id: quizId, title: q.title, itemIds: [], categories: [], types, specScope: { bar: q.bar, section: sec, mode: m, blank: b }, count: m === 'full' ? 5 : 10, feedback: 'each', passingScore: 80 };
      return helpers.startVirtual(actor, virtual, { id: q.id, kind: q.kind, bar: q.bar, mode: m, section: sec, ...(spec ? { blank: b, extras: Object.fromEntries(Object.keys(SPEC_EXTRAS).map((k) => [k, ex.includes(k)])) } : {}) });
    },
  };
  return { methods, specsFor, entries };
}
