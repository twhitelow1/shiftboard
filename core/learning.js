// Learning: AI quizzes, the AI policy builder, policy sign-offs, onboarding checklists and points & badges.
// core/service.js merges these RPCs in (all new: no existing answer changes). Every method checks its own permissions.
//
//   core/quiz-ai.js           quizDrafts.*   a manager has the AI draft a 10-question quiz from the menu, recipes or a
//                                            handbook page, edits it, and publishes it as a regular Training quiz
//   core/policies.js          policies.*     an admin chats with the AI to draft a policy (EN/ES), edits and versions it,
//                                            and publishes it into the employee manual
//   core/signoffs.js          signoffs.*     manual pages that need a signature (typed name + time) from everyone
//   core/onboarding-plans.js  onboarding.*   checklists for new hires: required policies and quizzes; who's done
//   core/gamification.js      points.*       points and badges for all of the above, and a leaderboard (off by default)
//
// Plan feature: `training` (Menu training), like the manual and quizzes. Role features (core/role-features.js), checked
// inside the modules (never per RPC, so the Roles & features parity test holds):
//   quizAuthor        draft, edit and publish AI quizzes (managers and up by default; never employees)
//   policyBuilder     the policy builder (admins; managers when an admin turns it on; never staff)
//   onboardingManage  onboarding checklists, sign-off status and reminders (managers and up; supervisors when turned on)
// Everyone takes quizzes, signs policies and sees their own checklist, points and badges.
//
// The AI never sees people. What leaves for the AI (server/learning-ai/) is the menu, recipes or policy text, with any
// staff name, email address or phone number in it replaced (redact below), and never anyone's id.
import { atLeast, roleOf } from './roles.js';
import { roleAllows } from './role-features.js';
import { addDays, todayStr } from './time.js';
import { quizDraftApi } from './quiz-ai.js';
import { policyApi } from './policies.js';
import { signoffApi } from './signoffs.js';
import { onboardingApi } from './onboarding-plans.js';
import { pointsApi } from './gamification.js';
import { LEARNING_TEXT, REMIND_GAP_HOURS, redactor } from './learning-util.js';

export { QUIZ_PURPOSE, POLICY_PURPOSE, AI_MISSING, LEARNING_TEXT, redact, signatureMatches } from './learning-util.js';

/**
 * All of Learning for one restaurant.
 * @param d { store, settings, fail, now, notify, api, langOf, learningInput, uid }
 *   learningInput  what server/learning-ai/ hands in after asking the AI: { quiz } for quizDrafts.generate,
 *                  { policy } for policies.chat (absent everywhere else: those two methods then answer AI_MISSING)
 */
export function learningApi(d) {
  const { store, settings, fail, now } = d;
  const today = () => todayStr(now());
  const iso = () => now().toISOString();
  const needAuth = (a) => { if (!a) fail(401, 'Please sign in'); };
  const fresh = (a) => (a?.id ? store.get('users', a.id) || a : a);
  /** A role feature (core/role-features.js); Super Admins always. */
  const can = (a, key) => !!a && (roleOf(a) === 'super_admin' || roleAllows(fresh(a), settings())[key] === true);
  const isMgr = (a) => atLeast(a, 'manager');
  const active = () => store.list('users', (u) => u.active !== false);
  /** Who reads the manual and signs policies (the manual's own rule in core/training.js: on the schedule, or a manager). */
  const signers = () => active().filter((u) => u.onSchedule !== false || atLeast(u, 'manager'));
  const nameOf = (id) => store.get('users', id)?.name || '';
  const lang = (u) => d.langOf(u);
  /** Notify people each in their own language: make(T, lang). */
  const notifyEach = (ids, make, link) => { if (ids.length) d.notify(ids, (l) => make(LEARNING_TEXT[l] || LEARNING_TEXT.en, l), link); };
  /** Throttled reminders: true when this person may get a reminder about this item now (and records it). */
  function mayRemind(kind, itemId, userId) {
    const id = `${kind}:${itemId}:${userId}`;
    const cur = store.get('learningReminders', id);
    if (cur && Date.parse(iso()) - Date.parse(cur.at) < REMIND_GAP_HOURS * 3600_000) return false;
    if (cur) store.update('learningReminders', id, { at: iso() }); else store.insert('learningReminders', { id, kind, itemId, userId, at: iso() });
    return true;
  }
  /** Makes text safe for the AI (core/learning-util.js redactor): the team's names, positions and rooms are known here. */
  const scrubber = () => {
    const st = settings();
    const keep = [...store.list('jobCodes').flatMap((j) => [j.name, j.department]), ...(st.departments || []), ...(st.rooms || [])];
    return redactor(store.list('users'), keep);
  };
  const ctx = { ...d, today, iso, needAuth, can, isMgr, active, signers, nameOf, lang, notifyEach, mayRemind, addDays, scrubber };

  const signoffs = signoffApi(ctx);
  ctx.signoffs = signoffs;
  const quizzes = quizDraftApi(ctx);
  const policies = policyApi(ctx);
  const onboarding = onboardingApi(ctx);
  ctx.onboarding = onboarding;
  const points = pointsApi(ctx);
  return {
    methods: { ...signoffs.methods, ...quizzes.methods, ...policies.methods, ...onboarding.methods, ...points.methods },
    /** For server/learning-ai/: what to send the AI (no people), read with the caller's permissions. */
    planner: { quizPackage: quizzes.packageFor, policyPackage: policies.packageFor },
    /** A new person on the team: onboarding checklists set to assign themselves. */
    onNewHire: onboarding.onNewHire,
  };
}
