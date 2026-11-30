// Learning's AI through the API (server/learning-ai/): AI quiz drafts and the policy builder's chat, with a stand-in for
// the AI. What's sent holds content only: no staff names, emails, phone numbers or ids. Metered by purpose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';
import { cookieFor } from './helpers/signin.js';
import { fakeAnthropic, text, refusal } from './helpers/fake-anthropic.js';
import { QUIZ_PURPOSE, POLICY_PURPOSE } from '../core/learning.js';

const quizReply = (n = 10, ref = 'p1') => text(JSON.stringify({
  title_en: 'Breaks quiz', title_es: 'Cuestionario de descansos',
  questions: Array.from({ length: n }, (_, i) => ({ ref, q_en: `How long is break ${i + 1}?`, choices_en: ['30 minutes', '5 minutes', '2 hours', 'None'], correct: 0,
    explain_en: 'The policy says 30.', q_es: `¿Cuánto dura el descanso ${i + 1}?`, choices_es: ['30 minutos', '5 minutos', '2 horas', 'Ninguno'], explain_es: 'La política dice 30.' })),
}));

/** Nothing about any person in what went to the AI: names (as words), emails, phone numbers, ids. */
function assertNoPeople(store, params) {
  const sent = JSON.stringify(params);
  const words = JSON.stringify(params.messages);
  for (const u of store.list('users')) {
    assert.ok(!sent.includes(u.id), `id of ${u.role} sent`);
    if (u.email) assert.ok(!sent.toLowerCase().includes(u.email.toLowerCase()), `email of ${u.role} sent`);
    if (u.phone) assert.ok(!sent.includes(u.phone), `phone of ${u.role} sent`);
    assert.ok(!new RegExp(`(?<![\\p{L}])${u.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'u').test(words), `name of ${u.role} sent`);
  }
}

test('AI quiz and policy builder through the API: content only, metered by purpose, role-gated, friendly errors', async () => {
  const fake = fakeAnthropic();
  const A = await startApp({ env: { ANTHROPIC_API_KEY: 'sk-test-learning' }, aiClient: fake.factory });
  try {
    const store = A.db.store;
    const pick = (role, n = 0) => store.list('users', (u) => u.role === role && u.active !== false).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[n];
    const adminU = pick('admin');
    const mgrU = pick('manager');
    const empU = pick('employee');
    const other = pick('employee', 1);
    const admin = await cookieFor(A.base, adminU.email);
    const mgr = await cookieFor(A.base, mgrU.email);
    const emp = await cookieFor(A.base, empU.email);
    const rpc = async (cookie, method, args = {}) => {
      const res = await fetch(`${A.base}/api/rpc/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(args) });
      const j = await res.json();
      return { status: res.status, result: j.result, error: j.error };
    };

    // A manual page that mentions people by name, email and phone (a policy written before this existed).
    const sec = (await rpc(mgr, 'manual.saveSection', { title: 'Rules' })).result;
    const body = `Breaks are 30 minutes. Ask ${other.name} or ${mgrU.name} (${mgrU.email}, 555-010-0142) before you go.`;
    const page = (await rpc(mgr, 'manual.savePage', { sectionId: sec.id, title: 'Breaks', body })).result;

    // An employee can't draft a quiz, and the AI is never asked.
    const refused = await rpc(emp, 'quizDrafts.generate', { source: 'policy', pageId: page.id });
    assert.equal(refused.status, 403);
    assert.equal(fake.calls.length, 0);

    // The manager's AI quiz from that page.
    fake.reply(quizReply());
    const made = await rpc(mgr, 'quizDrafts.generate', { source: 'policy', pageId: page.id, focus: `what ${other.name} told us` });
    assert.equal(made.status, 200, made.error);
    assert.equal(made.result.questions.length, 10);
    assert.deepEqual(made.result.questions[0].ref, { kind: 'page', id: page.id });
    assert.equal(fake.calls.length, 1);
    const call = fake.calls[0].params;
    assert.ok(call.output_config.format?.type === 'json_schema', 'structured output');
    assertNoPeople(store, call);
    assert.match(call.messages[0].content, /Breaks are 30 minutes\. Ask \[name\] or \[name\] \(\[email\], \[phone\]\)/);
    // From the menu too.
    fake.reply(quizReply(10, 'm1'));
    const fromMenu = await rpc(mgr, 'quizDrafts.generate', { source: 'menu' });
    assert.equal(fromMenu.status, 200, fromMenu.error);
    assertNoPeople(store, fake.calls[1].params);
    assert.ok(!JSON.stringify(fake.calls[1].params).includes('mnu_'), 'no menu ids either');

    // An unreadable answer or a refusal: a friendly error, nothing saved.
    const drafts = store.list('quizDrafts').length;
    fake.reply(text('not json'));
    const bad = await rpc(mgr, 'quizDrafts.generate', { source: 'menu' });
    assert.equal(bad.status, 502);
    assert.equal(bad.error, 'The AI’s answer couldn’t be read. Try again.');
    fake.reply(refusal());
    assert.equal((await rpc(mgr, 'quizDrafts.generate', { source: 'menu' })).status, 502);
    await A.db.sync();
    assert.equal(store.list('quizDrafts').length, drafts);

    // The policy builder (admins by default): the chat turn's package has no people either.
    assert.equal((await rpc(mgr, 'policies.start', { topic: 'callOut' })).status, 403, 'managers only when an admin turns it on');
    const pol = (await rpc(admin, 'policies.start', { topic: 'callOut' })).result;
    fake.reply(text(JSON.stringify({ reply: 'Here is a first version.', questions: ['Do they need a doctor’s note?'], ready: false, title_en: 'Calling out', title_es: 'Avisar ausencias',
      policy_en: '## How to call out\n- Call the manager on duty at least 4 hours before.', policy_es: '## Cómo avisar\n- Llama al gerente en turno al menos 4 horas antes.' })));
    const turn = await rpc(admin, 'policies.chat', { id: pol.id, message: `Call at least 4 hours ahead. ${other.name} handles covers; text ${adminU.email}.` });
    assert.equal(turn.status, 200, turn.error);
    assert.equal(turn.result.version, 1);
    assert.equal(turn.result.title.es, 'Avisar ausencias');
    assertNoPeople(store, fake.calls.at(-1).params);
    assert.match(fake.calls.at(-1).params.messages[0].content, /\[name\] handles covers; text \[email\]\./);
    // What the admin typed is kept as they typed it (only the AI's copy is scrubbed).
    await A.db.sync();
    assert.ok(store.get('policyDrafts', pol.id).messages.some((m) => m.text.includes(other.name)));

    // Metered under each purpose, on the restaurant's AI allowance.
    const meter = store.list('aiUsage').find((m) => m.purposes);
    assert.ok(meter && QUIZ_PURPOSE in meter.purposes && POLICY_PURPOSE in meter.purposes, 'metered as quiz_generate and policy_builder');

    // No key: a friendly sentence, no call.
    const before = fake.calls.length;
    const B = await startApp({ env: { ANTHROPIC_API_KEY: '' }, aiClient: fake.factory });
    try {
      const m2 = await cookieFor(B.base, mgrU.email);
      const res = await fetch(`${B.base}/api/rpc/quizDrafts.generate`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: m2 }, body: JSON.stringify({ source: 'menu' }) });
      assert.equal(res.status, 503);
      assert.ok((await res.json()).error.length > 10);
      assert.equal(fake.calls.length, before);
    } finally { await B.close(); }
  } finally {
    await A.close();
  }
});
