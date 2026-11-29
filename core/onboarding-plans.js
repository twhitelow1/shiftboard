// Onboarding checklists (core/learning.js): a manager bundles required policies (manual pages to sign) and quizzes
// to pass into a checklist, assigns it to new hires (by hand, or by itself when someone new is added in the positions it
// lists), and sees who's done. Not the invitation wizard (server/onboarding.js), which sets up the account itself.
//
// Collections:
//   onboardingPlans        { id, name, es: { name }, description, items: [{ kind: 'policy', pageId } | { kind: 'quiz', quizId }],
//                            jobCodeIds (auto-assign to new hires in these positions; empty: everyone new), autoAssign, dueDays,
//                            createdAt, createdBy, updatedAt }
//   onboardingAssignments  { id, planId, userId, assignedAt, assignedBy (null: automatic), dueDate }
// Progress is never stored: a policy item is done when the person's signature counts (or, for a page that doesn't ask for
// one, when they've read the current version); a quiz item when they passed that quiz. Done at: the latest of those times.
import { uid } from './store.js';
import { text, para, DATE } from './learning-util.js';
import { localize, dayLabel } from './training.js';

export const PLAN_COL = 'onboardingPlans';
export const ASSIGN_COL = 'onboardingAssignments';
export const NEW_HIRE_DAYS = 30;
const MAX_ITEMS = 30;

export function onboardingApi(c) {
  const { store, fail, needAuth, can, iso, today, addDays, lang, notifyEach, mayRemind, active } = c;
  const needManage = (a) => { needAuth(a); if (!can(a, 'onboardingManage')) fail(403, 'Your role doesn’t include this'); };
  const planById = (id) => { const p = store.get(PLAN_COL, String(id || '')); if (!p) fail(404, 'Checklist not found'); return p; };
  const plans = () => store.list(PLAN_COL).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const planName = (p, l) => (l === 'es' && p.es?.name ? p.es.name : p.name);

  /** One item for one person: { kind, id, title, done, at }. */
  function itemState(item, userId, l) {
    if (item.kind === 'policy') {
      const p = store.get('manualPages', item.pageId);
      if (!p) return { kind: 'policy', id: item.pageId, title: '', missing: true, done: true, at: null };
      let at = null;
      if (p.signoff?.required) at = c.signoffs.currentSig(p, userId)?.at || null;
      else { const ack = store.get('manualAcks', `${p.id}:${userId}`); at = ack && (ack.version || 0) >= (p.ackVersion || 1) ? ack.at : null; }
      return { kind: 'policy', id: p.id, title: localize(p, l).title, sign: !!p.signoff?.required, done: !!at, at };
    }
    const q = store.get('quizzes', item.quizId);
    if (!q) return { kind: 'quiz', id: item.quizId, title: '', missing: true, done: true, at: null };
    const pass = store.list('quizAttempts', (t) => t.quizId === q.id && t.userId === userId && t.submittedAt && t.passed).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))[0];
    return { kind: 'quiz', id: q.id, title: localize(q, l).title, done: !!pass, at: pass?.submittedAt || null, pct: pass?.pct ?? null };
  }
  /** An assignment with its progress (as the viewer reads it). */
  function progress(a, viewer) {
    const p = store.get(PLAN_COL, a.planId);
    const l = lang(viewer);
    const items = (p?.items || []).map((it) => itemState(it, a.userId, l)).filter((x) => !x.missing);
    const done = items.filter((x) => x.done).length;
    const complete = items.length > 0 && done === items.length;
    const completedAt = complete ? items.map((x) => x.at).filter(Boolean).sort().pop() || a.assignedAt : null;
    return {
      id: a.id, planId: a.planId, planName: p ? planName(p, l) : '', userId: a.userId, name: c.nameOf(a.userId), assignedAt: a.assignedAt, dueDate: a.dueDate || null,
      items, done, total: items.length, complete, completedAt, onTime: complete && (!a.dueDate || String(completedAt).slice(0, 10) <= a.dueDate),
      overdue: !complete && !!a.dueDate && a.dueDate < today(),
    };
  }
  function cleanPlan(a, cur) {
    const name = text(a.name ?? cur?.name, 80);
    if (!name) fail(400, 'Give the checklist a name');
    const jobs = new Set(store.list('jobCodes').map((j) => j.id));
    const items = [];
    for (const raw of (Array.isArray(a.items) ? a.items : cur?.items || []).slice(0, MAX_ITEMS)) {
      if (raw?.kind === 'policy' && store.get('manualPages', raw.pageId) && !items.some((x) => x.kind === 'policy' && x.pageId === raw.pageId)) items.push({ kind: 'policy', pageId: raw.pageId });
      if (raw?.kind === 'quiz' && store.get('quizzes', raw.quizId) && !items.some((x) => x.kind === 'quiz' && x.quizId === raw.quizId)) items.push({ kind: 'quiz', quizId: raw.quizId });
    }
    if (!items.length) fail(400, 'Add at least one policy or quiz');
    const days = a.dueDays === undefined ? cur?.dueDays ?? 14 : Math.round(Number(a.dueDays));
    if (!(days >= 1 && days <= 120)) fail(400, 'Pick 1 to 120 days to finish');
    return {
      name, es: { name: text(a.es?.name ?? cur?.es?.name, 80) }, description: para(a.description ?? cur?.description, 500), items,
      jobCodeIds: [...new Set((Array.isArray(a.jobCodeIds) ? a.jobCodeIds : cur?.jobCodeIds || []).filter((id) => jobs.has(id)))],
      autoAssign: a.autoAssign === undefined ? !!cur?.autoAssign : !!a.autoAssign, dueDays: days,
    };
  }
  /** Assign a checklist to people (anyone who already has it is skipped). Returns the new assignments. */
  function assign(plan, userIds, actor, dueDate) {
    const made = [];
    for (const userId of [...new Set(userIds)]) {
      const u = store.get('users', userId);
      if (!u || u.active === false) continue;
      if (store.list(ASSIGN_COL, (x) => x.planId === plan.id && x.userId === userId).length) continue;
      made.push(store.insert(ASSIGN_COL, { id: uid('onb'), planId: plan.id, userId, assignedAt: iso(), assignedBy: actor?.id || null, dueDate: dueDate || addDays(today(), plan.dueDays || 14) }));
    }
    const byDue = new Map();
    for (const a of made) (byDue.get(a.dueDate) || byDue.set(a.dueDate, []).get(a.dueDate)).push(a.userId);
    for (const [due, ids] of byDue) notifyEach(ids.filter((id) => id !== actor?.id), (T, l) => T.onboardingNew(planName(plan, l), dayLabel(due, l)), '#/learning');
    return made;
  }

  const methods = {
    'onboarding.plans.list': (actor) => {
      needManage(actor);
      const l = lang(actor);
      return plans().map((p) => {
        const mine = store.list(ASSIGN_COL, (a) => a.planId === p.id).map((a) => progress(a, actor));
        return { ...p, items: p.items.map((it) => itemState(it, '', l)).map(({ kind, id, title, missing, sign }) => ({ kind, id, title, missing: !!missing, sign: !!sign })),
          assigned: mine.length, complete: mine.filter((x) => x.complete).length, overdue: mine.filter((x) => x.overdue).length };
      });
    },
    'onboarding.plans.save': (actor, a = {}) => {
      needManage(actor);
      const cur = a.id ? planById(a.id) : null;
      const doc = { ...cleanPlan(a, cur), updatedAt: iso() };
      return cur ? store.update(PLAN_COL, cur.id, doc) : store.insert(PLAN_COL, { id: uid('onp'), ...doc, createdAt: iso(), createdBy: actor.id });
    },
    'onboarding.plans.delete': (actor, { id } = {}) => {
      needManage(actor);
      planById(id);
      for (const a of store.list(ASSIGN_COL, (x) => x.planId === id)) store.remove(ASSIGN_COL, a.id);
      store.remove(PLAN_COL, id);
      return { ok: true };
    },
    'onboarding.assign': (actor, { planId, userIds, dueDate } = {}) => {
      needManage(actor);
      const p = planById(planId);
      if (dueDate && !DATE.test(String(dueDate))) fail(400, 'Pick a due date');
      const ids = Array.isArray(userIds) ? userIds.map(String) : [];
      if (!ids.length) fail(400, 'Pick someone on the team');
      return { assigned: assign(p, ids, actor, dueDate || null).length };
    },
    'onboarding.unassign': (actor, { id } = {}) => {
      needManage(actor);
      if (!store.remove(ASSIGN_COL, String(id || ''))) fail(404, 'Checklist not found');
      return { ok: true };
    },
    // Managers: who's on which checklist and how far along; new hires without one.
    'onboarding.status.get': (actor, { planId = '' } = {}) => {
      needManage(actor);
      const rows = store.list(ASSIGN_COL, (a) => !planId || a.planId === planId).map((a) => progress(a, actor))
        .sort((a, b) => a.complete - b.complete || b.overdue - a.overdue || a.name.localeCompare(b.name));
      const since = addDays(today(), -NEW_HIRE_DAYS);
      const withPlan = new Set(store.list(ASSIGN_COL).map((a) => a.userId));
      const newHires = active().filter((u) => String(u.createdAt || '').slice(0, 10) >= since && !withPlan.has(u.id) && u.onSchedule !== false)
        .map((u) => ({ userId: u.id, name: u.name, createdAt: u.createdAt })).sort((a, b) => a.name.localeCompare(b.name));
      return { rows, newHires, people: active().map((u) => ({ userId: u.id, name: u.name })).sort((a, b) => a.name.localeCompare(b.name)) };
    },
    // Mine: my checklists and each step.
    'onboarding.my.get': (actor) => {
      needAuth(actor);
      return { checklists: store.list(ASSIGN_COL, (a) => a.userId === actor.id).map((a) => progress(a, actor)).sort((a, b) => a.complete - b.complete || String(a.dueDate).localeCompare(String(b.dueDate))) };
    },
    // Remind everyone (or the given assignments) with steps left, at most once a day each.
    'onboarding.remind': (actor, { ids = null } = {}) => {
      needManage(actor);
      let reminded = 0;
      for (const a of store.list(ASSIGN_COL, (x) => !Array.isArray(ids) || ids.includes(x.id))) {
        const pr = progress(a, actor);
        if (pr.complete || !pr.total || !mayRemind('onboarding', a.id, a.userId)) continue;
        const p = store.get(PLAN_COL, a.planId);
        notifyEach([a.userId], (T, l) => T.onboardingRemind(planName(p, l), pr.total - pr.done), '#/learning');
        reminded++;
      }
      return { reminded };
    },
  };

  /** Someone new on the team: every checklist set to assign itself whose positions match (or that lists none). */
  function onNewHire(userId) {
    const u = store.get('users', userId);
    if (!u || u.active === false) return 0;
    const mine = new Set((u.jobCodes || []).map((j) => j.jobCodeId));
    let n = 0;
    for (const p of plans().filter((x) => x.autoAssign && (!(x.jobCodeIds || []).length || x.jobCodeIds.some((id) => mine.has(id))))) n += assign(p, [userId], null, null).length;
    return n;
  }

  return { methods, onNewHire, progress, assignmentsOf: (userId) => store.list(ASSIGN_COL, (a) => a.userId === userId) };
}
