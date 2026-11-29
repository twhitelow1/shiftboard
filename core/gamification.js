// Points & badges (core/learning.js): optional per restaurant, off until an admin turns it on. Points come from what
// people already do: passing quizzes, signing policies on time, finishing onboarding. A leaderboard of the last 90 days,
// which managers turn on or off (while it's off, only managers see it, as a preview).
//
// Nothing is stored but the switches: points and badges are worked out from quiz attempts, signatures and checklists
// every time, so they're always right after edits, deleted quizzes or a changed rule.
//   gamificationConfig 'main': { enabled, leaderboard, updatedAt, updatedBy }
import { atLeast } from './roles.js';
import { addDays } from './time.js';

export const CONFIG_COL = 'gamificationConfig';
export const POINTS = Object.freeze({ quizPassed: 10, perfectScore: 5, signedOnTime: 5, signedLate: 2, onboardingDone: 25, onboardingOnTime: 10 });
export const BADGES = Object.freeze([
  { key: 'firstQuiz', need: 1, of: 'quizzesPassed' },
  { key: 'quizPro', need: 5, of: 'quizzesPassed' },
  { key: 'perfect', need: 1, of: 'perfectScores' },
  { key: 'onTime', need: 3, of: 'signedOnTime' },
  { key: 'onboarded', need: 1, of: 'onboardingsDone' },
  { key: 'caughtUp', need: 1, of: 'caughtUp' },
]);
export const LEADERBOARD_DAYS = 90;
const TOP = 25;

export function pointsApi(c) {
  const { store, fail, needAuth, iso, today, signers } = c;
  const config = () => { const x = store.get(CONFIG_COL, 'main') || {}; return { enabled: x.enabled === true, leaderboard: x.leaderboard === true }; };

  /** Every point a person earned, with when: [{ kind, points, at, ref }] newest first, and the counts badges use. */
  function ledger(userId) {
    const events = [];
    const add = (kind, at, ref) => events.push({ kind, points: POINTS[kind], at, ref });
    // Quizzes: the first pass of each quiz, and a perfect score once per quiz.
    const tries = store.list('quizAttempts', (t) => t.userId === userId && t.submittedAt).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
    const passed = new Set(), perfect = new Set();
    for (const t of tries) {
      if (t.passed && !passed.has(t.quizId)) { passed.add(t.quizId); add('quizPassed', t.submittedAt, t.quizId); }
      if (t.pct === 100 && t.total > 0 && !perfect.has(t.quizId)) { perfect.add(t.quizId); add('perfectScore', t.submittedAt, t.quizId); }
    }
    // Policies: each version signed, on time or late.
    let onTime = 0;
    for (const s of c.signoffs.signaturesOf(userId)) {
      if (s.onTime) onTime++;
      add(s.onTime ? 'signedOnTime' : 'signedLate', s.at, s.pageId);
    }
    // Onboarding: each checklist finished, and on time.
    let onboarded = 0;
    for (const a of c.onboarding.assignmentsOf(userId)) {
      const p = c.onboarding.progress(a, { id: userId });
      if (!p.complete) continue;
      onboarded++;
      add('onboardingDone', p.completedAt, a.planId);
      if (p.onTime) add('onboardingOnTime', p.completedAt, a.planId);
    }
    // Caught up: every policy that needs a signature is signed (and there is at least one).
    const req = signers().some((u) => u.id === userId) ? c.signoffs.required() : [];
    const caughtUp = req.length > 0 && req.every((p) => c.signoffs.currentSig(p, userId)) ? 1 : 0;
    events.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return { events, counts: { quizzesPassed: passed.size, perfectScores: perfect.size, signedOnTime: onTime, onboardingsDone: onboarded, caughtUp } };
  }
  /** Points and badges for one person. */
  function summary(userId) {
    const { events, counts } = ledger(userId);
    const since = addDays(today(), -LEADERBOARD_DAYS);
    const total = events.reduce((t, e) => t + e.points, 0);
    const recent = events.filter((e) => String(e.at).slice(0, 10) >= since).reduce((t, e) => t + e.points, 0);
    const badges = BADGES.map((b) => ({ key: b.key, need: b.need, have: Math.min(b.need, counts[b.of] || 0), earned: (counts[b.of] || 0) >= b.need }));
    return { total, recent, badges, counts, events: events.slice(0, 30) };
  }

  const methods = {
    'points.settings.get': (actor) => {
      needAuth(actor);
      return { ...config(), rules: POINTS, canEnable: atLeast(actor, 'admin'), canLeaderboard: atLeast(actor, 'manager') };
    },
    // Admins turn points & badges on or off for the restaurant; managers and up turn the leaderboard on or off.
    'points.settings.save': (actor, { enabled, leaderboard } = {}) => {
      needAuth(actor);
      const patch = {};
      if (enabled !== undefined) { if (!atLeast(actor, 'admin')) fail(403, 'Admins only'); patch.enabled = !!enabled; }
      if (leaderboard !== undefined) { if (!atLeast(actor, 'manager')) fail(403, 'Managers only'); patch.leaderboard = !!leaderboard; }
      const doc = { ...patch, updatedAt: iso(), updatedBy: actor.id };
      if (store.get(CONFIG_COL, 'main')) store.update(CONFIG_COL, 'main', doc); else store.insert(CONFIG_COL, { id: 'main', enabled: false, leaderboard: false, ...doc });
      return methods['points.settings.get'](actor);
    },
    // Mine (or, for managers, anyone's: their profile). Nothing while the restaurant has points off.
    'points.person.get': (actor, { userId } = {}) => {
      needAuth(actor);
      const id = userId || actor.id;
      if (id !== actor.id && !atLeast(actor, 'manager')) fail(403, 'Managers only');
      if (!store.get('users', id)) fail(404, 'Person not found');
      const cfg = config();
      if (!cfg.enabled) return { enabled: false };
      return { enabled: true, userId: id, ...summary(id) };
    },
    // The last 90 days' top 25. Off: only managers see it (a preview), with visible: false.
    'points.leaderboard.get': (actor) => {
      needAuth(actor);
      const cfg = config();
      const mgr = atLeast(actor, 'manager');
      if (!cfg.enabled || (!cfg.leaderboard && !mgr)) return { enabled: cfg.enabled, leaderboard: cfg.leaderboard, visible: false, rows: [] };
      const rows = signers().map((u) => { const s = summary(u.id); return { userId: u.id, name: u.name, points: s.recent, total: s.total, badges: s.badges.filter((b) => b.earned).length }; })
        .filter((r) => r.points > 0).sort((a, b) => b.points - a.points || b.badges - a.badges || a.name.localeCompare(b.name));
      rows.forEach((r, i) => { r.rank = i && rows[i - 1].points === r.points ? rows[i - 1].rank : i + 1; });
      return { enabled: true, leaderboard: cfg.leaderboard, visible: cfg.leaderboard, preview: !cfg.leaderboard, days: LEADERBOARD_DAYS, rows: rows.slice(0, TOP), me: rows.find((r) => r.userId === actor.id) || null };
    },
  };
  return { methods, summary, config };
}
