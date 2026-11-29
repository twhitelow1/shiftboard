// AI quiz drafts (core/learning.js): a manager picks what a quiz is about (menu items or sections, recipes, or one
// employee manual page such as a policy), the AI drafts 10 multiple-choice questions in English and Spanish
// (server/learning-ai/), the manager edits them, then publishes: the questions become Training's own questions
// (quizQuestions) and the quiz a regular Training quiz (quizzes, source 'ai'), taken on the website and the phone
// like any other. Its attempts feed the leaderboard, staff reviews' menu knowledge and ratings' quiz scores.
//
// Collection quizDrafts:
//   { id, title, es: { title }, source: menu|recipes|policy, refs: { itemIds, categories, recipeIds, pageId }, focus,
//     questions: [{ id, text, choices: [4], correct (index), explain, es: { text, choices, explain }, ref: { kind, id } | null }],
//     status: draft|published, passingScore, jobCodeIds, dueDate, quizId, questionIds, ai: { costUsd },
//     createdAt, createdBy, updatedAt, updatedBy, publishedAt }
//
// Sent to the AI (packageFor): only the content: item names, sections, descriptions, ingredients, allergens, dietary
// tags, selling notes; recipe names, ingredients and steps; or the page's title and text. Short refs (m1, r1, p1),
// never ids, and any staff name, email or phone number in the text replaced (core/learning-util.js redact).
import { uid } from './store.js';
import { text, para, has, DATE, AI_MISSING } from './learning-util.js';
import { allergenLabel } from './training.js';

export const SOURCES = ['menu', 'recipes', 'policy'];
export const QUIZ_SIZE = 10;
export const LIMITS = Object.freeze({ items: 40, recipes: 30, pageChars: 20000, questions: 15, choices: 6, question: 400, choice: 160, explain: 400 });
const DRAFTS = 'quizDrafts';

export function quizDraftApi(c) {
  const { store, fail, needAuth, can, iso } = c;
  const needAuthor = (a) => { needAuth(a); if (!can(a, 'quizAuthor')) fail(403, 'Your role doesn’t include this'); };
  const list = (v) => (Array.isArray(v) ? v : []);

  // ---------- what the AI gets ----------
  /** The content for a quiz, with refs → ids kept here. { pkg, maps, suggestedTitle } */
  function packageFor(actor, args = {}) {
    needAuthor(actor);
    const source = SOURCES.includes(args.source) ? args.source : null;
    if (!source) fail(400, 'Pick what the quiz is about');
    const scrub = c.scrubber();
    const r = (s, max) => scrub(text(s, max));
    const rp = (s, max) => scrub(para(s, max));
    const content = [];
    const maps = {};
    let suggested = '';
    if (source === 'menu') {
      const ids = new Set(list(args.itemIds));
      const cats = list(args.categories).map((x) => text(x, 40).toLowerCase()).filter(Boolean);
      const items = store.list('menuItems', (i) => !i.eightySixed).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        .filter((i) => (!ids.size && !cats.length) || ids.has(i.id) || cats.includes(String(i.category || '').toLowerCase())).slice(0, LIMITS.items);
      items.forEach((i, n) => {
        const ref = `m${n + 1}`;
        maps[ref] = { kind: 'menu', id: i.id };
        content.push({ ref, name: r(i.name, 80), section: r(i.category, 40), description: rp(i.description, 600), price: i.price ?? null,
          ingredients: list(i.keyIngredients).map((x) => r(x, 60)), allergens: list(i.allergens).map((a) => allergenLabel(a, 'en')), dietary: list(i.dietary),
          selling: rp(i.selling?.notes, 600), pairings: rp(i.selling?.pairings, 300) });
      });
      suggested = cats.length === 1 ? items[0]?.category || '' : '';
    } else if (source === 'recipes') {
      const ids = new Set(list(args.recipeIds));
      const recipes = store.list('recipes').filter((x) => !ids.size || ids.has(x.id)).sort((a, b) => String(a.name).localeCompare(String(b.name))).slice(0, LIMITS.recipes);
      recipes.forEach((x, n) => {
        const ref = `r${n + 1}`;
        maps[ref] = { kind: 'recipe', id: x.id };
        content.push({ ref, name: r(x.name, 80), kind: x.kind, section: r(x.section, 40),
          ingredients: list(x.ingredients).map((g) => r([g.amount, g.unit, g.name, g.note ? `(${g.note})` : ''].filter(Boolean).join(' '), 120)),
          method: list(x.method).map((s) => rp(s, 400)), glass: r(x.glass, 60), garnish: r(x.garnish, 80), notes: rp(x.notes, 400) });
      });
      suggested = recipes.length === 1 ? recipes[0].name : '';
    } else {
      const p = store.get('manualPages', String(args.pageId || ''));
      if (!p) fail(404, 'Page not found');
      maps.p1 = { kind: 'page', id: p.id };
      const body = has(p.body) ? p.body : p.es?.body || '';
      content.push({ ref: 'p1', title: r(p.title, 120), text: rp(body, LIMITS.pageChars) });
      suggested = p.title;
    }
    if (!content.length) fail(400, 'There’s nothing to make a quiz from yet');
    const pkg = { source, count: QUIZ_SIZE, focus: rp(args.focus, 300), content };
    return { pkg, maps, suggestedTitle: text(suggested, 70), lang: c.lang(actor) };
  }

  // ---------- cleaning ----------
  /** One question as typed by a manager or answered by the AI: 2–6 choices, one right; Spanish optional. */
  function cleanQuestion(q, i, { strict = true } = {}) {
    const choices = list(q?.choices).map((x) => text(x, LIMITS.choice));
    const keep = choices.map((x, k) => (x ? k : -1)).filter((k) => k >= 0).slice(0, LIMITS.choices);
    const n = Number(q?.correct);
    const qText = para(q?.text, LIMITS.question);
    const bad = !qText || keep.length < 2 || !Number.isInteger(n) || !keep.includes(n);
    if (bad) { if (strict) fail(400, `Question ${i + 1} needs words, two answers and the right one marked`); return null; }
    const esChoices = list(q?.es?.choices).map((x) => text(x, LIMITS.choice));
    return {
      id: text(q.id, 20) || `q${i + 1}`, text: qText, choices: keep.map((k) => choices[k]), correct: keep.indexOf(n), explain: para(q.explain, LIMITS.explain),
      es: { text: para(q.es?.text, LIMITS.question), choices: keep.map((k) => esChoices[k] || ''), explain: para(q.es?.explain, LIMITS.explain) },
      ref: q.ref && typeof q.ref === 'object' && ['menu', 'recipe', 'page'].includes(q.ref.kind) ? { kind: q.ref.kind, id: text(q.ref.id, 60) } : null,
    };
  }
  /** The AI's answer → questions (anything unreadable dropped), refs mapped back to ids. */
  function fromAi(input, maps) {
    const out = [];
    for (const raw of list(input?.questions).slice(0, LIMITS.questions)) {
      const q = cleanQuestion({
        text: raw?.q_en, choices: raw?.choices_en, correct: raw?.correct, explain: raw?.explain_en,
        es: { text: raw?.q_es, choices: raw?.choices_es, explain: raw?.explain_es }, ref: maps?.[raw?.ref] || null,
      }, out.length, { strict: false });
      if (q && !out.some((x) => x.text.toLowerCase() === q.text.toLowerCase())) out.push({ ...q, id: `q${out.length + 1}` });
    }
    return out.slice(0, QUIZ_SIZE);
  }

  const draftById = (id) => { const d = store.get(DRAFTS, String(id || '')); if (!d) fail(404, 'Quiz draft not found'); return d; };
  function view(d) {
    const quiz = d.quizId ? store.get('quizzes', d.quizId) : null;
    const tries = quiz ? store.list('quizAttempts', (t) => t.quizId === quiz.id && t.submittedAt) : [];
    return {
      id: d.id, title: d.title, es: { title: d.es?.title || '' }, source: d.source, refs: d.refs || {}, focus: d.focus || '', questions: d.questions,
      status: d.status, passingScore: d.passingScore ?? 80, jobCodeIds: d.jobCodeIds || [], dueDate: d.dueDate || null,
      quizId: quiz ? quiz.id : null, publishedAt: d.publishedAt || null, createdAt: d.createdAt, updatedAt: d.updatedAt || d.createdAt,
      createdBy: c.nameOf(d.createdBy), takers: new Set(tries.map((t) => t.userId)).size, passed: new Set(tries.filter((t) => t.passed).map((t) => t.userId)).size,
    };
  }
  function cleanMeta(a, cur) {
    const title = text(a.title ?? cur?.title, 80);
    if (!title) fail(400, 'Give the quiz a name');
    const passing = a.passingScore === '' || a.passingScore == null ? (cur?.passingScore ?? 80) : Math.round(Number(a.passingScore));
    if (!(passing >= 1 && passing <= 100)) fail(400, 'Passing score must be 1 to 100');
    const dueDate = a.dueDate === undefined ? cur?.dueDate || null : a.dueDate ? String(a.dueDate) : null;
    if (dueDate && !DATE.test(dueDate)) fail(400, 'Pick a due date');
    const jobs = new Set(store.list('jobCodes').map((j) => j.id));
    return {
      title, es: { title: text(a.es?.title ?? cur?.es?.title, 80) }, passingScore: passing, dueDate,
      jobCodeIds: [...new Set(list(a.jobCodeIds ?? cur?.jobCodeIds).filter((id) => jobs.has(id)))],
    };
  }

  const methods = {
    'quizDrafts.list': (actor) => {
      needAuthor(actor);
      return store.list(DRAFTS).sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt))).map(view);
    },
    'quizDrafts.get': (actor, { id } = {}) => {
      needAuthor(actor);
      return view(draftById(id));
    },
    // The AI's draft (server/learning-ai/ asks it, then calls this with learningInput.quiz): saved as a draft to edit.
    'quizDrafts.generate': (actor, args = {}) => {
      needAuthor(actor);
      const input = c.learningInput?.quiz;
      if (!input) fail(503, AI_MISSING);
      const prep = packageFor(actor, args);
      const questions = fromAi(input, input.maps || prep.maps);
      if (questions.length < 3) fail(502, 'The AI’s quiz couldn’t be read. Try again.');
      const title = text(args.title, 80) || text(input.title_en, 80) || prep.suggestedTitle || 'Quiz';
      const doc = {
        // The AI's Spanish name only goes with its own name (not one the manager typed).
        id: uid('qzd'), title, es: { title: text(args.title, 80) ? '' : text(input.title_es, 80) }, source: prep.pkg.source, focus: prep.pkg.focus,
        refs: { itemIds: list(args.itemIds).slice(0, 60), categories: list(args.categories).map((x) => text(x, 40)).slice(0, 30), recipeIds: list(args.recipeIds).slice(0, 60), pageId: args.pageId ? String(args.pageId) : null },
        questions, status: 'draft', passingScore: 80, jobCodeIds: [], dueDate: null, quizId: null, questionIds: [],
        ai: { costUsd: Number(input.costUsd) || 0 }, createdAt: iso(), createdBy: actor.id, updatedAt: iso(), updatedBy: actor.id,
      };
      return view(store.insert(DRAFTS, doc));
    },
    // Edit the questions and the details before (or after) publishing.
    'quizDrafts.save': (actor, a = {}) => {
      needAuthor(actor);
      const cur = draftById(a.id);
      const patch = { ...cleanMeta(a, cur), updatedAt: iso(), updatedBy: actor.id };
      if (a.questions !== undefined) {
        const qs = list(a.questions).slice(0, LIMITS.questions).map((q, i) => cleanQuestion(q, i));
        if (!qs.length) fail(400, 'Add at least one question');
        patch.questions = qs.map((q, i) => ({ ...q, id: q.id || `q${i + 1}` }));
      }
      return view(store.update(DRAFTS, cur.id, patch));
    },
    // Publish: Training's questions and quiz (assigned positions get the quiz's own "New quiz for you" notification).
    // Publishing again after edits updates the same quiz.
    'quizDrafts.publish': (actor, a = {}) => {
      needAuthor(actor);
      const d0 = draftById(a.id);
      const d = Object.keys(a).some((k) => k !== 'id') ? store.update(DRAFTS, d0.id, { ...cleanMeta(a, d0), updatedAt: iso(), updatedBy: actor.id }) : d0;
      if (!d.questions?.length) fail(400, 'Add at least one question');
      const quiz = d.quizId ? store.get('quizzes', d.quizId) : null;
      const old = quiz ? list(d.questionIds) : [];
      const ids = d.questions.map((q, i) => c.api['quiz.saveQuestion'](actor, {
        ...(old[i] && store.get('quizQuestions', old[i]) ? { id: old[i] } : {}), kind: 'mc', text: q.text, choices: q.choices, correct: q.correct,
        explain: q.explain, es: q.es, audience: 'all', category: '',
      }).id);
      for (const gone of old.slice(ids.length)) if (store.get('quizQuestions', gone)) c.api['quiz.deleteQuestion'](actor, { id: gone });
      const saved = c.api['quiz.save'](actor, {
        ...(quiz ? { id: quiz.id } : {}), title: d.title, es: { title: d.es?.title || '' }, description: quiz?.description || '',
        questionIds: ids, types: ['custom'], count: ids.length, passingScore: d.passingScore ?? 80, jobCodeIds: d.jobCodeIds || [], dueDate: d.dueDate || null,
        feedback: quiz?.feedback || 'each', active: true,
      });
      store.update('quizzes', saved.id, { source: 'ai', topic: d.source, draftId: d.id });
      return view(store.update(DRAFTS, d.id, { status: 'published', quizId: saved.id, questionIds: ids, publishedAt: iso() }));
    },
    // Delete a draft. A published quiz stays in Training (delete it there); people's results always stay.
    'quizDrafts.delete': (actor, { id } = {}) => {
      needAuthor(actor);
      draftById(id);
      store.remove(DRAFTS, String(id));
      return { ok: true };
    },
  };

  return { methods, packageFor, cleanQuestion, fromAi };
}
