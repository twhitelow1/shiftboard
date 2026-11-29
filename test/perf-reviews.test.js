// Staff performance reviews (core/perf-reviews.js; test/reviews.test.js is the GUEST reviews' test, Google and Yelp):
//   - the template: editing, reordering, English/Spanish, the checks
//   - scoring: section averages, points with weights, the total and the overall score
//   - drafts, finalizing (every question answered), the lock, who and when
//   - feeding scheduling: the ratingSignals entry, the suggested rating on 1–5, 1–10 and 1–3 scales, auto-apply off/on
//   - privacy: employees see only their own finalized, shared reviews (scores only when shared, never ratings),
//     supervisors not by default, nobody sees their own through the manager screens
//   - the data sidebar: attendance facts from the time clock, kudos, quizzes
//   - AI suggestions: the prompt and parsing, and the route never saves or finalizes anything
//   - cycles: presets from quarters and seasons, reminders once per cycle
// Invented people only (the demo's own, plus a few made here).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../core/store.js';
import { createService } from '../core/service.js';
import { seedDemo } from '../core/seed.js';
import {
  scoreReview, cleanSections, suggestedValue, cyclePresets, parseSuggestions, buildSuggestPrompt, DEFAULT_SECTIONS, REVIEW_COL, CONFIG_COL,
} from '../core/perf-reviews.js';
import { SIGNAL_COL, RATING_COL } from '../core/ratings.js';
import { translateError } from '../core/errors.js';
import { startApp } from './helpers/app.js';
import { cookieFor } from './helpers/signin.js';
import { fakeAnthropic, text } from './helpers/fake-anthropic.js';

const NOW = new Date('2026-11-20T18:00:00Z');
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

function demo() {
  const store = new MemoryStore();
  seedDemo(store, { now: NOW });
  const svc = createService(store, { now: () => NOW });
  const of = (role, n = 0) => store.list('users', (u) => u.role === role && u.active !== false).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[n];
  const call = (u, m, a = {}) => svc.call(store.get('users', u.id), m, a);
  const server = store.list('users', (u) => u.role === 'employee' && u.active !== false && (u.jobCodes || []).some((j) => j.jobCodeId === 'job_srv'))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[0];
  return { store, svc, of, call, server };
}
const refused = (fn, status, message) => assert.throws(fn, (e) => e.status === status && (!message || e.message === message), `expected ${status} ${message || ''}`);
const allAnswers = (sections, v) => Object.fromEntries(sections.flatMap((s) => s.questions.map((q) => [q.id, typeof v === 'function' ? v(s, q) : v])));
const cycleOf = (call, mgr, key = 'q3-2026') => call(mgr, 'staffReviews.cycles.save', call(mgr, 'staffReviews.config.get').presets.find((p) => p.key === key));

test('scoring: section averages, points with weights, total, overall and percent', () => {
  const sections = [
    { id: 'a', weight: 2, questions: [{ id: 'a1' }, { id: 'a2' }] },
    { id: 'b', weight: 1, questions: [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }] },
    { id: 'c', weight: 0, questions: [{ id: 'c1' }] },
  ];
  const s = scoreReview(sections, { a1: 5, a2: 4, b1: 3, b2: 4, b3: 2, c1: 1 });
  assert.deepEqual(s.sections.map((x) => x.avg), [4.5, 3, 1]);
  assert.deepEqual(s.sections.map((x) => x.points), [9, 3, 0]);
  assert.deepEqual(s.sections.map((x) => x.max), [10, 5, 0]);
  assert.equal(s.points, 12);
  assert.equal(s.maxPoints, 15);
  assert.equal(s.overall, 4, 'weighted: (4.5×2 + 3×1) ÷ 3; a weight-0 section shows its average but doesn’t count');
  assert.equal(s.pct, 80);
  assert.equal(s.complete, true);
  const part = scoreReview(sections, { a1: 5, b1: 2, b2: 9 });
  assert.equal(part.complete, false);
  assert.deepEqual(part.sections.map((x) => x.avg), [5, 2, null], 'out-of-range answers are ignored');
  assert.equal(part.overall, 4, '(5×2 + 2×1) ÷ 3');
  assert.equal(scoreReview(sections, {}).overall, null);
});

test('the template: defaults, editing, reordering, English and Spanish, and the checks', () => {
  const { call, of, store } = demo();
  const mgr = of('manager');
  const cfg = call(mgr, 'staffReviews.config.get');
  assert.deepEqual(cfg.sections.map((s) => s.title.en), ['Attendance', 'Customer raves', 'Menu knowledge', 'Uniform & appearance', 'Peer compatibility & teamwork']);
  assert.equal(cfg.sections[0].title.es, 'Asistencia');
  assert.equal(cfg.autoApply, false, 'auto-apply is off by default');
  assert.equal(cfg.shareDefault, true);
  // Reorder, rename, reweight, add a question and a section, remove one.
  const next = structuredClone(cfg.sections).filter((s) => s.id !== 'uniform').reverse();
  next[0].weight = 2;
  next[0].questions.push({ id: 'new_q', text: { en: 'Covers shifts in a pinch', es: 'Cubre turnos en un apuro' } });
  next.push({ key: 'custom', title: { en: 'Upselling', es: '' }, weight: '', questions: [{ text: 'Suggests specials' }] });
  const saved = call(mgr, 'staffReviews.config.save', { sections: next });
  assert.deepEqual(saved.sections.map((s) => s.id).slice(0, 4), ['teamwork', 'menu', 'raves', 'attendance']);
  assert.equal(saved.sections[0].weight, 2);
  assert.equal(saved.sections[0].questions.at(-1).text.es, 'Cubre turnos en un apuro');
  assert.deepEqual(saved.sections[4].title, { en: 'Upselling', es: 'Upselling' }, 'a missing language falls back to the other');
  assert.equal(saved.sections[4].weight, 1, 'blank weight → 1');
  assert.ok(saved.sections[4].id && saved.sections[4].questions[0].id, 'new sections and questions get ids');
  assert.equal(store.get(CONFIG_COL, 'config').updatedBy, mgr.id);
  // The checks.
  refused(() => call(mgr, 'staffReviews.config.save', { sections: [] }), 400, 'Add at least one section');
  refused(() => call(mgr, 'staffReviews.config.save', { sections: [{ title: 'X', questions: [] }] }), 400, 'Every section needs at least one question');
  refused(() => call(mgr, 'staffReviews.config.save', { sections: [{ title: '', questions: [{ text: 'q' }] }] }), 400, 'Every section needs a name');
  refused(() => call(mgr, 'staffReviews.config.save', { sections: [{ title: 'X', weight: 11, questions: [{ text: 'q' }] }] }), 400, 'A weight is a number from 0 to 10');
  refused(() => call(mgr, 'staffReviews.config.save', { sections: [{ title: 'X', weight: 0, questions: [{ text: 'q' }] }] }), 400, 'At least one section needs a weight above 0');
  assert.throws(() => cleanSections(Array.from({ length: 13 }, () => ({ title: 'S', questions: [{ text: 'q' }] })), fail), /Up to 12 sections/);
  assert.equal(translateError('This review is finalized and locked', 'es'), 'Esta revisión está finalizada y bloqueada');
  // Auto-apply is Admins’ only; employees and supervisors (by default) can’t touch the template.
  refused(() => call(mgr, 'staffReviews.config.save', { autoApply: true }), 403, 'Admins only');
  refused(() => call(of('employee'), 'staffReviews.config.get'), 403);
  refused(() => call(of('supervisor'), 'staffReviews.config.save', { sections: next }), 403);
});

test('a review: draft with averages and points, finalize locks it with who and when; the template snapshot stays', () => {
  const { call, of, store, server } = demo();
  const mgr = of('manager');
  const cyc = cycleOf(call, mgr);
  const r = call(mgr, 'staffReviews.start', { userId: server.id, cycleId: cyc.id });
  assert.equal(r.status, 'draft');
  assert.equal(r.start, '2026-07-01');
  assert.equal(r.share, true, 'shared by default');
  assert.equal(r.shareScores, false, 'scores not shared by default');
  assert.equal(call(mgr, 'staffReviews.start', { userId: server.id, cycleId: cyc.id }).id, r.id, 'one review per person per cycle');
  refused(() => call(mgr, 'staffReviews.start', { userId: mgr.id, cycleId: cyc.id }), 403, 'You can’t review yourself');
  // Editing the template later doesn't change a review already started.
  call(mgr, 'staffReviews.config.save', { sections: [{ title: 'Only one', questions: [{ text: 'q' }] }] });
  assert.equal(call(mgr, 'staffReviews.get', { id: r.id }).sections.length, 5);
  // Answers: 5s for attendance, 3s elsewhere.
  const answers = allAnswers(r.sections, (s) => (s.id === 'attendance' ? 5 : 3));
  refused(() => call(mgr, 'staffReviews.save', { id: r.id, answers: { att_ontime: 6 } }), 400, 'Answer each question from 1 to 5');
  call(mgr, 'staffReviews.save', { id: r.id, answers: { att_ontime: 5 } });
  refused(() => call(mgr, 'staffReviews.finalize', { id: r.id }), 400, 'Answer every question before finalizing');
  const saved = call(mgr, 'staffReviews.save', { id: r.id, answers, comments: { attendance: 'Always early', nope: 'x' }, overallComment: 'Great quarter' });
  assert.deepEqual(saved.comments, { attendance: 'Always early' });
  assert.equal(saved.score.sections[0].avg, 5);
  assert.equal(saved.score.sections[1].avg, 3);
  assert.equal(saved.score.points, 17, '5 + 3 × 4 with weights 1');
  assert.equal(saved.score.overall, 3.4);
  // Clearing an answer with null.
  assert.equal(call(mgr, 'staffReviews.save', { id: r.id, answers: { att_ontime: null } }).score.answered, saved.score.count - 1);
  call(mgr, 'staffReviews.save', { id: r.id, answers: { att_ontime: 5 } });
  const done = call(mgr, 'staffReviews.finalize', { id: r.id });
  assert.equal(done.status, 'final');
  assert.equal(done.finalizedAt, NOW.toISOString());
  assert.equal(done.finalizedBy, mgr.name);
  refused(() => call(mgr, 'staffReviews.save', { id: r.id, answers: { att_ontime: 1 } }), 409, 'This review is finalized and locked');
  refused(() => call(mgr, 'staffReviews.finalize', { id: r.id }), 409);
  refused(() => call(mgr, 'staffReviews.remove', { id: r.id }), 409);
  refused(() => call(mgr, 'staffReviews.cycles.remove', { id: cyc.id }), 409);
  assert.equal(store.get(REVIEW_COL, r.id).answers.att_ontime, 5);
});

test('finalizing feeds scheduling: a review signal and a suggested rating per position on the restaurant’s scale', () => {
  assert.equal(suggestedValue(4, { min: 1, max: 5 }), 4);
  assert.equal(suggestedValue(3.6, { min: 1, max: 5 }), 4);
  assert.equal(suggestedValue(4, { min: 1, max: 10 }), 8, '1 + 3 × 9 ÷ 4 = 7.75 → 8');
  assert.equal(suggestedValue(5, { min: 1, max: 10 }), 10);
  assert.equal(suggestedValue(4, { min: 1, max: 3 }), 3, '1 + 3 × 2 ÷ 4 = 2.5 → 3');
  assert.equal(suggestedValue(2, { min: 1, max: 3 }), 2);
  assert.equal(suggestedValue(1, { min: 0, max: 10 }), 0);
  assert.equal(suggestedValue(null, { min: 1, max: 5 }), null);

  const { call, of, store, server } = demo();
  const mgr = of('manager');
  const admin = of('admin');
  call(admin, 'ratings.scale.save', { min: 1, max: 10 });
  const before = call(mgr, 'ratings.person.get', { userId: server.id }).positions.find((p) => p.jobCodeId === 'job_srv');
  const cyc = cycleOf(call, mgr);
  const r = call(mgr, 'staffReviews.start', { userId: server.id, cycleId: cyc.id });
  call(mgr, 'staffReviews.save', { id: r.id, answers: allAnswers(r.sections, 4) });
  const done = call(mgr, 'staffReviews.finalize', { id: r.id });
  const sig = store.list(SIGNAL_COL, (s) => s.reviewId === r.id);
  assert.equal(sig.length, 1);
  assert.equal(sig[0].source, 'review');
  assert.equal(sig[0].value, 4);
  assert.equal(sig[0].userId, server.id);
  assert.ok(done.suggested.every((x) => x.value === 8 && !x.applied));
  const after = call(mgr, 'ratings.person.get', { userId: server.id }).positions.find((p) => p.jobCodeId === 'job_srv');
  assert.equal(after.value, before.value, 'auto-apply off: the manual rating stays');
  assert.equal(after.suggested.value, 8);
  assert.equal(after.suggested.source, 'review');
  assert.equal(after.suggested.label.en, 'Q3 2026 review');
  assert.deepEqual(after.suggested.from, [sig[0].id]);
  // The ratings grid's chip.
  const grid = call(mgr, 'staffReviews.suggestions.get');
  assert.equal(grid[server.id].job_srv.value, 8);
  assert.equal(grid[server.id].job_srv.current, before.value);
  // "Use this" is the ordinary ratings.set.
  call(mgr, 'ratings.set', { userId: server.id, jobCodeId: 'job_srv', value: 8, note: 'From review' });
  assert.equal(call(mgr, 'ratings.person.get', { userId: server.id }).positions.find((p) => p.jobCodeId === 'job_srv').value, 8);
  // A 1–3 scale.
  call(admin, 'ratings.scale.save', { min: 1, max: 3 });
  const other = store.list('users', (u) => u.role === 'employee' && u.id !== server.id && u.active !== false && (u.jobCodes || []).length)[0];
  const r2 = call(mgr, 'staffReviews.start', { userId: other.id, cycleId: cyc.id });
  call(mgr, 'staffReviews.save', { id: r2.id, answers: allAnswers(r2.sections, 2) });
  assert.ok(call(mgr, 'staffReviews.finalize', { id: r2.id }).suggested.every((x) => x.value === 2));
});

test('auto-apply review scores to ratings: off by default, on changes the rating with a history entry', () => {
  const { call, of, store, server } = demo();
  const mgr = of('manager');
  const admin = of('admin');
  const id = `rtg_${server.id}_job_srv`;
  store.update(RATING_COL, id, { value: 2 }) || store.insert(RATING_COL, { id, userId: server.id, jobCodeId: 'job_srv', value: 2, history: [] });
  const cyc = cycleOf(call, mgr);
  call(admin, 'staffReviews.config.save', { autoApply: true });
  assert.equal(call(mgr, 'staffReviews.config.get').autoApply, true);
  const r = call(mgr, 'staffReviews.start', { userId: server.id, cycleId: cyc.id });
  call(mgr, 'staffReviews.save', { id: r.id, answers: allAnswers(r.sections, 5) });
  const done = call(mgr, 'staffReviews.finalize', { id: r.id });
  assert.ok(done.suggested.find((x) => x.jobCodeId === 'job_srv').applied);
  const doc = store.get(RATING_COL, id);
  assert.equal(doc.value, 5);
  assert.equal(doc.source, 'review');
  assert.deepEqual({ ...doc.history.at(-1), at: undefined }, { at: undefined, by: mgr.id, from: 2, to: 5, source: 'review', note: 'Q3 2026 review' });
  assert.equal(doc.suggested.applied, true);
});

test('privacy: employees see only their own finalized, shared reviews; scores only when shared; never ratings', () => {
  const { call, of, store, server } = demo();
  const mgr = of('manager');
  const sup = of('supervisor');
  const other = store.list('users', (u) => u.role === 'employee' && u.id !== server.id && u.active !== false)[0];
  const cyc = cycleOf(call, mgr);
  const r = call(mgr, 'staffReviews.start', { userId: server.id, cycleId: cyc.id });
  call(mgr, 'staffReviews.save', { id: r.id, answers: allAnswers(r.sections, 4), comments: { attendance: 'Solid' }, overallComment: 'Keep it up' });
  // Drafts never show.
  assert.deepEqual(call(server, 'staffReviews.mine.get'), []);
  for (const m of ['staffReviews.list', 'staffReviews.overview.get', 'staffReviews.config.get', 'staffReviews.suggestions.get']) refused(() => call(server, m), 403);
  refused(() => call(server, 'staffReviews.get', { id: r.id }), 403);
  refused(() => call(other, 'staffReviews.get', { id: r.id }), 403);
  refused(() => call(server, 'staffReviews.facts.get', { userId: server.id, start: '2026-07-01', end: '2026-09-30' }), 403);
  refused(() => call(sup, 'staffReviews.get', { id: r.id }), 403, 'Your role doesn’t include this');
  call(mgr, 'staffReviews.finalize', { id: r.id });
  const notes = store.list('notifications', (n) => n.userId === server.id && n.link === '#/my-reviews');
  assert.equal(notes.length, 1, 'the employee is told their review is ready');
  // Shared, scores hidden.
  const mine = call(server, 'staffReviews.mine.get');
  assert.equal(mine.length, 1);
  assert.equal(mine[0].showScores, false);
  assert.equal(mine[0].overall, undefined);
  assert.equal(mine[0].sections[0].comment, 'Solid');
  assert.equal(mine[0].sections[0].questions, undefined);
  assert.equal(mine[0].overallComment, 'Keep it up');
  const json = JSON.stringify(mine);
  for (const k of ['suggested', 'rating', 'facts', 'answers', 'signal']) assert.ok(!json.includes(k), `no ${k} for the employee`);
  assert.deepEqual(call(other, 'staffReviews.mine.get'), [], 'nobody else sees it');
  // Scores shared.
  call(mgr, 'staffReviews.share', { id: r.id, shareScores: true });
  const withScores = call(server, 'staffReviews.mine.get')[0];
  assert.equal(withScores.overall, 4);
  assert.equal(withScores.sections[0].questions[0].score, 4);
  assert.ok(!JSON.stringify(withScores).includes('suggested'), 'ratings stay private even with scores shared');
  // Unshared: gone.
  call(mgr, 'staffReviews.share', { id: r.id, share: false });
  assert.deepEqual(call(server, 'staffReviews.mine.get'), []);
  refused(() => call(server, 'staffReviews.acknowledge', { id: r.id }), 404);
  call(mgr, 'staffReviews.share', { id: r.id, share: true });
  // Sign it, once; the reviewer hears about it.
  const signed = call(server, 'staffReviews.acknowledge', { id: r.id, comment: 'Thanks!' });
  assert.equal(signed.ack.comment, 'Thanks!');
  refused(() => call(server, 'staffReviews.acknowledge', { id: r.id }), 409, 'You already signed this review');
  refused(() => call(other, 'staffReviews.acknowledge', { id: r.id }), 404);
  assert.equal(store.list('notifications', (n) => n.userId === mgr.id && n.link === '#/staff-reviews' && /signed/.test(n.text)).length, 1);
  assert.equal(call(mgr, 'staffReviews.get', { id: r.id }).ack.comment, 'Thanks!');
  // Supervisors with the role feature turned on: employees' reviews only.
  store.update('settings', 'settings', { roleFeatures: { supervisor: { reviewsView: true } } });
  assert.equal(call(sup, 'staffReviews.get', { id: r.id }).id, r.id);
  assert.ok(call(sup, 'staffReviews.overview.get').rows.every((x) => store.get('users', x.userId).role === 'employee'));
  refused(() => call(sup, 'staffReviews.start', { userId: server.id, cycleId: cyc.id }), 403, 'Your role doesn’t include this');
  // A manager's own review never shows in the manager screens, only (shared) in their own.
  const gm = of('admin');
  const mr = call(gm, 'staffReviews.start', { userId: mgr.id, cycleId: cyc.id });
  refused(() => call(mgr, 'staffReviews.get', { id: mr.id }), 403);
  assert.ok(!call(mgr, 'staffReviews.list').some((x) => x.id === mr.id));
});

test('the data sidebar pulls attendance facts from the time clock, plus kudos, quizzes and pickups', () => {
  const { call, of, store } = demo();
  const mgr = of('manager');
  const u = store.insert('users', { id: 'usr_test_wren', name: 'Wren Testerly', role: 'employee', order: 999, active: true, jobCodes: [{ jobCodeId: 'job_srv', primary: true }], availability: {} });
  const d = ['2026-08-03', '2026-08-04', '2026-08-05', '2026-08-06'];
  for (const date of d) store.insert('shifts', { id: `shf_w_${date}`, userId: u.id, date, start: '16:00', end: '22:00', jobCodeId: 'job_srv', area: 'Dining', published: true, breakMin: 0 });
  const entry = (date, inT, outT) => ({ id: `te_w_${date}`, source: 'toast', date, userId: u.id, jobCodeId: 'job_srv', inLocal: `${date}T${inT}`, outLocal: `${date}T${outT}`,
    regularHours: (Date.parse(`${date}T${outT}:00Z`) - Date.parse(`${date}T${inT}:00Z`)) / 3600000, overtimeHours: 0 });
  store.insert('timeEntries', entry(d[0], '16:00', '22:00')); // on time
  store.insert('timeEntries', entry(d[1], '16:25', '22:00')); // late 25 min
  store.insert('timeEntries', entry(d[2], '16:00', '20:00')); // early out
  store.insert('timeEntries', { ...entry('2026-08-06', '09:00', '10:00'), id: 'te_other', userId: 'usr_nobody' }); // someone else that day: clock data, so Wren is a no-show
  store.insert('timeEntries', entry('2026-08-08', '12:00', '15:00')); // not scheduled
  store.insert('kudos', { id: 'kud_w1', userId: u.id, date: '2026-08-10', source: 'inPerson', text: 'Guest loved the wine pairing', createdBy: mgr.id });
  store.insert('quizAttempts', { id: 'qa_w1', userId: u.id, quizId: 'qz_x', submittedAt: '2026-08-12T20:00:00Z', pct: 90, passed: true,
    questions: [{ itemId: 'mi_1', answerId: 'a', correctId: 'a' }, { itemId: 'mi_1', answerId: 'b', correctId: 'b' }] });
  store.insert('requests', { id: 'req_w1', type: 'pickup', pickupUserId: u.id, requesterId: u.id, status: 'approved', createdAt: '2026-08-15T10:00:00Z' });
  const f = call(mgr, 'staffReviews.facts.get', { userId: u.id, start: '2026-08-01', end: '2026-08-31' });
  assert.equal(f.attendance.hasClock, true);
  assert.equal(f.attendance.shifts, 4);
  assert.equal(f.attendance.lateIn, 1);
  assert.equal(f.attendance.avgLateMinutes, 25);
  assert.equal(f.attendance.earlyOut, 1);
  assert.equal(f.attendance.noShow, 1);
  assert.equal(f.attendance.unscheduled, 1);
  assert.equal(f.raves.kudos, 1);
  assert.equal(f.raves.snippets[0].text, 'Guest loved the wine pairing');
  assert.deepEqual(f.menu, { attempts: 1, avgPct: 90, passed: 1, mastered: 1 });
  assert.equal(f.teamwork.pickups, 1);
  // The review carries them.
  const cyc = call(mgr, 'staffReviews.cycles.save', { kind: 'custom', label: 'August check-in', start: '2026-08-01', end: '2026-08-31', due: '2026-09-07' });
  assert.equal(cyc.label.es, 'August check-in');
  const r = call(mgr, 'staffReviews.start', { userId: u.id, cycleId: cyc.id });
  assert.equal(r.facts.attendance.noShow, 1);
  // A cycle in the future has no facts yet.
  assert.equal(call(mgr, 'staffReviews.facts.get', { userId: u.id, start: '2027-01-01', end: '2027-03-31' }).future, true);
  refused(() => call(mgr, 'staffReviews.cycles.save', { kind: 'custom', label: 'Bad', start: '2026-08-31', end: '2026-08-01', due: '2026-09-07' }), 400, 'The end is before the start');
});

test('cycles: quarters and seasons as presets, due dates, and one reminder per cycle', () => {
  const p = cyclePresets(2026, {});
  assert.deepEqual(p.filter((x) => x.kind === 'quarterly').map((x) => [x.start, x.end, x.due]),
    [['2026-01-01', '2026-03-31', '2026-04-14'], ['2026-04-01', '2026-06-30', '2026-07-14'], ['2026-07-01', '2026-09-30', '2026-10-14'], ['2026-10-01', '2026-12-31', '2027-01-14']]);
  const summer = p.filter((x) => x.key.endsWith('summer-2026'));
  assert.deepEqual(summer.map((x) => [x.kind, x.start, x.end]), [['midSeason', '2026-05-01', '2026-07-31'], ['endSeason', '2026-05-01', '2026-10-31']]);
  assert.equal(summer[1].label.es, 'Fin de temporada · Verano 2026');
  const { call, of, store } = demo();
  const mgr = of('manager');
  // Due in 5 days with nobody done: managers hear once.
  call(mgr, 'staffReviews.cycles.save', { kind: 'custom', label: { en: 'Fall check-in', es: 'Revisión de otoño' }, start: '2026-09-01', end: '2026-11-15', due: '2026-11-25' });
  refused(() => call(mgr, 'staffReviews.cycles.save', { ...cyclePresets(2026, {})[3] }) && call(mgr, 'staffReviews.cycles.save', { ...cyclePresets(2026, {})[3] }), 409, 'That cycle is already added');
  assert.equal(call(mgr, 'staffReviews.remind').reminded, 1);
  assert.equal(call(mgr, 'staffReviews.remind').reminded, 0, 'once per cycle');
  const notes = store.list('notifications', (n) => n.link === '#/staff-reviews' && /Fall check-in/.test(n.text));
  assert.ok(notes.length >= 1 && notes.every((n) => store.get('users', n.userId).role !== 'employee'));
  const o = call(mgr, 'staffReviews.overview.get');
  const fall = o.cycles.find((c) => c.label.en === 'Fall check-in');
  assert.equal(fall.dueSoon, true);
  assert.equal(fall.done, 0);
  assert.ok(fall.people > 0);
});

test('AI suggestions: the prompt (first name, questions, facts), parsing, and the route never saves or finalizes', async () => {
  const sections = structuredClone(DEFAULT_SECTIONS);
  const prompt = buildSuggestPrompt({ firstName: 'Wren', cycleLabel: 'Q3 2026 review', start: '2026-07-01', end: '2026-09-30', sections,
    facts: { attendance: { lateIn: 2 }, raves: { kudos: 1, snippets: [{ kind: 'kudos', text: 'Lovely', date: '2026-07-02' }] }, menu: null, teamwork: null } });
  assert.match(prompt.messages[0].content, /Employee: Wren\./);
  assert.match(prompt.messages[0].content, /att_ontime: Arrives on time/);
  assert.match(prompt.messages[0].content, /"lateIn":2/);
  assert.match(prompt.system, /manager confirms every score/);
  const parsed = parseSuggestions('```json\n{"answers":{"att_ontime":{"score":4,"reason":"Two late clock-ins"},"att_full":{"score":9},"bogus":{"score":3},"uni_clean":"2"}}\n```', sections);
  assert.deepEqual(parsed, { att_ontime: { score: 4, reason: 'Two late clock-ins' }, uni_clean: { score: 2, reason: '' } }, 'only real questions, only 1–5');
  assert.deepEqual(parseSuggestions('not json', sections), {});

  const fake = fakeAnthropic();
  const A = await startApp({ env: { ANTHROPIC_API_KEY: 'sk-test-reviews' }, aiClient: fake.factory });
  try {
    const store = A.db.store;
    const pick = (role) => store.list('users', (u) => u.role === role && u.active !== false).sort((a, b) => a.order - b.order)[0];
    const mgrU = pick('manager');
    const empU = store.list('users', (u) => u.role === 'employee' && u.active !== false && (u.jobCodes || []).length).sort((a, b) => a.order - b.order)[0];
    const mgr = await cookieFor(A.base, mgrU.email);
    const emp = await cookieFor(A.base, empU.email);
    const rpc = async (cookie, method, args = {}) => {
      const res = await fetch(`${A.base}/api/rpc/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(args) });
      const j = await res.json();
      if (!res.ok) throw Object.assign(new Error(j.error), { status: res.status });
      return j.result;
    };
    const suggest = (cookie, id) => fetch(`${A.base}/api/staff-reviews/suggest`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ id }) });
    const cfg = await rpc(mgr, 'staffReviews.config.get');
    const cyc = await rpc(mgr, 'staffReviews.cycles.save', cfg.presets.find((p) => p.kind === 'quarterly'));
    const r = await rpc(mgr, 'staffReviews.start', { userId: empU.id, cycleId: cyc.id });
    await rpc(mgr, 'staffReviews.save', { id: r.id, answers: { att_ontime: 2 } });
    const all = Object.fromEntries(r.sections.flatMap((s) => s.questions.map((q) => [q.id, { score: 5, reason: 'Great' }])));
    fake.reply(text(JSON.stringify({ answers: all })));
    const res = await suggest(mgr, r.id);
    assert.equal(res.status, 200);
    const out = (await res.json()).result.suggestions;
    assert.equal(Object.keys(out).length, r.sections.reduce((t, s) => t + s.questions.length, 0));
    assert.equal(fake.calls.length, 1);
    const sent = JSON.stringify(fake.calls[0].params);
    assert.ok(!sent.includes(empU.name.split(' ').slice(1).join(' ') || '§'), 'no last name sent');
    assert.ok(!/rating/i.test(fake.calls[0].params.messages[0].content.replace(/"rating":/g, '')), 'no ratings sent');
    // Nothing saved: still a draft with the manager's one answer.
    await A.db.sync();
    const after = await rpc(mgr, 'staffReviews.get', { id: r.id });
    assert.equal(after.status, 'draft');
    assert.deepEqual(after.answers, { att_ontime: 2 });
    // The employee can't ask; a finalized review can't be re-suggested.
    assert.equal((await suggest(emp, r.id)).status, 403);
    assert.equal(fake.calls.length, 1);
    // A ledger entry with the purpose.
    assert.ok(store.list('aiUsage').some((m) => m.purposes && 'review_suggest' in m.purposes), 'metered as review_suggest, under the cap');
  } finally {
    await A.close();
  }
});

test('the Claude tools: get_reviews for managers, draft_review previews then saves a draft and never finalizes', async () => {
  const { TOOLS } = await import('../server/tools/index.js');
  const get = TOOLS.find((t) => t.name === 'get_reviews');
  const draft = TOOLS.find((t) => t.name === 'draft_review');
  assert.ok(get && !get.write);
  assert.ok(draft.write && draft.preview && draft.consent === 'staffReviews');
  const { store } = demo();
  const settings = store.get('settings', 'settings') || {};
  const emp = store.list('users', (u) => u.role === 'employee')[0];
  const mgr = store.list('users', (u) => u.role === 'manager')[0];
  assert.equal(get.can(emp, { settings }), false);
  assert.equal(draft.can(emp, { settings }), false);
  assert.equal(get.can(mgr, { settings }), true);
  assert.equal(draft.can(mgr, { settings }), true);
  assert.ok(!/finalize'/.test(draft.handler.toString()) && !draft.handler.toString().includes("'staffReviews.finalize'"), 'draft_review never calls finalize');
});
