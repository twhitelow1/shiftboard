// AI-drafted weekly schedules: the week's plan inputs, the scheduling rules, the drafts (previews), applying them as
// unpublished shifts, and undo. Managers only: the scheduleDraft role feature (core/role-features.js), checked here
// and not per RPC, so the Roles & features parity test holds. New RPCs and collections only: no existing answer changes.
//
//   schedulePlan.inputs.get    { weekStart }      the slots (pars) with where each came from, notes, forecast, events,
//                                                 rules, the drafting settings and the week's runs
//   schedulePlan.inputs.save   { weekStart, overrides: { slotKey: { count, start? } | null }, notes?, saveAsDefault? }
//   schedulePlan.rules.get     {}                 the rules with what was understood
//   schedulePlan.rules.save    { rules: [{ id?, text }] }  reads each new or changed text (server/schedule-ai/ reads it
//                                                 with the AI first and hands the structure in; without it, the parser)
//   schedulePlan.rules.confirm { id, confirmed }  the manager's "Yes, that's it"
//   schedulePlan.settings.save { minRestHours?, draftCapUsd?, auto?: { enabled, dow, time } }
//   schedulePlan.draft         { weekStart, instruction?, drafts?: 'keep' | 'replace' }  rule-based here; the AI draft
//                                                 is server/schedule-ai/ (it calls planner.package, the model, planner.finish)
//   schedulePlan.preview.get   { runId }          a run's preview (people × days, reasons, gaps, rule results, cost)
//   schedulePlan.apply         { runId, drafts?: 'keep' | 'replace' }  unpublished shifts tagged planRunId (never published,
//                                                 never touching a published shift)
//   schedulePlan.discard       { runId }          schedulePlan.undo { runId }: deletes that run's still-unpublished shifts
//   schedulePlan.runs.list     { weekStart }      the week's runs (the schedule's banner)
//   schedulePlan.status        {}                 the latest draft that's ready to review (the phone app's notice)
//
// Collections: schedulePlan (docs 'config', 'defaults', 'week:<weekStart>') and schedulePlanRuns (one per draft).
// Shifts it makes carry planRunId (new optional field). The schedule log gets via 'ai_draft' entries.
import { uid } from './store.js';
import { addDays, dow, range, toMin, weekStart as weekOf } from './time.js';
import { hoursOf } from './forecast.js';
import { roleAllows, effectiveFeatures, ROLE_OFF } from './role-features.js';
import { holdsIn, areaForRoom, entryRooms } from './layout.js';
import { sameArea } from './areas.js';
import { clockEntries } from './clock.js';
import { entryHours } from './labor.js';
import { availabilityOn } from './availability.js';
import { canManageSchedule } from './roles.js';
import { buildSlots, shiftFillsSlot, daypartsOf, roomNamesOf, PLAN_COL, RUN_COL, weekDocId, slotKey, parseKey } from './schedule-plan-inputs.js';
import { makeChecker, validateAndRepair, primaryIn } from './schedule-plan-validate.js';
import { cleanStructured, parseRuleText, describeRule, MAX_RULES, RULE_TEXT_MAX, covers } from './schedule-plan-rules.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DEFAULT_REST_HOURS = 8;
export const MAX_RUNS = 30;
const DOW2 = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const text = (v, max) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);
const round1 = (n) => Math.round(n * 10) / 10;

/** A scratch layer over any store (an OverlayStore inside a request): the preview's shifts, never saved. */
class Scratch {
  constructor(base) { this.base = base; this.m = new Map(); }
  get dirty() { return false; }
  _c(n) { let c = this.m.get(n); if (!c) this.m.set(n, (c = new Map())); return c; }
  list(n, f) {
    const c = this.m.get(n);
    const out = this.base.list(n).filter((d) => !c?.has(d.id)).concat(c ? [...c.values()].filter(Boolean) : []);
    return f ? out.filter(f) : out;
  }
  get(n, id) { const c = this.m.get(n); return c?.has(id) ? (c.get(id) ? { ...c.get(id) } : null) : this.base.get(n, id); }
  insert(n, d) { const doc = { ...d, id: d.id || uid(n.slice(0, 3)) }; this._c(n).set(doc.id, doc); return { ...doc }; }
  update(n, id, p) { const cur = this.get(n, id); if (!cur) return null; const doc = { ...cur, ...p, id }; this._c(n).set(id, doc); return { ...doc }; }
  remove(n, id) { this._c(n).set(id, null); return true; }
  transaction(fn) { return fn(); }
}

/**
 * deps: { store, settings, fail, needMgr, now, today, layouts, notify, slog, api, planFeatures, serviceFor(store) → a
 * createService on that store with the same options, langOf, planInput (server/schedule-ai/: { proposal, meta } for an
 * AI draft, { parsed } for rules it read) }.
 */
export function schedulePlanApi({ store, settings, fail, needMgr, now, today, layouts, slog, api, planFeatures = null, serviceFor, langOf, planInput = null }) {
  const canDraft = (a) => !!a && canManageSchedule(a) && roleAllows(a, settings()).scheduleDraft !== false;
  const needDraft = (a) => { needMgr(a); if (!canDraft(a)) fail(403, ROLE_OFF); };
  const needWeek = (ws) => { if (!DATE.test(String(ws || ''))) fail(400, 'Pick a week'); };
  const seesCost = (a) => effectiveFeatures(a, { settings: settings(), plan: planFeatures }).forecast === true;
  const seesRatings = (a) => roleAllows(a, settings()).ratingsView === true;
  const jobsMap = () => Object.fromEntries(store.list('jobCodes').map((j) => [j.id, j]));
  const stamp = () => now().toISOString();
  const lang = (a) => (langOf ? langOf(a) : 'en');

  // ---------- stored docs ----------
  const config = () => {
    const c = store.get(PLAN_COL, 'config') || {};
    return { rules: Array.isArray(c.rules) ? c.rules : [], minRestHours: Number.isFinite(Number(c.minRestHours)) ? Number(c.minRestHours) : DEFAULT_REST_HOURS,
      draftCapUsd: c.draftCapUsd == null || c.draftCapUsd === '' ? null : Number(c.draftCapUsd), auto: { enabled: false, dow: 4, time: '10:00', by: null, ...(c.auto || {}) }, lastAuto: c.lastAuto || null };
  };
  const putDoc = (id, patch) => (store.get(PLAN_COL, id) ? store.update(PLAN_COL, id, patch) : store.insert(PLAN_COL, { id, ...patch }));
  const confirmedRules = () => config().rules.filter((r) => r.status === 'understood' && r.confirmed !== false && r.structured).map((r) => ({ id: r.id, ...r.structured }));

  const nameOf = (id) => store.get('users', id)?.name || '';
  const jobName = (id) => store.get('jobCodes', id)?.name || '';
  const ruleView = (r, l) => ({ id: r.id, text: r.text, status: r.status, confirmed: r.confirmed !== false && r.status === 'understood' ? !!r.confirmed : false, structured: r.structured || null,
    understood: r.structured ? describeRule(r.structured, { lang: l, name: nameOf, job: jobName }) : '', question: r.question || '', parsedBy: r.parsedBy || '', at: r.at || null });

  // ---------- the week ----------
  function forecastFor(actor, ws) {
    if (!seesCost(actor)) return null;
    try { return api['forecast.week'](actor, { weekStart: ws }); } catch { return null; }
  }
  /** Shifts that stay when drafting: the week ± 7 days, minus the drafts a "replace my drafts" removes. */
  const replaceable = (actor, s) => !s.published && (s.planRunId || s.createdBy === actor.id);
  function context(actor, ws, { drafts = 'keep' } = {}) {
    needWeek(ws);
    const st = settings();
    const layout = layouts.current();
    const cfg = config();
    const rules = confirmedRules();
    const fc = forecastFor(actor, ws);
    const slots = buildSlots({ store, settings: st, layout, weekStart: ws, forecast: fc, rules, defaults: store.get(PLAN_COL, 'defaults') || {}, week: store.get(PLAN_COL, weekDocId(ws)) || {}, today: today() });
    const all = store.list('shifts', (s) => s.date >= addDays(ws, -7) && s.date <= addDays(ws, 13));
    const existing = all.filter((s) => s.userId && !(drafts === 'replace' && s.date >= ws && s.date <= addDays(ws, 6) && replaceable(actor, s)));
    const jobs = jobsMap();
    const dps = daypartsOf(st);
    // What the shifts that stay already fill, one shift per slot.
    const used = new Set();
    for (const slot of slots) {
      slot.filled = 0;
      for (const s of existing) {
        if (slot.filled >= slot.count) break;
        if (used.has(s.id) || !shiftFillsSlot(s, slot, { dayparts: dps, jobs })) continue;
        used.add(s.id); slot.filled++;
      }
      slot.need = Math.max(0, slot.count - slot.filled);
    }
    const checker = makeChecker({ store, settings: st, weekStart: ws, rules, minRestHours: cfg.minRestHours, existing, jobs });
    return { st, layout, cfg, rules, fc, slots, existing, jobs, dps, checker, ws };
  }

  /** Recent hours (clock, else published shifts) and usual weekdays over the 4 weeks before the week. */
  function history(ws) {
    const from = addDays(ws, -28), to = addDays(ws, -1);
    const st = settings();
    const hours = new Map(), days = new Map();
    let clocked = false;
    try {
      const { entries } = clockEntries(store, st, (t) => t.date >= from && t.date <= to && t.userId);
      for (const e of entries || []) { clocked = true; hours.set(e.userId, (hours.get(e.userId) || 0) + entryHours(e)); }
    } catch { /* no clock data */ }
    for (const s of store.list('shifts', (x) => x.date >= from && x.date <= to && x.userId && x.published)) {
      if (!clocked) hours.set(s.userId, (hours.get(s.userId) || 0) + hoursOf(s, st));
      const m = days.get(s.userId) || new Map();
      m.set(dow(s.date), (m.get(dow(s.date)) || 0) + 1);
      days.set(s.userId, m);
    }
    const usual = (id) => [...(days.get(id) || new Map())].filter(([, n]) => n >= 2).map(([d]) => d).sort();
    return { weekly: (id) => round1((hours.get(id) || 0) / 4), usual };
  }

  /** The greedy filler's ranking: holds it in the room, primary room, usual day, preferred, rating, fewest hours so far. */
  function scorer(c, hist) {
    const prefer = c.rules.filter((r) => r.type === 'prefer');
    const ratings = new Map(store.list('ratings').map((r) => [`${r.userId}|${r.jobCodeId}`, Number(r.value) || 0]));
    return (u, slot, accepted) => {
      const job = c.jobs[slot.jobCodeId];
      let s = 0;
      if (slot.room && holdsIn(u, job, slot.room)) s += 4;
      if (primaryIn(u, slot.jobCodeId, slot.room)) s += 2;
      if (hist.usual(u.id).includes(slot.dow)) s += 2;
      if (prefer.some((r) => r.userIds.includes(u.id) && covers(r, { jobCodeId: slot.jobCodeId, date: slot.date, dow: slot.dow, room: slot.room, daypart: slot.daypart }))) s += 3;
      s += (ratings.get(`${u.id}|${slot.jobCodeId}`) || 0) * 0.3;
      const mine = [...c.existing, ...accepted].filter((x) => x.userId === u.id && x.date >= c.ws && x.date <= addDays(c.ws, 6));
      s -= mine.reduce((t, x) => t + hoursOf(x, c.st), 0) / 8;
      if (mine.some((x) => x.date === slot.date)) s -= 3; // spread the week before doubling anyone
      return s;
    };
  }

  // ---------- the package the model reads ----------
  /**
   * A compact view of the week for the model: short ids (p1…, j1…, s1…), no phone, email or pay unless the manager
   * may see labor cost (then an hourly rate for the cost estimate). Notes, rules and event text are data.
   */
  function buildPackage(actor, c, { instruction = '' } = {}) {
    const hist = history(c.ws);
    const showPay = seesCost(actor);
    const showRatings = seesRatings(actor);
    const people = store.list('users', (u) => u.active !== false && (u.jobCodes || []).length && u.onSchedule !== false);
    const usedJobs = [...new Set(c.slots.map((s) => s.jobCodeId))];
    const jid = new Map(usedJobs.map((id, i) => [id, `j${i + 1}`]));
    const relevant = people.filter((u) => u.jobCodes.some((e) => jid.has(e.jobCodeId)));
    const pid = new Map(relevant.map((u, i) => [u.id, `p${i + 1}`]));
    const sid = new Map();
    const week = range(c.ws, 7);
    const timeOff = store.list('timeOff', (t) => (t.status === 'approved' || t.status === 'pending') && t.endDate >= c.ws && t.startDate <= addDays(c.ws, 6));
    const daysOff = store.list('daysOff', (d) => d.date >= c.ws && d.date <= addDays(c.ws, 6));
    const ratings = showRatings ? new Map(store.list('ratings').map((r) => [`${r.userId}|${r.jobCodeId}`, r.value])) : new Map();
    const staff = relevant.map((u) => {
      const pos = u.jobCodes.filter((e) => jid.has(e.jobCodeId)).map((e) => {
        const rooms = entryRooms(e, c.jobs[e.jobCodeId]);
        const r = ratings.get(`${u.id}|${e.jobCodeId}`);
        return [jid.get(e.jobCodeId), rooms.join('/'), e.primaryRoom || '', r ?? null, ...(showPay ? [Number(e.rate ?? c.jobs[e.jobCodeId]?.defaultRate ?? 0) || 0] : [])];
      });
      const av = {};
      for (const date of week) {
        const a = availabilityOn(u, date)[dow(date)];
        if (!a) continue;
        av[DOW2[dow(date)]] = a.available === false ? (a.standing ? 'OFF(standing request)' : 'OFF') : `${a.from || 'open'}-${a.to || 'close'}`;
      }
      const sched = c.existing.filter((s) => s.userId === u.id && s.date >= c.ws && s.date <= addDays(c.ws, 6));
      const out = { id: pid.get(u.id), name: u.name, pos };
      if (Object.keys(av).length) out.avail = av;
      const to = timeOff.filter((t) => t.userId === u.id).map((t) => `${t.startDate}${t.endDate !== t.startDate ? `..${t.endDate}` : ''} ${t.status}`);
      if (to.length) out.timeOff = to;
      const doff = daysOff.filter((d) => d.userId === u.id).map((d) => d.date);
      if (doff.length) out.daysOff = doff;
      if (u.maxHours) out.maxHours = Number(u.maxHours);
      if (u.maxDays) out.maxDays = Number(u.maxDays);
      if (sched.length) out.scheduled = sched.map((s) => `${s.date} ${s.start}-${s.end || 'close'}${s.published ? ' published' : ''}`);
      const rec = hist.weekly(u.id);
      if (rec) out.recentWeeklyHours = rec;
      const usual = hist.usual(u.id);
      if (usual.length) out.usualDays = usual.map((d) => DOW2[d]).join(',');
      return out;
    });
    const slots = c.slots.filter((s) => s.need > 0).map((s, i) => {
      const id = `s${i + 1}`;
      sid.set(id, s.key);
      return { id, date: s.date, day: DOW2[s.dow], room: s.room, job: jid.get(s.jobCodeId), daypart: s.daypart, start: s.start, end: s.end || 'close', need: s.need,
        ...(s.eventId ? { event: store.get('events', s.eventId)?.name || 'event' } : {}) };
    });
    const events = store.list('events', (e) => e.date >= c.ws && e.date <= addDays(c.ws, 6) && e.status !== 'cancelled')
      .map((e) => ({ date: e.date, name: text(e.name, 80), start: e.start || '', end: e.end || '', room: e.room || '', guests: Number(e.guestCount) || 0 }));
    const fc = c.fc ? c.fc.days.map((d) => ({ date: d.date, covers: d.totalCovers, sales: d.totalSales })) : null;
    const lastWeek = store.list('shifts', (s) => s.date >= addDays(c.ws, -7) && s.date < c.ws && s.userId && pid.has(s.userId))
      .map((s) => `${pid.get(s.userId)} ${DOW2[dow(s.date)]} ${jid.get(s.jobCodeId) || '?'} ${s.start}-${s.end || 'close'}`);
    const wk = store.get(PLAN_COL, weekDocId(c.ws)) || {};
    const pkg = {
      week: { start: c.ws, days: week, dayparts: c.dps.map((d) => `${d.name} ${d.start}-${d.end || 'close'}`), hours: week.map((d) => { const h = c.st.hours?.[dow(d)]; return h ? `${DOW2[dow(d)]} ${h.open}-${h.close}` : `${DOW2[dow(d)]} closed`; }),
        closed: (c.st.closedDays || []).map((d) => DOW2[d]), overtimeAfterHours: Number(c.st.overtimeHours) || null, minRestHoursBetweenDays: c.cfg.minRestHours },
      positions: usedJobs.map((id) => [jid.get(id), c.jobs[id]?.name || '']),
      staff, slots, events, forecast: fc, targetLaborPct: c.fc ? c.st.targetLaborPct : null,
      rules: c.rules.map((r) => ({ id: r.id, rule: describeRule(r, { lang: 'en', name: (id) => (pid.get(id) ? `${nameOf(id)} (${pid.get(id)})` : nameOf(id)), job: (id) => jid.get(id) || jobName(id) }), hard: r.hard })),
      managerNotes: text(wk.notes, 2000), lastWeek, instruction: text(instruction, 500),
    };
    return { pkg, maps: { pid: Object.fromEntries([...pid].map(([a, b]) => [b, a])), sid: Object.fromEntries(sid) }, counts: { staff: staff.length, slots: slots.length, need: slots.reduce((t, s) => t + s.need, 0) } };
  }

  // ---------- previews ----------
  const runs = (ws) => store.list(RUN_COL, (r) => !ws || r.weekStart === ws).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const rateOf = (userId, jobCodeId) => {
    const u = store.get('users', userId);
    const own = u?.jobCodes?.find((j) => j.jobCodeId === jobCodeId)?.rate;
    return Number(own ?? store.get('jobCodes', jobCodeId)?.defaultRate ?? 0) || 0;
  };

  /** Skill-mix results with the proposals in place, and swaps from the existing suggestion logic for failing rules. */
  function skillMix(actor, c, accepted) {
    if (!seesRatings(actor) || !serviceFor) return { failing: [], swaps: 0 };
    const temp = new Map();
    const layer = new Scratch(store);
    const put = () => { for (const a of accepted) { const id = temp.get(a) || `tmp_${temp.size + 1}`; temp.set(a, id); layer._c('shifts').set(id, { id, date: a.date, start: a.start, end: a.end, jobCodeId: a.jobCodeId, userId: a.userId, area: areaForRoom(a.room, c.jobs[a.jobCodeId], c.st), published: false, eventId: a.eventId || null, staffingLineId: a.staffingLineId || null, tag: a.tag || '', notes: '', breakMin: 0 }); } };
    put();
    let svc;
    try { svc = serviceFor(layer); } catch { return { failing: [], swaps: 0 }; }
    const week = () => { try { return svc.call(actor, 'skillMix.week', { weekStart: c.ws }); } catch { return null; } };
    let res = week();
    let swaps = 0;
    for (const d of res?.days || []) {
      for (const r of d.results.filter((x) => x.status === 'fail')) {
        let sug;
        try { sug = svc.call(actor, 'skillMix.suggestions.list', { date: d.date, ruleId: r.ruleId || r.id }); } catch { continue; }
        for (const cand of sug?.candidates || []) {
          if (!cand.swap) continue;
          const target = accepted.find((a) => temp.get(a) === cand.swap.shiftId);
          if (!target) continue;
          const moved = { ...target, userId: cand.userId };
          const chk = c.checker.check(moved, accepted.filter((a) => a !== target));
          if (chk.hard.length) continue;
          target.userId = cand.userId; target.by = 'skill_mix'; target.soft = chk.soft;
          target.reason = target.reason ? `${target.reason} · skill mix` : 'skill mix';
          swaps++;
          put();
          break;
        }
      }
    }
    if (swaps) res = week();
    const failing = (res?.days || []).flatMap((d) => d.results.filter((x) => x.status === 'fail').map((x) => ({ date: d.date, ruleId: x.ruleId, have: x.have, need: x.need })));
    return { failing, swaps, rules: (res?.rules || []).map((r) => ({ id: r.id, jobCodeId: r.jobCodeId, type: r.type, count: r.count, rating: r.rating, avg: r.avg })) };
  }

  /** Validate + repair a proposal (or none: the rule-based draft) and store the run. */
  function finish(actor, { weekStart: ws, proposal = null, meta = {}, instruction = '', drafts = 'keep' }) {
    needDraft(actor);
    const c = context(actor, ws, { drafts });
    const props = [];
    const pmap = proposal?.maps?.pid || {}, smap = proposal?.maps?.sid || {};
    for (const a of proposal?.assignments || []) {
      const userId = pmap[a.person] || null, key = smap[a.slot] || null;
      props.push({ slotKey: key, userId, start: TIME.test(a.start || '') ? a.start : '', end: TIME.test(a.end || '') ? a.end : '', tag: a.tag || '', reason: a.reason || '', by: 'ai' });
    }
    const hist = history(ws);
    const result = validateAndRepair({ proposals: props.filter((p) => p.slotKey && p.userId), slots: c.slots, checker: c.checker, fill: true, score: scorer(c, hist) });
    for (const p of props.filter((x) => !x.slotKey || !x.userId)) result.dropped.push({ ...p, codes: [p.slotKey ? 'unknown_person' : 'unknown_slot'] });
    const mix = skillMix(actor, c, result.accepted);
    const at = stamp();
    const dayNotes = {};
    for (const d of proposal?.days || []) if (DATE.test(d.date || '')) dayNotes[d.date] = text(d.summary, 400);
    const aiGaps = {};
    for (const g of proposal?.gaps || []) { const k = smap[g.slot]; if (k) aiGaps[k] = text(g.why, 200); }
    const run = store.insert(RUN_COL, {
      id: uid('plr'), weekStart: ws, status: 'preview', mode: proposal ? 'ai' : 'rules', createdAt: at, by: actor.id, instruction: text(instruction, 500), drafts: drafts === 'replace' ? 'replace' : 'keep',
      assignments: result.accepted.map(({ soft, ...a }) => ({ ...a, soft: [...new Set((soft || []).map((x) => (x.ruleId ? `rule:${x.ruleId}` : x.code)))] })),
      dropped: result.dropped.map((d) => ({ slotKey: d.slotKey || null, userId: d.userId || null, date: d.date || null, start: d.start || '', reason: d.reason || '', codes: d.codes })),
      gaps: result.gaps.map((g) => ({ ...g, why: aiGaps[g.slotKey] || '' })), bent: result.bent, skillMix: mix, dayNotes, summary: text(proposal?.summary, 600),
      ai: meta && Object.keys(meta).length ? { model: meta.model || '', costUsd: meta.costUsd || 0, estimateUsd: meta.estimateUsd || 0, chunks: meta.chunks || 1, fallbackFrom: meta.fallbackFrom || '' } : null,
      fallbackReason: meta?.fallbackReason || '', auto: !!meta?.auto,
    });
    // Keep the newest runs; older previews nobody applied go.
    const old = runs().filter((r) => r.status !== 'applied').slice(MAX_RUNS);
    for (const r of old) store.remove(RUN_COL, r.id);
    return preview(actor, run.id);
  }

  function preview(actor, runId) {
    needDraft(actor);
    const run = store.get(RUN_COL, String(runId || ''));
    if (!run) fail(404, 'That draft is gone. Generate a new one.');
    const st = settings();
    const cost = seesCost(actor);
    const jobs = jobsMap();
    const ws = run.weekStart;
    const kept = store.list('shifts', (s) => s.date >= ws && s.date <= addDays(ws, 6) && s.userId && !(run.drafts === 'replace' && replaceable(actor, s)) && !(run.status === 'applied' && s.planRunId === run.id));
    const proposed = run.status === 'undone' || run.status === 'discarded' ? [] : run.assignments;
    const hours = (list) => list.reduce((t, s) => t + hoursOf({ ...s, end: s.end || null }, st), 0);
    const people = new Map();
    for (const a of proposed) {
      const p = people.get(a.userId) || { userId: a.userId, name: nameOf(a.userId), hours: 0, keptHours: 0, shifts: [] };
      p.shifts.push(a); people.set(a.userId, p);
    }
    for (const p of people.values()) { p.hours = round1(hours(p.shifts)); p.keptHours = round1(hours(kept.filter((s) => s.userId === p.userId))); }
    const fc = cost ? forecastFor(actor, ws) : null;
    const totals = { proposedHours: round1(hours(proposed)), keptHours: round1(hours(kept)), shifts: proposed.length, gaps: run.gaps.reduce((t, g) => t + g.missing, 0) };
    if (cost) {
      totals.proposedCost = Math.round(proposed.reduce((t, a) => t + hoursOf({ ...a, end: a.end || null }, st) * rateOf(a.userId, a.jobCodeId), 0));
      totals.keptCost = Math.round(kept.reduce((t, s) => t + hoursOf(s, st) * rateOf(s.userId, s.jobCodeId), 0));
      totals.sales = fc ? fc.totals.sales : null;
      totals.laborPct = fc && fc.totals.sales ? round1(((totals.proposedCost + totals.keptCost) / fc.totals.sales) * 100) : null;
      totals.targetLaborPct = st.targetLaborPct;
    }
    const l = lang(actor);
    const ruleText = Object.fromEntries(config().rules.filter((r) => r.structured).map((r) => [r.id, describeRule(r.structured, { lang: l, name: nameOf, job: jobName })]));
    return {
      id: run.id, weekStart: ws, status: run.status, mode: run.mode, createdAt: run.createdAt, by: nameOf(run.by), instruction: run.instruction, drafts: run.drafts,
      days: range(ws, 7), dayNotes: run.dayNotes || {}, summary: run.summary || '', fallbackReason: run.fallbackReason || '', auto: !!run.auto,
      ai: run.ai ? { model: run.ai.model, costUsd: run.ai.costUsd, estimateUsd: run.ai.estimateUsd, fallbackFrom: run.ai.fallbackFrom || '' } : null,
      people: [...people.values()].sort((a, b) => a.name.localeCompare(b.name)).map((p) => ({ ...p, shifts: p.shifts.map((a) => ({ date: a.date, start: a.start, end: a.end, jobCodeId: a.jobCodeId,
        position: jobs[a.jobCodeId]?.name || '', room: a.room, tag: a.tag, reason: a.reason, by: a.by, soft: a.soft || [], event: a.eventId ? store.get('events', a.eventId)?.name || '' : '' })) })),
      gaps: run.gaps.map((g) => ({ ...g, position: jobs[g.jobCodeId]?.name || '' })),
      dropped: run.dropped.map((d) => ({ ...d, name: d.userId ? nameOf(d.userId) : '', ...(d.slotKey ? (() => { const k = parseKey(d.slotKey); return { room: k.room, position: jobs[k.jobCodeId]?.name || '', date: d.date || k.date }; })() : {}) })),
      bent: run.bent.map((b) => ({ ...b, name: nameOf(b.userId) })), rules: ruleText,
      skillMix: { failing: run.skillMix?.failing || [], swaps: run.skillMix?.swaps || 0, rules: run.skillMix?.rules || [] }, totals, canSeeCost: cost,
      applied: run.status === 'applied' ? { at: run.appliedAt, by: nameOf(run.appliedBy), count: (run.appliedShiftIds || []).length,
        stillDraft: store.list('shifts', (s) => s.planRunId === run.id && !s.published).length, published: store.list('shifts', (s) => s.planRunId === run.id && s.published).length } : null,
    };
  }

  function runSummary(r) {
    return { id: r.id, weekStart: r.weekStart, status: r.status, mode: r.mode, createdAt: r.createdAt, by: nameOf(r.by), auto: !!r.auto, shifts: (r.assignments || []).length,
      gaps: (r.gaps || []).reduce((t, g) => t + g.missing, 0),
      ...(r.status === 'applied' ? { appliedAt: r.appliedAt, stillDraft: store.list('shifts', (s) => s.planRunId === r.id && !s.published).length } : {}) };
  }

  // ---------- rules ----------
  function saveRules(actor, list, parsed = {}) {
    needDraft(actor);
    if (!Array.isArray(list)) fail(400, 'Send the rules');
    if (list.length > MAX_RULES) fail(400, 'Up to 40 rules');
    const cur = new Map(config().rules.map((r) => [r.id, r]));
    const people = store.list('users', (u) => u.active !== false).map((u) => ({ id: u.id, name: u.name }));
    const jobs = jobsMap();
    const st = settings();
    const ctx = { userExists: (id) => !!store.get('users', id), jobExists: (id) => !!jobs[id], rooms: roomNamesOf(layouts.current(), st), dayparts: daypartsOf(st).map((d) => d.name) };
    const at = stamp();
    const out = [];
    for (const item of list) {
      const t = text(item?.text, RULE_TEXT_MAX).replace(/\n+/g, ' ');
      if (!t) continue;
      const before = item?.id ? cur.get(String(item.id)) : null;
      if (before && before.text === t && !parsed[before.id]) { out.push(before); continue; }
      const id = before?.id || String(item?.id || '').replace(/[^a-z0-9_]/gi, '').slice(0, 40) || uid('srl');
      const p = parsed[id] || parsed[t] || null;
      let doc;
      if (p) {
        const structured = p.status === 'understood' ? cleanStructured(p.structured, ctx) : null;
        doc = structured ? { id, text: t, status: 'understood', structured, confirmed: false, question: '', parsedBy: 'ai', at }
          : { id, text: t, status: 'unclear', structured: null, confirmed: false, question: text(p.question, 240) || 'unclear', parsedBy: 'ai', at };
      } else {
        const r = parseRuleText(t, { people });
        const structured = r.status === 'understood' ? cleanStructured(r.structured, ctx) : null;
        doc = structured ? { id, text: t, status: 'understood', structured, confirmed: false, question: '', parsedBy: 'rules', at }
          : { id, text: t, status: 'unclear', structured: null, confirmed: false, question: r.question || 'unparsed', parsedBy: 'rules', at };
      }
      out.push(doc);
    }
    putDoc('config', { rules: out, updatedAt: at, updatedBy: actor.id });
    return { rules: out.map((r) => ruleView(r, lang(actor))) };
  }

  // ---------- auto-draft ----------
  /** Is the weekly auto-draft due now? { due, weekStart, actor } (the next week, once). */
  function autoDue() {
    const cfg = config();
    if (!cfg.auto.enabled || !cfg.auto.by) return { due: false };
    const actor = store.get('users', cfg.auto.by);
    if (!actor || actor.active === false || !canDraft(actor)) return { due: false, reason: 'no_actor' };
    const st = settings();
    const t = today();
    const nowD = now();
    const hhmm = `${String(nowD.getHours()).padStart(2, '0')}:${String(nowD.getMinutes()).padStart(2, '0')}`;
    if (dow(t) !== Number(cfg.auto.dow) || hhmm < String(cfg.auto.time || '00:00')) return { due: false };
    const ws = addDays(weekOf(t, st.weekStartDow), 7);
    if (cfg.lastAuto?.weekStart === ws) return { due: false, reason: 'done' };
    return { due: true, weekStart: ws, actor };
  }
  function autoDone(ws, runId) {
    putDoc('config', { lastAuto: { weekStart: ws, at: stamp(), runId } });
    const managers = store.list('users', (u) => u.active !== false && canDraft(u));
    const i18n = { en: 'Next week’s draft is ready to review', es: 'El borrador de la próxima semana está listo para revisar' };
    const st = settings();
    for (const u of managers) {
      const l = u.language === 'es' || u.language === 'en' ? u.language : st.language === 'es' ? 'es' : 'en';
      store.insert('notifications', { id: uid('ntf'), userId: u.id, text: i18n[l], i18n, link: `#/draft-ai/${ws}/${runId}`, read: false, at: stamp(), kind: 'aiDraft' });
    }
  }

  const planner = {
    canDraft, config, context, buildPackage, finish, preview, autoDue, autoDone, saveRules,
    /** For the AI draft: the package, after the permission check. */
    package(actor, { weekStart: ws, instruction = '', drafts = 'keep' } = {}) {
      needDraft(actor);
      const c = context(actor, ws, { drafts });
      return { ...buildPackage(actor, c, { instruction }), draftCapUsd: config().draftCapUsd };
    },
    /** Rule texts and the people/positions/rooms the AI may resolve them to (names and ids only). */
    ruleContext(actor) {
      needDraft(actor);
      const st = settings();
      return {
        people: store.list('users', (u) => u.active !== false && (u.jobCodes || []).length).map((u) => ({ id: u.id, name: u.name })),
        positions: store.list('jobCodes', (j) => !j.archived).map((j) => ({ id: j.id, name: j.name })),
        rooms: roomNamesOf(layouts.current(), st), dayparts: daypartsOf(st).map((d) => d.name), current: config().rules,
      };
    },
  };

  const methods = {
    'schedulePlan.inputs.get': (actor, { weekStart: ws } = {}) => {
      needDraft(actor);
      const c = context(actor, ws);
      const wk = store.get(PLAN_COL, weekDocId(ws)) || {};
      const cost = seesCost(actor);
      const l = lang(actor);
      const events = store.list('events', (e) => e.date >= ws && e.date <= addDays(ws, 6) && e.status !== 'cancelled').sort((a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || '')))
        .map((e) => ({ id: e.id, name: e.name, date: e.date, start: e.start || '', end: e.end || '', room: e.room || '', guests: Number(e.guestCount) || 0, status: e.status || '',
          staffing: (e.staffing || []).map((x) => ({ jobCodeId: x.jobCodeId, count: Number(x.count) || 0, start: x.start || '' })) }));
      return {
        weekStart: ws, days: range(ws, 7), dayparts: c.dps, rooms: roomNamesOf(c.layout, c.st),
        positions: store.list('jobCodes', (j) => !j.archived).map((j) => ({ id: j.id, name: j.name, short: j.short || '', color: j.color || '' })),
        slots: c.slots.map(({ key, date, room, jobCodeId, daypart, start, end, count, base, forecast, default: def, override, sources, eventId, filled, need }) =>
          ({ key, date, room, jobCodeId, daypart, start, end, count, base, forecast, default: def, override, sources, eventId, filled, need })),
        notes: wk.notes || '', events,
        forecast: cost && c.fc ? { days: c.fc.days.map((d) => ({ date: d.date, covers: d.totalCovers, sales: d.totalSales, laborCost: d.laborCost, closed: !!d.closed })), totals: c.fc.totals, targetLaborPct: c.st.targetLaborPct } : null,
        rules: c.cfg.rules.map((r) => ruleView(r, l)),
        settings: { minRestHours: c.cfg.minRestHours, draftCapUsd: c.cfg.draftCapUsd, auto: { enabled: !!c.cfg.auto.enabled, dow: c.cfg.auto.dow, time: c.cfg.auto.time } },
        canSeeCost: cost, closedDays: c.st.closedDays || [], runs: runs(ws).slice(0, 10).map(runSummary),
      };
    },
    'schedulePlan.inputs.save': (actor, { weekStart: ws, overrides = {}, notes, saveAsDefault = false } = {}) => {
      needDraft(actor);
      needWeek(ws);
      if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) fail(400, 'Send the pars');
      const jobs = jobsMap();
      const days = range(ws, 7);
      const cur = store.get(PLAN_COL, weekDocId(ws)) || {};
      const next = { ...(cur.overrides || {}) };
      let n = 0;
      for (const [k, v] of Object.entries(overrides)) {
        if (++n > 2000) fail(400, 'Too many pars at once');
        const p = parseKey(k);
        if (!days.includes(p.date) || !jobs[p.jobCodeId]) fail(400, 'That par isn’t in this week');
        if (v == null) { delete next[k]; continue; }
        const count = Number(v.count);
        if (!Number.isInteger(count) || count < 0 || count > 99) fail(400, 'A par is a whole number from 0 to 99');
        if (v.start && !TIME.test(String(v.start))) fail(400, 'Pick a time like 17:00');
        next[k] = { count, ...(v.start ? { start: String(v.start) } : {}) };
      }
      const at = stamp();
      putDoc(weekDocId(ws), { weekStart: ws, overrides: next, ...(notes !== undefined ? { notes: text(notes, 2000) } : {}), updatedAt: at, updatedBy: actor.id });
      if (saveAsDefault) {
        // This week's pars (every slot as it now stands, events aside) become the defaults for those weekdays.
        const c = context(actor, ws);
        const pars = {};
        for (const s of c.slots) if (!s.eventId) pars[[s.dow, s.room, s.jobCodeId, s.daypart].join('|')] = { count: s.count, ...(s.start ? { start: s.start } : {}) };
        putDoc('defaults', { pars, updatedAt: at, updatedBy: actor.id, fromWeek: ws });
      }
      return methods['schedulePlan.inputs.get'](actor, { weekStart: ws });
    },
    'schedulePlan.rules.get': (actor) => {
      needDraft(actor);
      const c = config();
      return { rules: c.rules.map((r) => ruleView(r, lang(actor))), settings: { minRestHours: c.minRestHours, draftCapUsd: c.draftCapUsd, auto: { enabled: !!c.auto.enabled, dow: c.auto.dow, time: c.auto.time } } };
    },
    'schedulePlan.rules.save': (actor, { rules } = {}) => saveRules(actor, rules, planInput?.parsed || {}),
    'schedulePlan.rules.confirm': (actor, { id, confirmed = true } = {}) => {
      needDraft(actor);
      const list = config().rules;
      const r = list.find((x) => x.id === id);
      if (!r) fail(404, 'Rule not found');
      if (r.status !== 'understood') fail(400, 'Rewrite this rule so it can be understood first');
      putDoc('config', { rules: list.map((x) => (x.id === id ? { ...x, confirmed: !!confirmed } : x)), updatedAt: stamp(), updatedBy: actor.id });
      return { rules: config().rules.map((x) => ruleView(x, lang(actor))) };
    },
    'schedulePlan.settings.save': (actor, { minRestHours, draftCapUsd, auto } = {}) => {
      needDraft(actor);
      const patch = { updatedAt: stamp(), updatedBy: actor.id };
      if (minRestHours !== undefined) {
        const h = Number(minRestHours);
        if (!Number.isFinite(h) || h < 0 || h > 24) fail(400, 'Rest between shifts is 0 to 24 hours');
        patch.minRestHours = h;
      }
      if (draftCapUsd !== undefined) {
        if (draftCapUsd === null || draftCapUsd === '') patch.draftCapUsd = null;
        else { const v = Number(draftCapUsd); if (!Number.isFinite(v) || v < 0 || v > 10000) fail(400, 'The drafting cap is a dollar amount'); patch.draftCapUsd = v; }
      }
      if (auto !== undefined) {
        const enabled = !!auto?.enabled;
        const d = Number(auto?.dow ?? 4);
        const time = String(auto?.time || '10:00');
        if (!Number.isInteger(d) || d < 0 || d > 6 || !TIME.test(time)) fail(400, 'Pick a day and a time');
        patch.auto = { enabled, dow: d, time, by: enabled ? actor.id : null };
      }
      putDoc('config', patch);
      const c = config();
      return { minRestHours: c.minRestHours, draftCapUsd: c.draftCapUsd, auto: { enabled: !!c.auto.enabled, dow: c.auto.dow, time: c.auto.time } };
    },
    // The rule-based draft (no AI). server/schedule-ai/ answers this method itself when the AI is asked for.
    'schedulePlan.draft': (actor, { weekStart: ws, instruction = '', drafts = 'keep' } = {}) => finish(actor, { weekStart: ws, proposal: planInput?.proposal || null, meta: planInput?.meta || {}, instruction, drafts }),
    'schedulePlan.preview.get': (actor, { runId } = {}) => preview(actor, runId),
    'schedulePlan.apply': (actor, { runId, drafts } = {}) => {
      needDraft(actor);
      const run = store.get(RUN_COL, String(runId || ''));
      if (!run) fail(404, 'That draft is gone. Generate a new one.');
      if (run.status !== 'preview') fail(400, run.status === 'applied' ? 'This draft was already applied' : 'This draft was discarded. Generate a new one.');
      const mode = (drafts || run.drafts) === 'replace' ? 'replace' : 'keep';
      const ws = run.weekStart;
      let removed = 0;
      if (mode === 'replace') {
        for (const s of store.list('shifts', (x) => x.date >= ws && x.date <= addDays(ws, 6) && replaceable(actor, x))) {
          store.remove('shifts', s.id); removed++;
          slog(actor, 'shift.delete', { shift: s, via: 'ai_draft', extra: { planRunId: run.id, replacedBy: run.id } });
        }
      }
      // Check again against the schedule as it is now (someone may have changed it since the preview).
      const c = context(actor, ws, { drafts: 'keep' });
      const checked = validateAndRepair({ proposals: run.assignments.map((a) => ({ ...a })), slots: c.slots.map((s) => ({ ...s, need: s.need + 0 })), checker: c.checker, fill: false });
      const at = stamp();
      const created = [];
      for (const a of checked.accepted) {
        const s = store.insert('shifts', { id: uid('shf'), date: a.date, start: a.start, end: a.end || null, jobCodeId: a.jobCodeId, userId: a.userId, area: areaForRoom(a.room, c.jobs[a.jobCodeId], c.st),
          tag: a.tag || '', notes: '', breakMin: 0, eventId: a.eventId || null, staffingLineId: a.staffingLineId || null, published: false, planRunId: run.id, createdAt: at, createdBy: actor.id });
        created.push(s);
        slog(actor, 'shift.create', { shift: s, via: 'ai_draft', extra: { published: false, planRunId: run.id } });
      }
      store.update(RUN_COL, run.id, { status: 'applied', appliedAt: at, appliedBy: actor.id, appliedShiftIds: created.map((s) => s.id), drafts: mode, skippedOnApply: checked.dropped.length });
      slog(actor, 'aiDraft.apply', { kind: 'week', id: run.id, weekStart: ws, date: ws, via: 'ai_draft', extra: { planRunId: run.id, count: created.length, removed, mode, skipped: checked.dropped.length } });
      return { runId: run.id, created: created.length, removed, skipped: checked.dropped.length, preview: preview(actor, run.id) };
    },
    'schedulePlan.discard': (actor, { runId } = {}) => {
      needDraft(actor);
      const run = store.get(RUN_COL, String(runId || ''));
      if (!run) fail(404, 'That draft is gone. Generate a new one.');
      if (run.status !== 'preview') fail(400, 'Only a draft that wasn’t applied can be discarded');
      store.update(RUN_COL, run.id, { status: 'discarded', discardedAt: stamp(), discardedBy: actor.id });
      return { ok: true };
    },
    'schedulePlan.undo': (actor, { runId } = {}) => {
      needDraft(actor);
      const run = store.get(RUN_COL, String(runId || ''));
      if (!run) fail(404, 'That draft is gone. Generate a new one.');
      if (run.status !== 'applied') fail(400, 'Only an applied draft can be undone');
      let removed = 0;
      for (const s of store.list('shifts', (x) => x.planRunId === run.id && !x.published)) {
        store.remove('shifts', s.id); removed++;
        slog(actor, 'shift.delete', { shift: s, via: 'ai_draft', extra: { planRunId: run.id, undo: true } });
      }
      const kept = store.list('shifts', (x) => x.planRunId === run.id && x.published).length;
      store.update(RUN_COL, run.id, { status: 'undone', undoneAt: stamp(), undoneBy: actor.id });
      slog(actor, 'aiDraft.undo', { kind: 'week', id: run.id, weekStart: run.weekStart, date: run.weekStart, via: 'ai_draft', extra: { planRunId: run.id, count: removed, keptPublished: kept } });
      return { runId: run.id, removed, keptPublished: kept };
    },
    'schedulePlan.runs.list': (actor, { weekStart: ws } = {}) => {
      needDraft(actor);
      needWeek(ws);
      return { runs: runs(ws).slice(0, 10).map(runSummary) };
    },
    'schedulePlan.status': (actor) => {
      if (!canDraft(actor)) return { ready: null };
      const r = runs().find((x) => x.status === 'preview' && x.weekStart >= weekOf(today(), settings().weekStartDow));
      return { ready: r ? runSummary(r) : null };
    },
  };
  return { methods, planner };
}

export { slotKey, toMin };
