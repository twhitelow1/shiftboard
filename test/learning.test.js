// Learning (core/learning.js): AI quiz drafts, the AI policy builder, policy sign-offs, onboarding checklists, points &
// badges. Invented people and content only. The AI's answers are handed in as server/learning-ai/ does (learningInput).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../core/store.js';
import { createService } from '../core/service.js';
import { factsFor } from '../core/perf-reviews.js';
import { redact, signatureMatches } from '../core/learning.js';
import { translateError } from '../core/errors.js';
import { ROLE_OFF } from '../core/role-features.js';

const DAY = '2026-10-05';

/** A small restaurant: one of each role, two employees, three menu items, a manual page. */
function setup() {
  const store = new MemoryStore();
  let clock = new Date(`${DAY}T12:00:00`);
  const user = (id, name, role, extra = {}) => store.insert('users', { id, name, role, email: `${id}@example.test`, active: true, jobCodes: [], availability: {}, createdAt: '2026-09-01T10:00:00.000Z', ...extra });
  store.insert('settings', { id: 'settings', restaurantName: 'Test Kitchen' });
  store.insert('jobCodes', { id: 'job_srv', name: 'Server', department: 'Restaurant' });
  store.insert('jobCodes', { id: 'job_bar', name: 'Bartender', department: 'Bar' });
  user('usr_owner', 'Owner Example', 'super_admin');
  user('usr_admin', 'Avery Example', 'admin');
  user('usr_mgr', 'Morgan Sample', 'manager');
  user('usr_sup', 'Riley Sample', 'supervisor');
  user('usr_emp', 'Jordan Placeholder', 'employee', { jobCodes: [{ jobCodeId: 'job_srv' }], phone: '555-010-0100', legalFirstName: 'Jordana', legalLastName: 'Placeholder' });
  user('usr_emp2', 'Casey Placeholder', 'employee', { jobCodes: [{ jobCodeId: 'job_bar' }] });
  const item = (id, name, category, extra = {}) => store.insert('menuItems', { id, name, category, description: '', keyIngredients: [], allergens: [], dietary: [], photos: [], order: 0, ...extra });
  item('mnu_1', 'Garden Toast', 'Starters', { description: 'Ask Jordan Placeholder (555-010-0100, usr_emp@example.test) about the bread.', keyIngredients: ['sourdough', 'radish'], allergens: ['wheat'] });
  item('mnu_2', 'Harbor Stew', 'Mains', { keyIngredients: ['mussels', 'fennel'], allergens: ['shellfish'] });
  item('mnu_3', 'Midnight Fizz', 'Cocktails', { keyIngredients: ['gin', 'lemon'], selling: { notes: 'Bright and dry.' } });
  store.insert('manualSections', { id: 'msec_1', title: 'Welcome', es: { title: 'Bienvenida' }, order: 0 });
  store.insert('manualPages', { id: 'mpg_1', sectionId: 'msec_1', title: 'Breaks', body: 'Take a 30 minute break on shifts over 6 hours. Tell Morgan Sample first.', es: { title: '', body: '' }, version: 1, ackVersion: 1, order: 0 });
  // A manager's own category question: it must never leak into an AI quiz.
  store.insert('quizQuestions', { id: 'qq_other', kind: 'mc', text: 'Unrelated?', choices: ['a', 'b'], correct: 0, itemId: null, category: 'Starters', audience: 'all', es: {} });
  const svc = (learningInput = null) => createService(store, { now: () => clock, learningInput });
  const call = (id, method, args = {}, input = null) => svc(input).call(store.get('users', id), method, args);
  const notes = (id) => store.list('notifications', (n) => n.userId === id);
  return { store, svc, call, notes, setClock: (d) => { clock = new Date(d); } };
}
const refused = (fn, status, message) => assert.throws(fn, (e) => e.status === status && (!message || e.message === message));

/** What the AI answers for a quiz: n questions about refs m1–m3. */
function aiQuiz(n = 10) {
  return {
    title_en: 'Menu basics', title_es: 'Lo básico del menú',
    questions: Array.from({ length: n }, (_, i) => ({
      ref: `m${(i % 3) + 1}`, q_en: `Question ${i + 1}?`, choices_en: ['Right', 'Wrong A', 'Wrong B', 'Wrong C'], correct: 0, explain_en: 'Because.',
      q_es: `¿Pregunta ${i + 1}?`, choices_es: ['Bien', 'Mal A', 'Mal B', 'Mal C'], explain_es: 'Porque.',
    })),
  };
}

test('redaction: staff names, legal names, emails and phone numbers never go to the AI', () => {
  const people = [{ name: 'Jordan Placeholder', legalFirstName: 'Jordana', legalLastName: 'Placeholder' }, { name: 'Morgan Sample' }];
  const out = redact('Call Jordan Placeholder or Jordana at (555) 010-0100 / x@y.test; Morgan covers. Effective 2026-10-01.', people);
  assert.equal(out, 'Call [name] or [name] at [phone] / [email]; [name] covers. Effective 2026-10-01.');
  assert.equal(redact('staff may not drink', [{ name: 'May Example' }]), 'staff may not drink', 'lower-case words are left alone');
  assert.ok(signatureMatches({ name: 'Jordan Placeholder' }, '  jordan   placeholder '));
  assert.ok(signatureMatches({ name: 'X', legalFirstName: 'José', legalLastName: 'Núñez' }, 'jose nunez'));
  assert.ok(!signatureMatches({ name: 'Jordan Placeholder' }, 'Jordan'));
});

test('roles: employees never author; supervisors and managers by default only what their role has; admins turn things on', () => {
  const { call } = setup();
  for (const m of ['quizDrafts.list', 'policies.list', 'onboarding.plans.list', 'signoffs.status.get']) refused(() => call('usr_emp', m), 403, ROLE_OFF);
  refused(() => call('usr_emp', 'quizDrafts.generate', { source: 'menu' }, { quiz: aiQuiz() }), 403, ROLE_OFF);
  refused(() => call('usr_sup', 'quizDrafts.list'), 403, ROLE_OFF);
  refused(() => call('usr_mgr', 'policies.list'), 403, ROLE_OFF);
  assert.ok(Array.isArray(call('usr_mgr', 'quizDrafts.list')));
  assert.ok(call('usr_admin', 'policies.list').topics.length >= 6);
  // Everyone signs, sees their checklist and their points.
  assert.deepEqual(call('usr_emp', 'signoffs.list').pages, []);
  assert.deepEqual(call('usr_emp', 'onboarding.my.get').checklists, []);
  assert.deepEqual(call('usr_emp', 'points.person.get'), { enabled: false });
  // An admin lets managers use the policy builder; employees can't be given it (never a switch for them).
  call('usr_admin', 'roleFeatures.save', { roleFeatures: { manager: { policyBuilder: true } } });
  assert.ok(call('usr_mgr', 'policies.list'));
  refused(() => call('usr_admin', 'roleFeatures.save', { roleFeatures: { employee: { quizAuthor: true } } }), 400);
  assert.equal(translateError('Type your full name as it shows on your profile', 'es'), 'Escribe tu nombre completo tal como aparece en tu perfil');
  assert.equal(translateError('Question 3 needs words, two answers and the right one marked', 'es'), 'La pregunta 3 necesita texto, dos respuestas y la correcta marcada');
});

test('AI quiz: the package holds content only; the draft is edited, published as a Training quiz, taken and counted', () => {
  const { store, svc, call, notes } = setup();
  const pkg = svc().learning.quizPackage(store.get('users', 'usr_mgr'), { source: 'menu', categories: ['Starters', 'Mains'] });
  const sent = JSON.stringify(pkg.pkg);
  for (const u of store.list('users')) {
    assert.ok(!sent.includes(u.name) && !sent.includes(u.email) && !sent.includes(u.id), `nothing about ${u.id}`);
  }
  assert.ok(!sent.includes('mnu_') && !sent.includes('555-010'), 'no ids, no phone numbers');
  assert.equal(pkg.pkg.content.length, 2);
  assert.deepEqual(pkg.maps.m1, { kind: 'menu', id: 'mnu_1' });
  // Without the server (the AI) there's no draft.
  refused(() => call('usr_mgr', 'quizDrafts.generate', { source: 'menu' }), 503);
  const draft = call('usr_mgr', 'quizDrafts.generate', { source: 'menu' }, { quiz: { ...aiQuiz(12), questions: [...aiQuiz(12).questions, { q_en: '', choices_en: [] }] } });
  assert.equal(draft.questions.length, 10, 'ten questions; unreadable ones dropped');
  assert.equal(draft.status, 'draft');
  assert.equal(draft.es.title, 'Lo básico del menú');
  assert.deepEqual(draft.questions[0].ref, { kind: 'menu', id: 'mnu_1' });
  assert.equal(draft.questions[0].es.choices[1], 'Mal A');
  // Edit: fix a question, mark another answer right; a bad question is refused with its number.
  const qs = draft.questions.map((q, i) => (i === 1 ? { ...q, text: 'Which allergen is in Harbor Stew?', choices: ['Milk', 'Shellfish', 'Soy', 'Eggs'], correct: 1 } : q));
  refused(() => call('usr_mgr', 'quizDrafts.save', { id: draft.id, questions: [{ text: 'x', choices: ['only one'], correct: 0 }] }), 400, 'Question 1 needs words, two answers and the right one marked');
  const saved = call('usr_mgr', 'quizDrafts.save', { id: draft.id, title: 'Starters & mains', questions: qs, passingScore: 70, jobCodeIds: ['job_srv'] });
  assert.equal(saved.questions[1].correct, 1);
  // Publish: a regular quiz, assigned to servers (they're told), exactly its ten questions.
  const pub = call('usr_mgr', 'quizDrafts.publish', { id: draft.id });
  assert.equal(pub.status, 'published');
  const quiz = store.get('quizzes', pub.quizId);
  assert.equal(quiz.source, 'ai');
  assert.equal(quiz.count, 10);
  assert.ok(notes('usr_emp').some((n) => n.text.startsWith('New quiz for you: Starters & mains')));
  assert.ok(!notes('usr_emp2').length, 'bartenders aren’t assigned');
  const listed = call('usr_emp', 'quiz.list').find((q) => q.id === pub.quizId);
  assert.ok(listed.assigned);
  const att = call('usr_emp', 'quiz.start', { quizId: pub.quizId });
  assert.equal(att.questions.length, 10);
  assert.ok(!att.questions.some((q) => q.prompt === 'Unrelated?'), 'a manager’s category question never leaks in');
  assert.ok(!('correctId' in att.questions[0]), 'answers stay on the server');
  const raw = store.get('quizAttempts', att.id);
  const answers = Object.fromEntries(raw.questions.map((q) => [q.key, q.correctId]));
  const done = call('usr_emp', 'quiz.submit', { attemptId: att.id, answers });
  assert.equal(done.pct, 100);
  assert.ok(done.passed);
  // Staff reviews' menu knowledge counts it; a quiz on a policy doesn't.
  const facts = () => factsFor(store, svc().settings(), 'usr_emp', '2026-10-01', '2026-10-31', { today: DAY }).menu;
  assert.equal(facts().attempts, 1);
  const pol = call('usr_mgr', 'quizDrafts.generate', { source: 'policy', pageId: 'mpg_1' }, { quiz: aiQuiz(3) });
  assert.deepEqual(pol.questions[0].ref, null, 'the AI’s refs are mapped from this package (p1), never trusted blindly');
  const polQuiz = call('usr_mgr', 'quizDrafts.publish', { id: pol.id, jobCodeIds: ['job_srv'] });
  const a2 = call('usr_emp', 'quiz.start', { quizId: polQuiz.quizId });
  call('usr_emp', 'quiz.submit', { attemptId: a2.id, answers: {} });
  assert.equal(facts().attempts, 1, 'policy quizzes aren’t menu knowledge');
  // Republishing after an edit updates the same quiz and its questions.
  call('usr_mgr', 'quizDrafts.save', { id: draft.id, questions: qs.slice(0, 8) });
  const again = call('usr_mgr', 'quizDrafts.publish', { id: draft.id });
  assert.equal(again.quizId, pub.quizId);
  assert.equal(store.get('quizzes', pub.quizId).count, 8);
  assert.equal(store.get('quizzes', pub.quizId).questionIds.length, 8);
});

test('policy builder: the AI asks, drafts EN/ES, the admin edits and versions, publishes into the manual, everyone signs', () => {
  const { store, svc, call, notes, setClock } = setup();
  const p = call('usr_admin', 'policies.start', { topic: 'uniform' });
  assert.equal(p.messages.length, 1);
  assert.equal(p.messages[0].role, 'ai');
  assert.match(p.messages[0].text, /uniform/i, 'the first questions need no AI call');
  refused(() => call('usr_admin', 'policies.chat', { id: p.id, message: 'Black shirts' }), 503);
  // The package: the conversation and the draft, with people taken out.
  const pkg = svc().learning.policyPackage(store.get('users', 'usr_admin'), { id: p.id, message: 'Servers wear black. Ask Casey Placeholder at casey@example.test.' });
  assert.match(pkg.pkg.message, /Ask \[name\] at \[email\]\./);
  assert.equal(pkg.pkg.topic, 'Uniform & appearance');
  const turn1 = call('usr_admin', 'policies.chat', { id: p.id, message: 'Servers wear black.' },
    { policy: { reply: 'Got it. Two questions.', questions: ['Who provides aprons?', 'Any rules on shoes?'], ready: false, title_en: '', title_es: '', policy_en: '', policy_es: '' } });
  assert.equal(turn1.messages.length, 3);
  assert.deepEqual(turn1.questions, ['Who provides aprons?', 'Any rules on shoes?']);
  assert.equal(turn1.version, 0, 'no draft yet');
  const turn2 = call('usr_admin', 'policies.chat', { id: p.id, message: 'We provide aprons. Black non-slip shoes.' },
    { policy: { reply: 'Here is a first version.', questions: [], ready: true, title_en: 'Uniform policy', title_es: 'Política de uniforme',
      policy_en: '## What to wear\n- Black shirt\n- Black non-slip shoes', policy_es: '## Qué usar\n- Camisa negra\n- Zapatos negros antideslizantes' } });
  assert.equal(turn2.version, 1);
  assert.equal(turn2.body.es, '## Qué usar\n- Camisa negra\n- Zapatos negros antideslizantes');
  const edited = call('usr_admin', 'policies.save', { id: p.id, body: { en: '## What to wear\n- Black shirt\n- Black non-slip shoes\n- Apron (we provide it)' } });
  assert.equal(edited.version, 2);
  assert.deepEqual(edited.versions.map((v) => v.via), ['ai', 'edit']);
  assert.equal(call('usr_admin', 'policies.save', { id: p.id, body: edited.body }).version, 2, 'nothing changed: no new version');
  const restored = call('usr_admin', 'policies.restore', { id: p.id, v: 1 });
  assert.equal(restored.version, 3);
  assert.equal(restored.body.en, turn2.body.en);
  call('usr_admin', 'policies.save', { id: p.id, body: edited.body, dueDays: 5 });
  // Publish: a page in "Policies" (the section already there or a new one), and everyone is asked to sign.
  const pub = call('usr_admin', 'policies.publish', { id: p.id });
  assert.equal(pub.status, 'published');
  const page = store.get('manualPages', pub.pageId);
  assert.equal(store.get('manualSections', page.sectionId).title, 'Policies');
  assert.equal(page.es.title, 'Política de uniforme');
  assert.ok(page.signoff.required);
  assert.ok(pub.told >= 5);
  assert.ok(notes('usr_emp').some((n) => n.text.startsWith('New policy to read and sign: “Uniform policy”') && n.link === `#/learning/sign/${page.id}`));
  // Signing: the typed name has to be theirs; the legal name works too. Also counts as "I've read this".
  const mine = call('usr_emp', 'signoffs.list');
  assert.equal(mine.toSign, 1);
  assert.equal(mine.pages[0].due, '2026-10-10');
  refused(() => call('usr_emp', 'signoffs.sign', { pageId: page.id, typedName: 'Casey Placeholder' }), 400, 'Type your full name as it shows on your profile');
  const signed = call('usr_emp', 'signoffs.sign', { pageId: page.id, typedName: 'jordana placeholder' });
  assert.equal(signed.status, 'signed');
  assert.ok(signed.onTime);
  assert.equal(call('usr_emp', 'manual.get', { id: page.id }).my.current, true);
  // Managers see who has and hasn't.
  const status = call('usr_mgr', 'signoffs.status.get');
  const col = status.pages.find((x) => x.pageId === page.id);
  assert.equal(col.signed, 1);
  assert.equal(status.rows.find((r) => r.userId === 'usr_emp2').pages[page.id].status, 'due');
  // Late: overdue after the due date; a reminder goes out once a day at most.
  setClock('2026-10-12T09:00:00');
  assert.equal(call('usr_emp2', 'signoffs.list').pages[0].status, 'overdue');
  const r1 = call('usr_mgr', 'signoffs.remind', { pageId: page.id });
  assert.ok(r1.reminded >= 1);
  assert.equal(call('usr_mgr', 'signoffs.remind', { pageId: page.id }).reminded, 0, 'not twice the same day');
  assert.ok(notes('usr_emp2').some((n) => n.text.startsWith('Reminder: please read and sign “Uniform policy”')));
  const late = call('usr_emp2', 'signoffs.sign', { pageId: page.id, typedName: 'Casey Placeholder' });
  assert.equal(late.onTime, false);
  // A new version: everyone signs again.
  call('usr_admin', 'policies.save', { id: p.id, body: { en: `${edited.body.en}\n- Hair tied back` } });
  const v2 = call('usr_admin', 'policies.publish', { id: p.id });
  assert.equal(store.get('manualPages', v2.pageId).ackVersion, 2);
  assert.equal(call('usr_emp', 'signoffs.list').pages[0].status, 'due');
  assert.ok(notes('usr_emp').some((n) => n.text.startsWith('“Uniform policy” was updated.')));
  assert.equal(call('usr_emp', 'signoffs.get', { pageId: page.id }).history.length, 1, 'the old signature is kept');
  // Spanish readers get the Spanish text.
  call('usr_emp', 'account.preferences', { language: 'es' });
  assert.match(call('usr_emp', 'signoffs.get', { pageId: page.id }).body, /Camisa negra/);
});

test('onboarding: a checklist of policies and quizzes, assigned by hand or by itself, progress and reminders', () => {
  const { store, call, notes } = setup();
  call('usr_mgr', 'signoffs.require', { pageId: 'mpg_1', dueDays: 3 });
  const d = call('usr_mgr', 'quizDrafts.generate', { source: 'menu' }, { quiz: aiQuiz(5) });
  const quizId = call('usr_mgr', 'quizDrafts.publish', { id: d.id }).quizId;
  refused(() => call('usr_mgr', 'onboarding.plans.save', { name: 'New servers', items: [] }), 400, 'Add at least one policy or quiz');
  const plan = call('usr_mgr', 'onboarding.plans.save', { name: 'New servers', es: { name: 'Meseros nuevos' }, items: [{ kind: 'policy', pageId: 'mpg_1' }, { kind: 'quiz', quizId }, { kind: 'quiz', quizId: 'nope' }], dueDays: 10, autoAssign: true, jobCodeIds: ['job_srv'] });
  assert.equal(plan.items.length, 2);
  assert.equal(call('usr_mgr', 'onboarding.assign', { planId: plan.id, userIds: ['usr_emp', 'usr_emp'] }).assigned, 1);
  assert.equal(call('usr_mgr', 'onboarding.assign', { planId: plan.id, userIds: ['usr_emp'] }).assigned, 0, 'already on it');
  assert.ok(notes('usr_emp').some((n) => n.text.startsWith('Welcome! Your onboarding checklist “New servers” is ready, due ')));
  let mine = call('usr_emp', 'onboarding.my.get').checklists[0];
  assert.equal(mine.done, 0);
  assert.equal(mine.total, 2);
  assert.equal(mine.dueDate, '2026-10-15');
  call('usr_emp', 'signoffs.sign', { pageId: 'mpg_1', typedName: 'Jordan Placeholder' });
  const att = call('usr_emp', 'quiz.start', { quizId });
  const raw = store.get('quizAttempts', att.id);
  call('usr_emp', 'quiz.submit', { attemptId: att.id, answers: Object.fromEntries(raw.questions.map((q) => [q.key, q.correctId])) });
  mine = call('usr_emp', 'onboarding.my.get').checklists[0];
  assert.ok(mine.complete && mine.onTime);
  const status = call('usr_mgr', 'onboarding.status.get');
  assert.equal(status.rows[0].complete, true);
  assert.equal(call('usr_mgr', 'onboarding.remind').reminded, 0, 'nobody has steps left');
  // A new server added later gets it by themselves; a new bartender doesn't.
  const made = call('usr_mgr', 'employees.save', { name: 'Taylor Newhire', role: 'employee', jobCodes: [{ jobCodeId: 'job_srv' }] });
  assert.ok(made.created);
  assert.equal(call(made.id, 'onboarding.my.get').checklists.length, 1);
  const bar = call('usr_mgr', 'employees.save', { name: 'Quinn Newhire', role: 'employee', jobCodes: [{ jobCodeId: 'job_bar' }] });
  assert.equal(call(bar.id, 'onboarding.my.get').checklists.length, 0);
  assert.ok(call('usr_mgr', 'onboarding.status.get').newHires.some((x) => x.userId === bar.id), 'new hires without a checklist are listed');
  assert.equal(call('usr_mgr', 'onboarding.remind').reminded, 1);
  assert.equal(call('usr_mgr', 'onboarding.remind').reminded, 0, 'once a day at most');
  refused(() => call('usr_emp', 'onboarding.status.get'), 403, ROLE_OFF);
});

test('points & badges: off until an admin turns them on; the leaderboard is the managers’ switch', () => {
  const { store, call } = setup();
  refused(() => call('usr_mgr', 'points.settings.save', { enabled: true }), 403, 'Admins only');
  call('usr_admin', 'points.settings.save', { enabled: true });
  refused(() => call('usr_emp', 'points.settings.save', { leaderboard: true }), 403, 'Managers only');
  // Earn some: a perfect quiz, a policy signed on time, a finished checklist on time.
  call('usr_mgr', 'signoffs.require', { pageId: 'mpg_1' });
  const d = call('usr_mgr', 'quizDrafts.generate', { source: 'menu' }, { quiz: aiQuiz(4) });
  const quizId = call('usr_mgr', 'quizDrafts.publish', { id: d.id }).quizId;
  const plan = call('usr_mgr', 'onboarding.plans.save', { name: 'Basics', items: [{ kind: 'policy', pageId: 'mpg_1' }, { kind: 'quiz', quizId }] });
  call('usr_mgr', 'onboarding.assign', { planId: plan.id, userIds: ['usr_emp'] });
  call('usr_emp', 'signoffs.sign', { pageId: 'mpg_1', typedName: 'Jordan Placeholder' });
  const att = call('usr_emp', 'quiz.start', { quizId });
  const raw = store.get('quizAttempts', att.id);
  call('usr_emp', 'quiz.submit', { attemptId: att.id, answers: Object.fromEntries(raw.questions.map((q) => [q.key, q.correctId])) });
  const me = call('usr_emp', 'points.person.get');
  assert.equal(me.total, 10 + 5 + 5 + 25 + 10);
  const earned = me.badges.filter((b) => b.earned).map((b) => b.key).sort();
  assert.deepEqual(earned, ['caughtUp', 'firstQuiz', 'onboarded', 'perfect']);
  assert.equal(me.badges.find((b) => b.key === 'quizPro').have, 1);
  refused(() => call('usr_emp', 'points.person.get', { userId: 'usr_emp2' }), 403, 'Managers only');
  assert.equal(call('usr_mgr', 'points.person.get', { userId: 'usr_emp' }).total, 55, 'managers see it on the profile');
  // Leaderboard: hidden for staff while off; managers get a preview.
  assert.equal(call('usr_emp', 'points.leaderboard.get').visible, false);
  const preview = call('usr_mgr', 'points.leaderboard.get');
  assert.equal(preview.preview, true);
  assert.equal(preview.rows[0].userId, 'usr_emp');
  call('usr_mgr', 'points.settings.save', { leaderboard: true });
  const board = call('usr_emp', 'points.leaderboard.get');
  assert.equal(board.visible, true);
  assert.equal(board.me.rank, 1);
  // Off again: nothing anywhere.
  call('usr_admin', 'points.settings.save', { enabled: false });
  assert.deepEqual(call('usr_emp', 'points.person.get'), { enabled: false });
  assert.equal(call('usr_emp', 'points.leaderboard.get').visible, false);
});
