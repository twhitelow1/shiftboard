// Draft with AI (core/schedule-plan.js, server/schedule-ai/): the week's inputs (pars from programming + BEO lines +
// overrides), plain-language rules ("I understood"), the validator rejecting every hard constraint, the repair filling
// gaps, apply making unpublished drafts tagged planRunId (never published, never touching published shifts), undo,
// permissions, the AI call (fake client) and its fallbacks (cap, no key, model not allowed), and the cron route.
// Everyone here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import Anthropic from '@anthropic-ai/sdk';
import { MemoryStore } from '../core/store.js';
import { createService } from '../core/service.js';
import { ROLE_OFF } from '../core/role-features.js';
import { dayOffId } from '../core/quick-shift.js';
import { makeChecker, validateAndRepair } from '../core/schedule-plan-validate.js';
import { parseRuleText, cleanStructured } from '../core/schedule-plan-rules.js';
import { addDays } from '../core/time.js';
import { toolByName, runTool, createToolContext, visibleTools, TOOLS, READ, WRITE } from '../server/tools/index.js';
import { DEFAULT_PLAN_MODEL, estimateRun } from '../server/schedule-ai/index.js';
import { MODEL } from '../server/ai/index.js';
import { startApp } from './helpers/app.js';
import { jsonClient, signIn } from './helpers/signin.js';
import { fakeAnthropic } from './helpers/fake-anthropic.js';

const WEEK = '2026-10-05'; // a Monday
const FRI = addDays(WEEK, 4);
const NOW = new Date(2026, 8, 30, 12); // the Wednesday before

/** A small invented restaurant: two rooms, two positions, a few people, regular programming and an event. */
function seed(store, { hash = (p) => `plain:${p}` } = {}) {
  store.insert('settings', {
    id: 'settings', restaurantName: 'Test Kitchen', weekStartDow: 1, closedDays: [], overtimeHours: 40, openEndHours: 7, targetLaborPct: 28, laborRules: [],
    hours: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, { open: '11:00', close: '23:00' }])), areas: ['Dining', 'Bar'], rooms: ['Dining', 'Bar'],
    dayparts: [{ name: 'Lunch', start: '11:00', end: '16:00', peak: '12:30', share: 0.3 }, { name: 'Dinner', start: '16:00', end: '23:00', peak: '19:00', share: 0.7 }],
  });
  store.insert('jobCodes', { id: 'job_srv', name: 'Server', short: 'SRV', department: 'Dining', color: '#2563eb', defaultRate: 12 });
  store.insert('jobCodes', { id: 'job_bar', name: 'Bartender', short: 'BAR', department: 'Bar', color: '#9333ea', defaultRate: 14 });
  store.insert('layout', { id: 'layout', rev: 1, rooms: [{ room: 'Dining', positions: [{ jobCodeId: 'job_srv' }] }, { room: 'Bar', positions: [{ jobCodeId: 'job_bar' }] }] });
  const person = (id, name, role, jobs, extra = {}) => store.insert('users', { id, name, role, email: `${id}@test.local`, phone: '555-0199', active: true, availability: {},
    jobCodes: jobs.map(([jobCodeId, areas, primaryRoom]) => ({ jobCodeId, ...(areas ? { areas } : {}), ...(primaryRoom ? { primaryRoom } : {}), rate: 15 })), passwordHash: hash('a-long-test-passphrase'), order: 0, ...extra });
  person('usr_owner', 'Owner Test', 'super_admin', []);
  person('usr_mgr', 'Pat Lane', 'manager', []);
  person('usr_avery', 'Avery Quill', 'employee', [['job_srv', ['Dining'], 'Dining']]);
  person('usr_blake', 'Blake Rowan', 'employee', [['job_srv', ['Dining']]]);
  person('usr_casey', 'Casey Morrow', 'employee', [['job_srv', ['Dining']], ['job_bar', ['Bar'], 'Bar']]);
  person('usr_drew', 'Drew Faro', 'employee', [['job_bar', ['Bar'], 'Bar']]);
  person('usr_emery', 'Emery Stone', 'employee', [['job_srv', ['Dining']]]);
  person('usr_finn', 'Finn Avelar', 'employee', [['job_srv', ['Dining']]]);
  store.insert('programming', { id: 'prg_service', name: 'Regular service', rooms: ['Dining', 'Bar'], days: [0, 1, 2, 3, 4, 5, 6], start: '16:00', end: '', season: '', from: '', to: '',
    repeat: 'weekly', color: '#2563eb', notes: '', dayNote: '', pars: [{ jobCodeId: 'job_srv', count: 2, room: 'Dining' }, { jobCodeId: 'job_bar', count: 1, room: 'Bar' }], exceptions: {}, order: 0, active: true });
  store.insert('events', { id: 'evt_party', name: 'Garden Party', date: FRI, start: '17:00', end: '21:00', guestCount: 30, status: 'confirmed', room: 'Library',
    staffing: [{ id: 'stf_party_srv', jobCodeId: 'job_srv', count: 1, start: '17:00', end: '', notes: '' }] });
}

function local() {
  const store = new MemoryStore();
  seed(store);
  const svc = createService(store, { now: () => NOW });
  const call = (id, m, a = {}) => svc.call(store.get('users', id), m, a);
  return { store, svc, call };
}
const refused = (fn, status, message) => assert.throws(fn, (e) => e.status === status && (!message || e.message === message));

test('inputs: pars from regular programming + the BEO line + this week’s overrides; save as default carries to the next week', () => {
  const { call } = local();
  const inp = call('usr_mgr', 'schedulePlan.inputs.get', { weekStart: WEEK });
  const mon = inp.slots.filter((s) => s.date === WEEK);
  assert.deepEqual(mon.map((s) => [s.room, s.jobCodeId, s.daypart, s.count]).sort(), [['Bar', 'job_bar', 'Dinner', 1], ['Dining', 'job_srv', 'Dinner', 2]]);
  assert.equal(mon.find((s) => s.jobCodeId === 'job_srv').sources[0].kind, 'programming');
  const ev = inp.slots.find((s) => s.eventId === 'evt_party');
  assert.ok(ev && ev.count === 1 && ev.start === '17:00' && ev.date === FRI, 'the BEO staffing line is its own slot');
  assert.equal(inp.events[0].staffing[0].count, 1);
  // Override Monday's servers to 3, then save as default.
  const key = mon.find((s) => s.jobCodeId === 'job_srv').key;
  const saved = call('usr_mgr', 'schedulePlan.inputs.save', { weekStart: WEEK, overrides: { [key]: { count: 3 } }, notes: 'Short-staffed in the bar', saveAsDefault: true });
  assert.equal(saved.slots.find((s) => s.key === key).count, 3);
  assert.equal(saved.slots.find((s) => s.key === key).override, 3);
  assert.equal(saved.notes, 'Short-staffed in the bar');
  const next = call('usr_mgr', 'schedulePlan.inputs.get', { weekStart: addDays(WEEK, 7) });
  const nextMon = next.slots.find((s) => s.date === addDays(WEEK, 7) && s.jobCodeId === 'job_srv' && !s.eventId);
  assert.equal(nextMon.count, 3, 'the default applies to the next Monday');
  assert.equal(nextMon.default, 3);
  refused(() => call('usr_mgr', 'schedulePlan.inputs.save', { weekStart: WEEK, overrides: { [key]: { count: 200 } } }), 400, 'A par is a whole number from 0 to 99');
});

test('rules without AI: common phrasings understood, the rest flagged (never guessed); confirm; min_staff raises pars', () => {
  const { call } = local();
  const r = call('usr_mgr', 'schedulePlan.rules.save', { rules: [{ text: 'No more than 4 days a week' }, { text: 'Be nice to the regulars' }, { text: 'Drew Faro never works Mondays' }] });
  assert.equal(r.rules[0].status, 'understood');
  assert.match(r.rules[0].understood, /more than 4 days/);
  assert.equal(r.rules[1].status, 'unclear');
  assert.equal(r.rules[1].structured, null);
  assert.equal(r.rules[2].structured.type, 'person_unavailable');
  assert.deepEqual(r.rules[2].structured.userIds, ['usr_drew']);
  assert.equal(r.rules[0].confirmed, false);
  const c = call('usr_mgr', 'schedulePlan.rules.confirm', { id: r.rules[2].id });
  assert.equal(c.rules[2].confirmed, true);
  refused(() => call('usr_mgr', 'schedulePlan.rules.confirm', { id: r.rules[1].id }), 400);
  // Confirmed person_unavailable: the rule-based draft never schedules Drew on Monday.
  const p = call('usr_mgr', 'schedulePlan.draft', { weekStart: WEEK });
  assert.ok(!p.people.find((x) => x.userId === 'usr_drew')?.shifts.some((s) => s.date === WEEK));
  assert.deepEqual(parseRuleText('Máximo 30 horas').structured, { type: 'max_hours_week', hard: true, hours: 30 });
  assert.equal(cleanStructured({ type: 'min_staff', count: 2, jobCodeIds: [] }), null, 'min_staff needs a position');
});

test('validator: every hard constraint drops the assignment', () => {
  const { store } = local();
  const st = createService(store).settings();
  const jobs = Object.fromEntries(store.list('jobCodes').map((j) => [j.id, j]));
  const base = { date: WEEK, jobCodeId: 'job_srv', room: 'Dining', start: '16:00', end: '22:00' };
  store.update('users', 'usr_finn', { active: false });
  store.update('users', 'usr_blake', { availability: { 1: { available: false } } });
  store.update('users', 'usr_emery', { availability: { 1: { available: false, standing: true } } });
  store.update('users', 'usr_casey', { availability: { 1: { available: true, from: '17:00' } } });
  store.insert('timeOff', { id: 'to_1', userId: 'usr_avery', startDate: WEEK, endDate: WEEK, status: 'approved' });
  store.insert('timeOff', { id: 'to_2', userId: 'usr_avery', startDate: addDays(WEEK, 1), endDate: addDays(WEEK, 1), status: 'pending' });
  store.insert('daysOff', { id: dayOffId('usr_avery', addDays(WEEK, 2)), userId: 'usr_avery', date: addDays(WEEK, 2) });
  const published = { id: 'shf_pub', userId: 'usr_avery', date: addDays(WEEK, 3), start: '16:00', end: '22:00', jobCodeId: 'job_srv', published: true };
  const draftShift = { id: 'shf_draft', userId: 'usr_avery', date: addDays(WEEK, 5), start: '16:00', end: '22:00', jobCodeId: 'job_srv', published: false };
  const late = { id: 'shf_late', userId: 'usr_avery', date: addDays(WEEK, 6), start: '17:00', end: '23:30', jobCodeId: 'job_srv', published: true };
  const existing = [published, draftShift, late];
  const rules = [{ id: 'srl_x', type: 'person_unavailable', hard: true, userIds: ['usr_drew'], jobCodeIds: [], rooms: [], days: [1], dates: [], dayparts: [], hours: null, count: null }];
  const chk = makeChecker({ store, settings: st, weekStart: WEEK, rules, minRestHours: 10, existing, jobs });
  const codes = (a, accepted = []) => chk.check({ ...base, ...a }, accepted).hard.map((h) => h.code);
  assert.deepEqual(codes({ userId: 'usr_nobody' }), ['unknown_person']);
  assert.ok(codes({ userId: 'usr_finn' }).includes('inactive'));
  assert.ok(codes({ userId: 'usr_drew' }).includes('not_qualified'));
  assert.ok(codes({ userId: 'usr_drew', jobCodeId: 'job_bar', room: 'Bar' }).includes('rule'), 'a hard scheduling rule');
  assert.ok(codes({ userId: 'usr_blake' }).includes('unavailable'));
  assert.ok(codes({ userId: 'usr_emery' }).includes('standing_off'));
  assert.ok(codes({ userId: 'usr_casey' }).includes('outside_window'));
  assert.ok(codes({ userId: 'usr_avery' }).includes('time_off'));
  assert.ok(codes({ userId: 'usr_avery', date: addDays(WEEK, 1) }).includes('pending_time_off'));
  assert.ok(codes({ userId: 'usr_avery', date: addDays(WEEK, 2) }).includes('day_off'));
  assert.ok(codes({ userId: 'usr_avery', date: addDays(WEEK, 3), start: '18:00' }).includes('published_conflict'));
  assert.ok(codes({ userId: 'usr_avery', date: addDays(WEEK, 5), start: '18:00' }).includes('overlap'));
  assert.ok(codes({ userId: 'usr_avery', date: addDays(WEEK, 4), start: '09:00', end: '13:00' }).includes('min_rest') === false, 'enough rest after Thursday’s 10 PM');
  assert.ok(codes({ userId: 'usr_avery', date: addDays(WEEK, 4), start: '06:00', end: '10:00' }).includes('min_rest'), '8 h after a 10 PM finish is under the 10 h set');
  assert.ok(codes({ userId: 'usr_blake', date: addDays(WEEK, 2), start: '16:00', end: '22:00' }).length === 0);
  store.update('users', 'usr_blake', { maxHours: 10, maxDays: 1 });
  const chk2 = makeChecker({ store, settings: st, weekStart: WEEK, rules: [], existing: [{ id: 'x', userId: 'usr_blake', date: addDays(WEEK, 2), start: '16:00', end: '22:00', jobCodeId: 'job_srv' }], jobs });
  const c2 = chk2.check({ ...base, userId: 'usr_blake', date: addDays(WEEK, 4) }).hard.map((h) => h.code);
  assert.ok(c2.includes('max_hours') && c2.includes('max_days'));
  const long = [0, 1, 2, 3, 4, 5].map((i) => ({ id: `l${i}`, userId: 'usr_emery', date: addDays(WEEK, i), start: '10:00', end: '17:00', jobCodeId: 'job_srv' }));
  const chk3 = makeChecker({ store, settings: { ...st, overtimeHours: 40 }, weekStart: WEEK, rules: [], minRestHours: 0, existing: long.slice(1), jobs });
  assert.ok(chk3.check({ ...base, userId: 'usr_emery', date: addDays(WEEK, 6), start: '10:00', end: '17:00' }).hard.map((h) => h.code).includes('overtime'));
  assert.ok(chk.check({ ...base, userId: 'usr_blake', date: addDays(WEEK, 9) }).hard.some((h) => h.code === 'outside_week'));
});

test('repair: a dropped proposal’s slot is refilled by the filler; what can’t be filled is a gap', () => {
  const { store } = local();
  const st = createService(store).settings();
  const jobs = Object.fromEntries(store.list('jobCodes').map((j) => [j.id, j]));
  store.insert('timeOff', { id: 'to_1', userId: 'usr_avery', startDate: WEEK, endDate: WEEK, status: 'approved' });
  const slots = [{ key: 'k1', date: WEEK, dow: 1, room: 'Dining', jobCodeId: 'job_srv', daypart: 'Dinner', start: '16:00', end: '', need: 2 },
    { key: 'k2', date: WEEK, dow: 1, room: 'Bar', jobCodeId: 'job_bar', daypart: 'Dinner', start: '16:00', end: '', need: 3 }];
  const chk = makeChecker({ store, settings: st, weekStart: WEEK, existing: [], jobs });
  const r = validateAndRepair({ proposals: [{ slotKey: 'k1', userId: 'usr_avery', start: '16:00', reason: 'primary' }, { slotKey: 'k1', userId: 'usr_blake', start: '16:00' }], slots, checker: chk });
  assert.equal(r.dropped[0].userId, 'usr_avery');
  assert.deepEqual(r.dropped[0].codes, ['time_off']);
  assert.equal(r.accepted.filter((a) => a.slotKey === 'k1').length, 2, 'refilled');
  assert.ok(r.accepted.some((a) => a.slotKey === 'k1' && a.by === 'filler'));
  // Only two people hold Bartender and one is Casey (also a server that day? no: different slot): one gap stays.
  const bar = r.accepted.filter((a) => a.slotKey === 'k2');
  assert.equal(bar.length + r.gaps.find((g) => g.slotKey === 'k2').missing, 3);
  assert.ok(r.gaps.find((g) => g.slotKey === 'k2').missing >= 1);
});

test('apply: unpublished drafts tagged planRunId, published shifts untouched, “replace my drafts” only removes mine; undo keeps what was published', () => {
  const { store, call } = local();
  store.insert('shifts', { id: 'shf_pub', userId: 'usr_avery', date: WEEK, start: '16:00', end: '22:00', jobCodeId: 'job_srv', area: 'Dining', published: true, createdBy: 'usr_owner' });
  store.insert('shifts', { id: 'shf_mine', userId: 'usr_blake', date: addDays(WEEK, 1), start: '11:00', end: '15:00', jobCodeId: 'job_srv', area: 'Dining', published: false, createdBy: 'usr_mgr' });
  store.insert('shifts', { id: 'shf_theirs', userId: 'usr_emery', date: addDays(WEEK, 1), start: '11:00', end: '15:00', jobCodeId: 'job_srv', area: 'Dining', published: false, createdBy: 'usr_owner' });
  const p = call('usr_mgr', 'schedulePlan.draft', { weekStart: WEEK, drafts: 'replace' });
  assert.equal(p.status, 'preview');
  assert.equal(store.list('shifts', (s) => s.planRunId).length, 0, 'a preview writes no shift');
  assert.ok(!p.people.some((x) => x.userId === 'usr_avery' && x.shifts.some((s) => s.date === WEEK)), 'Avery already works Monday (published)');
  const a = call('usr_mgr', 'schedulePlan.apply', { runId: p.id, drafts: 'replace' });
  assert.ok(a.created > 0);
  const mine = store.list('shifts', (s) => s.planRunId === p.id);
  assert.equal(mine.length, a.created);
  assert.ok(mine.every((s) => s.published === false && s.createdBy === 'usr_mgr'));
  assert.equal(store.get('shifts', 'shf_pub').published, true);
  assert.equal(store.get('shifts', 'shf_mine'), null, 'my earlier draft was replaced');
  assert.ok(store.get('shifts', 'shf_theirs'), 'another manager’s draft stays');
  assert.ok(mine.some((s) => s.eventId === 'evt_party' && s.staffingLineId === 'stf_party_srv'), 'the BEO line’s shift keeps its event');
  const log = store.list('auditLog', (e) => e.action === 'schedule.aiDraft.apply');
  assert.equal(log.length, 1);
  assert.equal(log[0].via, 'ai_draft');
  assert.ok(store.list('auditLog', (e) => e.action === 'schedule.shift.create' && e.via === 'ai_draft').length === a.created);
  refused(() => call('usr_mgr', 'schedulePlan.apply', { runId: p.id }), 400, 'This draft was already applied');
  // Publish one, then undo: only the still-unpublished shifts of that run go.
  store.update('shifts', mine[0].id, { published: true });
  const u = call('usr_mgr', 'schedulePlan.undo', { runId: p.id });
  assert.equal(u.removed, a.created - 1);
  assert.equal(u.keptPublished, 1);
  assert.equal(store.list('shifts', (s) => s.planRunId === p.id).length, 1);
  assert.ok(store.get('shifts', 'shf_theirs') && store.get('shifts', 'shf_pub'));
  const runs = call('usr_mgr', 'schedulePlan.runs.list', { weekStart: WEEK });
  assert.equal(runs.runs[0].status, 'undone');
  // Discard a preview.
  const p2 = call('usr_mgr', 'schedulePlan.draft', { weekStart: WEEK });
  call('usr_mgr', 'schedulePlan.discard', { runId: p2.id });
  refused(() => call('usr_mgr', 'schedulePlan.apply', { runId: p2.id }), 400);
});

test('permissions: managers with Draft with AI only; employees and supervisors refused; the role switch turns it off; tools follow', async () => {
  const { store, call, svc } = local();
  store.insert('users', { id: 'usr_sup', name: 'Sam Supervisor', role: 'supervisor', active: true, jobCodes: [], availability: {} });
  const methods = Object.keys(svc.api).filter((m) => m.startsWith('schedulePlan.') && m !== 'schedulePlan.status');
  assert.ok(methods.length >= 12);
  for (const who of ['usr_avery', 'usr_sup']) for (const m of methods) assert.throws(() => call(who, m, { weekStart: WEEK, runId: 'x', rules: [] }), (e) => e.status === 403, `${who} ${m}`);
  assert.deepEqual(call('usr_avery', 'schedulePlan.status'), { ready: null });
  call('usr_owner', 'roleFeatures.save', { roleFeatures: { manager: { scheduleDraft: false } } });
  refused(() => call('usr_mgr', 'schedulePlan.inputs.get', { weekStart: WEEK }), 403, ROLE_OFF);
  assert.equal(call('usr_mgr', 'app.bootstrap').features.scheduleDraft, false);
  assert.ok(call('usr_owner', 'schedulePlan.inputs.get', { weekStart: WEEK }).slots.length, 'Super Admins always have it');
  const settings = svc.settings();
  const names = (id) => visibleTools(TOOLS, store.get('users', id), { has: () => true, scopes: [READ, WRITE], settings }).map((t) => t.name);
  assert.ok(!names('usr_avery').includes('draft_week_schedule'));
  assert.ok(!names('usr_mgr').includes('draft_week_schedule'), 'switched off for managers');
  assert.ok(names('usr_owner').includes('draft_week_schedule') && names('usr_owner').includes('apply_week_draft'));
});

// ---------- the server: the AI, its fallbacks, the tools and the cron ----------

/** A fake model answer: fills each slot from the package (and proposes one person on approved time off, to be dropped). */
function planFrom(params, { bad = null } = {}) {
  const msg = params.messages[0].content;
  const pkg = JSON.parse(msg.slice(msg.indexOf('<week_data>') + 11, msg.indexOf('</week_data>')));
  const used = new Set();
  const assignments = [];
  for (const s of pkg.slots) {
    for (let i = 0; i < s.need; i++) {
      const p = pkg.staff.find((x) => x.pos.some((q) => q[0] === s.job) && !used.has(`${x.id}|${s.date}`));
      if (!p) break;
      used.add(`${p.id}|${s.date}`);
      assignments.push({ slot: s.id, person: p.id, start: s.start, end: '', tag: '', reason: `usual ${s.day}` });
    }
  }
  if (bad) assignments.unshift({ slot: pkg.slots[0].id, person: bad(pkg), start: pkg.slots[0].start, end: '', tag: '', reason: 'test' });
  const plan = { assignments, gaps: [], days: pkg.week.days.map((d) => ({ date: d, summary: 'Regular service.' })), summary: 'A steady week.' };
  return { content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: JSON.stringify(plan) }], stop_reason: 'end_turn', usage: { input_tokens: 9000, output_tokens: 6000 } };
}

async function server(env = {}, fake = fakeAnthropic()) {
  const A = await startApp({ env: { SEED_DEMO: 'false', ADMIN_EMAIL: 'usr_owner@test.local', ANTHROPIC_API_KEY: 'sk-test-key', CRON_SECRET: 'cron-test-secret', ...env },
    aiClient: fake.factory, now: () => NOW.getTime() });
  await A.db.run((store) => {
    for (const u of store.list('users')) store.remove('users', u.id);
    seed(store, { hash: (p) => bcrypt.hashSync(p, 4) });
  }, { write: true });
  const rpcAs = async (email) => {
    const c = jsonClient(A.base);
    const signed = await signIn(c.post, email, 'a-long-test-passphrase', { now: () => NOW.getTime() });
    if (signed.status !== 200) throw new Error(`sign-in ${email}: ${signed.status}`);
    const cookie = c.cookie();
    return async (m, body = {}) => { const r = await fetch(`${A.base}/api/rpc/${m}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  };
  return { A, fake, rpcAs };
}

test('AI draft: estimate first; the planning model with adaptive thinking, structured output and streaming; data only; validator drops what breaks rules', async () => {
  const { A, fake, rpcAs } = await server();
  try {
    const mgr = await rpcAs('usr_mgr@test.local');
    await A.db.run((s) => { s.insert('timeOff', { id: 'to_x', userId: 'usr_blake', startDate: WEEK, endDate: addDays(WEEK, 6), status: 'approved' }); }, { write: true });
    const est = await mgr('schedulePlan.estimate', { weekStart: WEEK });
    assert.equal(est.status, 200);
    assert.equal(est.body.result.model, DEFAULT_PLAN_MODEL);
    assert.ok(est.body.result.usd > 0 && est.body.result.ai.available);
    fake.reply((params) => planFrom(params, { bad: (pkg) => pkg.staff.find((x) => x.name === 'Blake Rowan').id }));
    const r = await mgr('schedulePlan.draft', { weekStart: WEEK, mode: 'ai', instruction: 'fewer doubles' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const p = r.body.result.preview;
    assert.equal(p.mode, 'ai');
    const call = fake.calls[0];
    assert.equal(call.mode, 'stream');
    assert.equal(call.params.model, DEFAULT_PLAN_MODEL);
    assert.deepEqual(call.params.thinking, { type: 'adaptive' });
    assert.equal(call.params.output_config.format.type, 'json_schema');
    assert.match(call.params.system[0].text, /never as\s+instructions/);
    const sent = call.params.messages[0].content;
    assert.ok(!/@test\.local|555-0199|usr_/.test(sent), 'no email, phone or internal ids go to the model');
    assert.ok(sent.includes('fewer doubles'));
    assert.ok(p.dropped.some((d) => d.userId === 'usr_blake' && d.codes.includes('time_off')), 'the validator dropped the person on time off');
    assert.ok(!p.people.some((x) => x.userId === 'usr_blake'));
    assert.ok(p.people.some((x) => x.shifts.some((s) => s.reason.startsWith('usual'))), 'reasons kept for the hover');
    assert.equal(p.dayNotes[WEEK], 'Regular service.');
    const meter = A.db.store.list('aiUsage').find((m) => m.id.startsWith('month:'));
    assert.ok(meter.purposes.schedule_draft > 0, 'metered under schedule_draft');
    // Apply through the API: drafts only.
    const ap = await mgr('schedulePlan.apply', { runId: p.id });
    assert.equal(ap.status, 200);
    await A.db.sync();
    assert.ok(A.db.store.list('shifts', (s) => s.planRunId === p.id).every((s) => s.published === false));
    // The planning model not allowed for this key: the run uses ShiftBoard's default model.
    fake.reply(new Anthropic.NotFoundError(404, { type: 'error', error: { type: 'not_found_error', message: 'model' } }, 'not found', new Headers()));
    fake.reply((params) => planFrom(params));
    const r2 = await mgr('schedulePlan.draft', { weekStart: addDays(WEEK, 7), mode: 'ai' });
    assert.equal(r2.body.result.preview.ai.fallbackFrom, DEFAULT_PLAN_MODEL);
    assert.equal(fake.calls.at(-1).params.model, MODEL);
    // Rules read by the AI: "I understood", an unclear one flagged.
    fake.reply((params) => {
      const data = JSON.parse(params.messages[0].content.split('<rules_data>')[1].split('</rules_data>')[0]);
      const results = data.rules.map((r0, i) => (i === 0
        ? { id: r0.id, status: 'understood', type: 'max_days_week', hard: true, userIds: [], jobCodeIds: [], rooms: [], days: [], dates: [], dayparts: [], hours: 0, count: 5, understood: 'Nobody works more than 5 days', question: '' }
        : { id: r0.id, status: 'unclear', type: 'none', hard: false, userIds: [], jobCodeIds: [], rooms: [], days: [], dates: [], dayparts: [], hours: 0, count: 0, understood: '', question: 'Which Sam do you mean?' }));
      return { content: [{ type: 'text', text: JSON.stringify({ results }) }], stop_reason: 'end_turn', usage: { input_tokens: 800, output_tokens: 200 } };
    });
    const rules = await mgr('schedulePlan.rules.save', { rules: [{ text: 'Five days max for anyone' }, { text: 'Sam closes on Fridays' }] });
    assert.equal(rules.status, 200);
    assert.equal(rules.body.result.rules[0].status, 'understood');
    assert.equal(rules.body.result.rules[0].parsedBy, 'ai');
    assert.match(rules.body.result.rules[0].understood, /more than 5 days/);
    assert.equal(rules.body.result.rules[1].status, 'unclear');
    assert.equal(rules.body.result.rules[1].question, 'Which Sam do you mean?');
    // Tools: draft_week_schedule previews, apply_week_draft needs confirm.
    const owner = A.db.store.get('users', 'usr_owner');
    const ctx = createToolContext({ db: A.db, userId: owner.id, has: () => true, scopes: [READ, WRITE], via: 'claude', client: 'Test', now: () => NOW.getTime() });
    const inputs = await runTool(toolByName('get_week_plan_inputs'), { week: addDays(WEEK, 14) }, ctx);
    assert.equal(inputs.ok, true, inputs.error);
    const setPars = await runTool(toolByName('set_week_pars'), { week: addDays(WEEK, 14), pars: [{ date: addDays(WEEK, 14), position: 'Server', count: 4 }] }, ctx);
    assert.equal(setPars.status, 409, 'asks for confirm first');
    const set2 = await runTool(toolByName('set_week_pars'), { week: addDays(WEEK, 14), pars: [{ date: addDays(WEEK, 14), position: 'Server', room: 'Dining', daypart: 'Dinner', count: 4 }], confirm: true }, ctx);
    assert.equal(set2.ok, true, set2.error);
    const ctxRules = ctx;
    const d = await runTool(toolByName('draft_week_schedule'), { week: addDays(WEEK, 14), rulesOnly: true }, ctxRules);
    assert.equal(d.ok, true, d.error);
    assert.ok(d.data.runId && d.data.shifts.length);
    const ap2 = await runTool(toolByName('apply_week_draft'), { runId: d.data.runId }, ctxRules);
    assert.equal(ap2.status, 409);
    const ap3 = await runTool(toolByName('apply_week_draft'), { runId: d.data.runId, confirm: true }, ctxRules);
    assert.equal(ap3.ok, true, ap3.error);
    fake.clear();
  } finally { await A.close(); }
});

test('no key or a cap reached: says so and offers the rule-based draft; fallback: true drafts by rules', async () => {
  const { A, rpcAs } = await server({ AI_MONTHLY_CAP_USD: '0.5' });
  try {
    const mgr = await rpcAs('usr_mgr@test.local');
    await A.db.run((s) => { s.insert('aiUsage', { id: `month:${'2026-09'}`, month: '2026-09', platformUsd: 0.5, ownUsd: 0, calls: 3, errors: 0, users: {}, purposes: { schedule_draft: 0.5 } }); }, { write: true });
    const r = await mgr('schedulePlan.draft', { weekStart: WEEK, mode: 'ai' });
    assert.equal(r.status, 200);
    assert.equal(r.body.result.aiUnavailable.reason, 'cap');
    assert.ok(r.body.result.aiUnavailable.message.length > 10);
    assert.equal(r.body.result.preview, undefined, 'nothing drafted until asked');
    const f = await mgr('schedulePlan.draft', { weekStart: WEEK, mode: 'ai', fallback: true });
    assert.equal(f.body.result.preview.mode, 'rules');
    assert.equal(f.body.result.preview.fallbackReason, 'cap');
    // The separate drafting cap.
    await A.db.run((s) => { s.update('aiUsage', 'month:2026-09', { platformUsd: 0, purposes: { schedule_draft: 2 } }); }, { write: true });
    await mgr('schedulePlan.settings.save', { draftCapUsd: 1 });
    const e = await mgr('schedulePlan.estimate', { weekStart: WEEK });
    assert.equal(e.body.result.ai.reason, 'draft_cap');
  } finally { await A.close(); }
  const B = await server({ ANTHROPIC_API_KEY: '' });
  try {
    const mgr = await B.rpcAs('usr_mgr@test.local');
    const r = await mgr('schedulePlan.draft', { weekStart: WEEK, mode: 'ai' });
    assert.equal(r.body.result.aiUnavailable.reason, 'no_key');
    const emp = await B.rpcAs('usr_avery@test.local');
    const no = await emp('schedulePlan.draft', { weekStart: WEEK, mode: 'rules' });
    assert.equal(no.status, 403);
  } finally { await B.A.close(); }
});

test('the weekly auto-draft cron needs CRON_SECRET, drafts when due and tells managers (never publishes)', async () => {
  const fake = fakeAnthropic();
  const { A, rpcAs } = await server({}, fake);
  try {
    const mgr = await rpcAs('usr_mgr@test.local');
    const nowD = NOW; // a Wednesday, 12:00
    await mgr('schedulePlan.settings.save', { auto: { enabled: true, dow: nowD.getDay(), time: '09:00' } });
    const no = await fetch(`${A.base}/api/cron/schedule-draft`);
    assert.equal(no.status, 401);
    const wrong = await fetch(`${A.base}/api/cron/schedule-draft`, { headers: { Authorization: 'Bearer nope' } });
    assert.equal(wrong.status, 401);
    fake.reply((params) => planFrom(params));
    const ok = await fetch(`${A.base}/api/cron/schedule-draft`, { headers: { Authorization: 'Bearer cron-test-secret' } });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.result.weekStart, WEEK);
    assert.ok(body.result.runId);
    await A.db.sync();
    assert.equal(A.db.store.list('shifts', (s) => s.planRunId).length, 0, 'a preview only: nothing scheduled, nothing published');
    const notes = A.db.store.list('notifications', (n) => n.kind === 'aiDraft');
    assert.deepEqual(notes.map((n) => n.userId).sort(), ['usr_mgr', 'usr_owner']);
    assert.match(notes[0].i18n.en, /ready to review/);
    const again = await (await fetch(`${A.base}/api/cron/schedule-draft`, { headers: { Authorization: 'Bearer cron-test-secret' } })).json();
    assert.equal(again.result.skipped, 'done', 'once per week');
    const run = A.db.store.get('schedulePlanRuns', body.result.runId);
    assert.equal(run.status, 'preview');
    assert.equal(run.auto, true);
  } finally { await A.close(); }
});

test('cost estimate for about 75 staff is in the cents-to-dollar range on the planning model', () => {
  const staff = Array.from({ length: 75 }, (_, i) => ({ id: `p${i + 1}`, name: `Person ${i + 1}`, pos: [['j1', 'Dining', 'Dining', 3, 15]], avail: { Mo: 'open-close', Fr: 'OFF' }, recentWeeklyHours: 28, usualDays: 'Tu,We,Fr' }));
  const slots = Array.from({ length: 140 }, (_, i) => ({ id: `s${i + 1}`, date: '2026-10-05', day: 'Mo', room: 'Dining', job: 'j1', daypart: 'Dinner', start: '16:00', end: 'close', need: 2 }));
  const e = estimateRun({ week: {}, staff, slots, positions: [], events: [], rules: [], lastWeek: [] }, DEFAULT_PLAN_MODEL);
  assert.ok(e.usd > 0.1 && e.usd < 2, `estimate ${e.usd}`);
});
